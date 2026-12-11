import type {
  ToolErrorCategory,
  ToolExecutionAuditRecord,
  ToolExecutionStatus,
  ToolRiskLevel,
} from '@aies/shared-types';
import { redactSecrets } from '@aies/shared-utils';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { AppError } from '../middleware/errorHandler.js';
import type { IToolAuditStore } from './types.js';

interface AuditRow {
  id: string;
  user_id: string;
  conversation_id: string | null;
  session_id: string | null;
  tool_id: string | null;
  tool_name: string;
  provider: string | null;
  risk_level: ToolRiskLevel | null;
  arguments_sanitized: Record<string, unknown>;
  status: ToolExecutionStatus;
  requires_confirmation: boolean;
  confirmed_by_user: boolean | null;
  cache_hit: boolean | null;
  started_at: Date | null;
  completed_at: Date | null;
  duration_ms: number | null;
  error_category: ToolErrorCategory | null;
  error_message: string | null;
  result_summary: Record<string, unknown> | null;
  created_at: Date;
}

function mapAuditRow(row: AuditRow): ToolExecutionAuditRecord {
  return {
    executionId: row.id,
    userId: row.user_id,
    conversationId: row.conversation_id,
    sessionId: row.session_id,
    toolId: row.tool_id ?? row.tool_name,
    toolName: row.tool_name,
    provider: row.provider ?? 'unknown',
    riskLevel: row.risk_level ?? 'LOW',
    argumentsSanitized: row.arguments_sanitized ?? {},
    status: row.status,
    requiresConfirmation: row.requires_confirmation,
    confirmedByUser: row.confirmed_by_user,
    cacheHit: Boolean(row.cache_hit),
    startedAt: (row.started_at ?? row.created_at).toISOString(),
    completedAt: (row.completed_at ?? row.created_at).toISOString(),
    durationMs: row.duration_ms ?? 0,
    errorCategory: row.error_category,
    errorMessage: row.error_message,
    resultSummary: row.result_summary,
  };
}

export class PostgresToolAuditStore implements IToolAuditStore {
  constructor(
    private readonly pool: Pool,
    private readonly logger: Logger,
  ) {}

  public async record(entry: ToolExecutionAuditRecord): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO tool_execution_logs (
          id, user_id, conversation_id, session_id, tool_id, tool_name, provider,
          risk_level, arguments_sanitized, result_summary, status,
          requires_confirmation, confirmed_by_user, cache_hit,
          started_at, completed_at, duration_ms, error_category, error_message
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19
        )`,
        [
          entry.executionId,
          entry.userId,
          entry.conversationId,
          entry.sessionId,
          entry.toolId,
          entry.toolName,
          entry.provider,
          entry.riskLevel,
          JSON.stringify(redactSecrets(entry.argumentsSanitized)),
          entry.resultSummary ? JSON.stringify(redactSecrets(entry.resultSummary)) : null,
          entry.status,
          entry.requiresConfirmation,
          entry.confirmedByUser,
          entry.cacheHit,
          new Date(entry.startedAt),
          new Date(entry.completedAt),
          entry.durationMs,
          entry.errorCategory,
          entry.errorMessage,
        ],
      );
    } catch (err) {
      this.logger.warn(
        { err, executionId: entry.executionId, toolId: entry.toolId },
        'Failed to persist tool execution audit log to PostgreSQL',
      );
    }
  }

  public async getById(executionId: string): Promise<ToolExecutionAuditRecord | null> {
    try {
      const res = await this.pool.query<AuditRow>(
        'SELECT * FROM tool_execution_logs WHERE id = $1',
        [executionId],
      );
      return res.rows[0] ? mapAuditRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to retrieve tool execution log');
    }
  }

  public async listByUser(params: {
    userId: string;
    toolId?: string;
    page: number;
    limit: number;
  }): Promise<{ items: ToolExecutionAuditRecord[]; total: number }> {
    try {
      const filters = ['user_id = $1'];
      const values: unknown[] = [params.userId];
      if (params.toolId) {
        values.push(params.toolId);
        filters.push(`(tool_id = $${values.length} OR tool_name = $${values.length})`);
      }
      const where = filters.join(' AND ');
      const offset = (params.page - 1) * params.limit;

      const [itemsRes, countRes] = await Promise.all([
        this.pool.query<AuditRow>(
          `SELECT * FROM tool_execution_logs
           WHERE ${where}
           ORDER BY created_at DESC
           LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
          [...values, params.limit, offset],
        ),
        this.pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total FROM tool_execution_logs WHERE ${where}`,
          values,
        ),
      ]);

      return {
        items: itemsRes.rows.map(mapAuditRow),
        total: Number(countRes.rows[0]?.total ?? 0),
      };
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to list tool execution logs');
    }
  }
}

export class InMemoryToolAuditStore implements IToolAuditStore {
  private readonly records = new Map<string, ToolExecutionAuditRecord>();

  public async record(entry: ToolExecutionAuditRecord): Promise<void> {
    this.records.set(entry.executionId, {
      ...entry,
      argumentsSanitized: redactSecrets(entry.argumentsSanitized),
      resultSummary: entry.resultSummary ? redactSecrets(entry.resultSummary) : null,
    });
  }

  public async getById(executionId: string): Promise<ToolExecutionAuditRecord | null> {
    const found = this.records.get(executionId);
    return found ? { ...found } : null;
  }

  public async listByUser(params: {
    userId: string;
    toolId?: string;
    page: number;
    limit: number;
  }): Promise<{ items: ToolExecutionAuditRecord[]; total: number }> {
    const filtered = Array.from(this.records.values())
      .filter((r) => {
        if (r.userId !== params.userId) return false;
        if (params.toolId && r.toolId !== params.toolId && r.toolName !== params.toolId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

    const offset = (params.page - 1) * params.limit;
    return {
      items: filtered.slice(offset, offset + params.limit).map((r) => ({ ...r })),
      total: filtered.length,
    };
  }
}

export class ToolAuditLogger {
  constructor(
    private readonly store: IToolAuditStore,
    private readonly logger: Logger,
  ) {}

  public async log(entry: ToolExecutionAuditRecord): Promise<void> {
    const sanitized: ToolExecutionAuditRecord = {
      ...entry,
      argumentsSanitized: redactSecrets(entry.argumentsSanitized),
      resultSummary: entry.resultSummary ? redactSecrets(entry.resultSummary) : null,
    };
    await this.store.record(sanitized);
    this.logger.info(
      {
        executionId: sanitized.executionId,
        toolId: sanitized.toolId,
        provider: sanitized.provider,
        status: sanitized.status,
        durationMs: sanitized.durationMs,
        cacheHit: sanitized.cacheHit,
        errorCategory: sanitized.errorCategory,
      },
      'Tool execution audited',
    );
  }

  public async getOwnedExecution(
    executionId: string,
    userId: string,
  ): Promise<ToolExecutionAuditRecord> {
    const found = await this.store.getById(executionId);
    if (!found) {
      throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Tool execution audit record not found');
    }
    if (found.userId !== userId) {
      throw new AppError(
        403,
        'FORBIDDEN_EXECUTION_ACCESS',
        'You do not have access to this tool execution record',
      );
    }
    return found;
  }

  public async listOwnedExecutions(params: {
    userId: string;
    toolId?: string;
    page: number;
    limit: number;
  }): Promise<{ items: ToolExecutionAuditRecord[]; total: number }> {
    return this.store.listByUser(params);
  }
}

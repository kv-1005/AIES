import crypto from 'node:crypto';
import type { PendingToolConfirmation, UserRole } from '@aies/shared-types';
import { redactSecrets } from '@aies/shared-utils';
import type { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler.js';
import type { IToolConfirmationStore, RegisteredTool } from './types.js';

interface ConfirmationRow {
  id: string;
  user_id: string;
  conversation_id: string | null;
  tool_id: string | null;
  tool_name: string;
  args_hash: string | null;
  sanitized_args: Record<string, unknown>;
  prompt_text: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'expired';
  expires_at: Date;
  created_at: Date;
}

function mapConfirmationRow(row: ConfirmationRow): PendingToolConfirmation {
  return {
    id: row.id,
    userId: row.user_id,
    conversationId: row.conversation_id,
    toolId: row.tool_id ?? row.tool_name,
    toolName: row.tool_name,
    argsHash: row.args_hash ?? '',
    argumentsSanitized: row.sanitized_args ?? {},
    promptText: row.prompt_text,
    status: row.status,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresToolConfirmationStore implements IToolConfirmationStore {
  constructor(private readonly pool: Pool) {}

  public async create(confirmation: PendingToolConfirmation): Promise<PendingToolConfirmation> {
    if (!confirmation.conversationId) {
      // pending_confirmations.conversation_id is NOT NULL in 001; return in-memory representation if no conversation
      return confirmation;
    }
    const res = await this.pool.query<ConfirmationRow>(
      `INSERT INTO pending_confirmations (
        id, user_id, conversation_id, tool_id, tool_name, args_hash,
        sanitized_args, prompt_text, status, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9)
      RETURNING *`,
      [
        confirmation.id,
        confirmation.userId,
        confirmation.conversationId,
        confirmation.toolId,
        confirmation.toolName,
        confirmation.argsHash,
        JSON.stringify(confirmation.argumentsSanitized),
        confirmation.promptText,
        new Date(confirmation.expiresAt),
      ],
    );
    return res.rows[0] ? mapConfirmationRow(res.rows[0]) : confirmation;
  }

  public async getById(confirmationId: string): Promise<PendingToolConfirmation | null> {
    const res = await this.pool.query<ConfirmationRow>(
      'SELECT * FROM pending_confirmations WHERE id = $1',
      [confirmationId],
    );
    return res.rows[0] ? mapConfirmationRow(res.rows[0]) : null;
  }

  public async updateStatus(
    confirmationId: string,
    userId: string,
    status: 'confirmed' | 'rejected' | 'expired',
  ): Promise<PendingToolConfirmation | null> {
    const res = await this.pool.query<ConfirmationRow>(
      `UPDATE pending_confirmations
       SET status = $1, resolved_at = NOW()
       WHERE id = $2 AND user_id = $3
       RETURNING *`,
      [status, confirmationId, userId],
    );
    return res.rows[0] ? mapConfirmationRow(res.rows[0]) : null;
  }
}

export class InMemoryToolConfirmationStore implements IToolConfirmationStore {
  private readonly store = new Map<string, PendingToolConfirmation>();

  public async create(confirmation: PendingToolConfirmation): Promise<PendingToolConfirmation> {
    this.store.set(confirmation.id, { ...confirmation });
    return { ...confirmation };
  }

  public async getById(confirmationId: string): Promise<PendingToolConfirmation | null> {
    const found = this.store.get(confirmationId);
    return found ? { ...found } : null;
  }

  public async updateStatus(
    confirmationId: string,
    userId: string,
    status: 'confirmed' | 'rejected' | 'expired',
  ): Promise<PendingToolConfirmation | null> {
    const existing = this.store.get(confirmationId);
    if (!existing || existing.userId !== userId) return null;
    const updated: PendingToolConfirmation = { ...existing, status };
    this.store.set(confirmationId, updated);
    return { ...updated };
  }
}

export function hashToolArgs(args: Record<string, unknown>): string {
  const canonical = JSON.stringify(
    Object.keys(args)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = args[key];
        return acc;
      }, {}),
  );
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export type PermissionCheckResult =
  | { allowed: true; confirmedByUser: boolean | null }
  | {
      allowed: false;
      decision: 'DENIED' | 'AWAITING_CONFIRMATION';
      reason: string;
      confirmationId?: string;
      promptText?: string;
    };

/**
 * Centralized Permission Gateway.
 * Enforces PUBLIC_READ, AUTHENTICATED_READ, USER_APPROVAL_REQUIRED, and ADMIN_ONLY.
 * Never treats Gemini's request to call a tool as authorization.
 */
export class PermissionGateway {
  private readonly now: () => number;

  constructor(
    private readonly confirmationStore: IToolConfirmationStore,
    private readonly confirmationTtlSeconds: number,
    now?: () => number,
  ) {
    this.now = now ?? (() => Date.now());
  }

  public async authorize(params: {
    tool: RegisteredTool<unknown, unknown>;
    userId: string;
    userRole: UserRole;
    validatedArgs: Record<string, unknown>;
    conversationId?: string;
    confirmationId?: string;
  }): Promise<PermissionCheckResult> {
    const { tool, userId, userRole, validatedArgs, conversationId, confirmationId } = params;

    if (!userId) {
      return {
        allowed: false,
        decision: 'DENIED',
        reason: 'Authenticated user identity is required for tool execution.',
      };
    }

    switch (tool.permissionLevel) {
      case 'PUBLIC_READ':
      case 'AUTHENTICATED_READ':
        return { allowed: true, confirmedByUser: null };

      case 'ADMIN_ONLY':
        if (userRole !== 'admin') {
          return {
            allowed: false,
            decision: 'DENIED',
            reason: `Tool "${tool.toolId}" requires administrator privileges.`,
          };
        }
        return { allowed: true, confirmedByUser: null };

      case 'USER_APPROVAL_REQUIRED': {
        const argsHash = hashToolArgs(validatedArgs);

        if (confirmationId) {
          const record = await this.confirmationStore.getById(confirmationId);
          if (
            record &&
            record.userId === userId &&
            record.toolId === tool.toolId &&
            record.argsHash === argsHash &&
            record.status === 'confirmed' &&
            Date.parse(record.expiresAt) > this.now()
          ) {
            return { allowed: true, confirmedByUser: true };
          }
          return {
            allowed: false,
            decision: 'DENIED',
            reason: 'Provided confirmation is invalid, expired, or does not match this action.',
          };
        }

        const promptText = tool.confirmationPrompt
          ? tool.confirmationPrompt(validatedArgs)
          : `Please confirm that you want to run ${tool.name}.`;

        const pending: PendingToolConfirmation = {
          id: crypto.randomUUID(),
          userId,
          conversationId: conversationId ?? null,
          toolId: tool.toolId,
          toolName: tool.name,
          argsHash,
          argumentsSanitized: redactSecrets(validatedArgs),
          promptText,
          status: 'pending',
          expiresAt: new Date(this.now() + this.confirmationTtlSeconds * 1000).toISOString(),
          createdAt: new Date(this.now()).toISOString(),
        };

        await this.confirmationStore.create(pending);
        return {
          allowed: false,
          decision: 'AWAITING_CONFIRMATION',
          reason: 'Explicit user confirmation is required before executing this tool.',
          confirmationId: pending.id,
          promptText,
        };
      }
    }
  }

  public async resolveConfirmation(
    confirmationId: string,
    userId: string,
    decision: 'approve' | 'reject',
  ): Promise<PendingToolConfirmation> {
    const existing = await this.confirmationStore.getById(confirmationId);
    if (!existing) {
      throw new AppError(404, 'CONFIRMATION_NOT_FOUND', 'Tool confirmation request not found');
    }
    if (existing.userId !== userId) {
      throw new AppError(
        403,
        'FORBIDDEN_CONFIRMATION_ACCESS',
        'You do not have access to this confirmation request',
      );
    }
    if (Date.parse(existing.expiresAt) <= this.now()) {
      await this.confirmationStore.updateStatus(confirmationId, userId, 'expired');
      throw new AppError(410, 'CONFIRMATION_EXPIRED', 'Tool confirmation request has expired');
    }
    if (existing.status !== 'pending') {
      throw new AppError(
        409,
        'CONFIRMATION_ALREADY_RESOLVED',
        `Confirmation has already been ${existing.status}`,
      );
    }

    const updated = await this.confirmationStore.updateStatus(
      confirmationId,
      userId,
      decision === 'approve' ? 'confirmed' : 'rejected',
    );
    if (!updated) {
      throw new AppError(404, 'CONFIRMATION_NOT_FOUND', 'Tool confirmation request not found');
    }
    return updated;
  }
}

import type { AiUsageSummary, UsageLimitConfig } from '@aies/shared-types';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import type { IUsageStore, UsageAggregate, UsageLogEntry } from './types.js';

/**
 * In-memory usage store used in unit tests and as a resilient fallback when DB is offline.
 */
export class InMemoryUsageStore implements IUsageStore {
  private readonly entries: UsageLogEntry[] = [];

  public async record(entry: UsageLogEntry): Promise<void> {
    this.entries.push(entry);
  }

  public getEntries(): readonly UsageLogEntry[] {
    return this.entries;
  }

  public async getAggregate(userId?: string): Promise<UsageAggregate> {
    const now = new Date();
    const startOfDayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const startOfMonthUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);

    let dailyTokensUsed = 0;
    let monthlyCostUsd = 0;
    let totalRequests = 0;
    let failedRequests = 0;
    let fallbackRequests = 0;

    for (const item of this.entries) {
      if (userId && item.userId !== userId) continue;
      const ts = item.createdAt.getTime();
      if (ts >= startOfMonthUtc) {
        monthlyCostUsd += item.estimatedCostUsd;
        totalRequests += 1;
        if (item.status === 'failed' || item.status === 'degraded_fallback') {
          failedRequests += 1;
        }
        if (item.fallbackUsed) {
          fallbackRequests += 1;
        }
      }
      if (ts >= startOfDayUtc) {
        dailyTokensUsed += item.totalTokens;
      }
    }

    return {
      dailyTokensUsed,
      monthlyCostUsd: Number(monthlyCostUsd.toFixed(6)),
      totalRequests,
      failedRequests,
      fallbackRequests,
    };
  }
}

/**
 * PostgreSQL-backed usage store writing to `api_usage`, with graceful in-memory fallback
 * so transient DB outages never break AI generation.
 */
export class PostgresUsageStore implements IUsageStore {
  private readonly fallbackStore = new InMemoryUsageStore();

  constructor(
    private readonly pool: Pool,
    private readonly logger: Logger,
  ) {}

  public async record(entry: UsageLogEntry): Promise<void> {
    await this.fallbackStore.record(entry);
    try {
      await this.pool.query(
        `INSERT INTO api_usage (
          user_id, conversation_id, provider, model_or_endpoint,
          prompt_tokens, completion_tokens, total_tokens,
          estimated_cost_usd, latency_ms, fallback_used, success, status_code
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          entry.userId ?? null,
          entry.conversationId ?? null,
          entry.provider,
          entry.modelId,
          entry.inputTokens,
          entry.outputTokens,
          entry.totalTokens,
          entry.estimatedCostUsd,
          entry.durationMs,
          entry.fallbackUsed,
          entry.status === 'success' || entry.status === 'fallback_success',
          entry.status === 'success' || entry.status === 'fallback_success' ? 200 : 503,
        ],
      );
    } catch (err) {
      this.logger.warn(
        { err, modelId: entry.modelId },
        'Failed to persist API usage record to PostgreSQL; retained in memory fallback',
      );
    }
  }

  public async getAggregate(userId?: string): Promise<UsageAggregate> {
    try {
      const params: unknown[] = [];
      const userFilter = userId ? 'AND user_id = $1' : '';
      if (userId) params.push(userId);

      const res = await this.pool.query<{
        daily_tokens: string;
        monthly_cost: string;
        total_requests: string;
        failed_requests: string;
        fallback_requests: string;
      }>(
        `SELECT
          COALESCE(SUM(CASE WHEN created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') THEN total_tokens ELSE 0 END), 0) AS daily_tokens,
          COALESCE(SUM(estimated_cost_usd), 0) AS monthly_cost,
          COUNT(*) AS total_requests,
          COALESCE(SUM(CASE WHEN success = FALSE THEN 1 ELSE 0 END), 0) AS failed_requests,
          COALESCE(SUM(CASE WHEN fallback_used = TRUE THEN 1 ELSE 0 END), 0) AS fallback_requests
        FROM api_usage
        WHERE created_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC')
        ${userFilter}`,
        params,
      );

      const row = res.rows[0];
      return {
        dailyTokensUsed: Number(row?.daily_tokens ?? 0),
        monthlyCostUsd: Number(Number(row?.monthly_cost ?? 0).toFixed(6)),
        totalRequests: Number(row?.total_requests ?? 0),
        failedRequests: Number(row?.failed_requests ?? 0),
        fallbackRequests: Number(row?.fallback_requests ?? 0),
      };
    } catch (err) {
      this.logger.warn({ err }, 'PostgreSQL usage aggregate query failed; using in-memory fallback');
      return this.fallbackStore.getAggregate(userId);
    }
  }
}

export interface UsagePolicyEvaluation {
  allowed: boolean;
  shouldDowngradeModel: boolean;
  warning?: string;
  summary: AiUsageSummary;
}

export class UsageTracker {
  constructor(
    private readonly store: IUsageStore,
    private readonly limits: UsageLimitConfig,
  ) {}

  public async recordUsage(entry: UsageLogEntry): Promise<void> {
    await this.store.record(entry);
  }

  public async getSummary(userId?: string): Promise<AiUsageSummary> {
    const agg = await this.store.getAggregate(userId);
    const dailyTokenPercent =
      this.limits.dailyTokenLimit > 0
        ? Number(((agg.dailyTokensUsed / this.limits.dailyTokenLimit) * 100).toFixed(2))
        : 0;
    const monthlyCostPercent =
      this.limits.monthlyCostLimitUsd > 0
        ? Number(((agg.monthlyCostUsd / this.limits.monthlyCostLimitUsd) * 100).toFixed(2))
        : 0;

    const maxPercent = Math.max(dailyTokenPercent, monthlyCostPercent);
    const softWarningActive = maxPercent >= this.limits.softWarningPercent;
    const limitExceeded =
      agg.dailyTokensUsed >= this.limits.dailyTokenLimit ||
      agg.monthlyCostUsd >= this.limits.monthlyCostLimitUsd;

    return {
      dailyTokensUsed: agg.dailyTokensUsed,
      dailyTokenLimit: this.limits.dailyTokenLimit,
      dailyTokenPercent,
      monthlyCostUsd: agg.monthlyCostUsd,
      monthlyCostLimitUsd: this.limits.monthlyCostLimitUsd,
      monthlyCostPercent,
      totalRequests: agg.totalRequests,
      failedRequests: agg.failedRequests,
      fallbackRequests: agg.fallbackRequests,
      softWarningActive,
      limitExceeded,
      enforcementAction: this.limits.action,
    };
  }

  public async evaluateLimits(userId?: string): Promise<UsagePolicyEvaluation> {
    const summary = await this.getSummary(userId);

    if (summary.limitExceeded) {
      if (this.limits.action === 'block') {
        return {
          allowed: false,
          shouldDowngradeModel: false,
          warning: 'Configured daily token or monthly cost limit reached.',
          summary,
        };
      }
      if (this.limits.action === 'downgrade_model') {
        return {
          allowed: true,
          shouldDowngradeModel: true,
          warning: 'Usage limit reached; automatically downgraded to economical fast model.',
          summary,
        };
      }
      return {
        allowed: true,
        shouldDowngradeModel: false,
        warning: 'Usage limit exceeded (warning mode active).',
        summary,
      };
    }

    if (summary.softWarningActive) {
      return {
        allowed: true,
        shouldDowngradeModel: false,
        warning: `Approaching usage ceiling (${Math.max(summary.dailyTokenPercent, summary.monthlyCostPercent)}% utilized).`,
        summary,
      };
    }

    return {
      allowed: true,
      shouldDowngradeModel: false,
      summary,
    };
  }
}

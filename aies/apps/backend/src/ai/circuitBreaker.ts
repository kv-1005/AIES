import type { CircuitBreakerSnapshot, CircuitBreakerState } from '@aies/shared-types';

export interface CircuitBreakerOptions {
  failureThreshold: number;
  resetTimeoutMs: number;
  now?: () => number;
}

/**
 * Concurrency-safe Circuit Breaker supporting CLOSED, OPEN, and HALF_OPEN states.
 * Allows only a single probe request when transitioning from OPEN -> HALF_OPEN to
 * prevent retry storms during service recovery.
 */
export class CircuitBreaker {
  private state: CircuitBreakerState = 'CLOSED';
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;
  private halfOpenProbeInFlight = false;
  private readonly now: () => number;

  constructor(
    public readonly key: string,
    private readonly options: CircuitBreakerOptions,
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  public getState(): CircuitBreakerState {
    if (this.state === 'OPEN' && this.openedAtMs !== null) {
      if (this.now() - this.openedAtMs >= this.options.resetTimeoutMs) {
        return 'HALF_OPEN';
      }
    }
    return this.state;
  }

  public canExecute(): boolean {
    if (this.state === 'CLOSED') {
      return true;
    }

    if (this.state === 'OPEN' && this.openedAtMs !== null) {
      const elapsed = this.now() - this.openedAtMs;
      if (elapsed >= this.options.resetTimeoutMs) {
        this.state = 'HALF_OPEN';
        this.halfOpenProbeInFlight = true;
        return true;
      }
      return false;
    }

    // HALF_OPEN: permit only one concurrent probe to avoid thundering herds
    if (this.state === 'HALF_OPEN') {
      if (!this.halfOpenProbeInFlight) {
        this.halfOpenProbeInFlight = true;
        return true;
      }
      return false;
    }

    return false;
  }

  public recordSuccess(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.halfOpenProbeInFlight = false;
  }

  public recordFailure(): void {
    if (this.state === 'HALF_OPEN') {
      // Probe failed: re-open immediately
      this.state = 'OPEN';
      this.openedAtMs = this.now();
      this.halfOpenProbeInFlight = false;
      this.consecutiveFailures = Math.max(this.consecutiveFailures + 1, this.options.failureThreshold);
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.options.failureThreshold) {
      this.state = 'OPEN';
      this.openedAtMs = this.now();
    }
  }

  public snapshot(): CircuitBreakerSnapshot {
    const currentState = this.getState();
    return {
      key: this.key,
      state: currentState,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAtMs !== null ? new Date(this.openedAtMs).toISOString() : null,
      nextAttemptAt:
        this.openedAtMs !== null && currentState === 'OPEN'
          ? new Date(this.openedAtMs + this.options.resetTimeoutMs).toISOString()
          : null,
    };
  }
}

export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(private readonly defaultOptions: CircuitBreakerOptions) {}

  public get(key: string): CircuitBreaker {
    let breaker = this.breakers.get(key);
    if (!breaker) {
      breaker = new CircuitBreaker(key, this.defaultOptions);
      this.breakers.set(key, breaker);
    }
    return breaker;
  }

  public getAllSnapshots(): CircuitBreakerSnapshot[] {
    return Array.from(this.breakers.values()).map((b) => b.snapshot());
  }
}

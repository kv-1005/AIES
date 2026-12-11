const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|secret|password|token|authorization|cookie|credential|private[_-]?key)/i;

const REDACTED_VALUE = '[REDACTED]';

/**
 * Recursively clones an object while redacting values whose keys look like secrets.
 */
export function redactSecrets<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, depth + 1)) as unknown as T;
  }

  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = REDACTED_VALUE;
      } else {
        result[key] = redactSecrets(val, depth + 1);
      }
    }
    return result as T;
  }

  return value;
}

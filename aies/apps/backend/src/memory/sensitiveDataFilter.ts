export interface SensitiveCheckResult {
  isSensitive: boolean;
  reason?: string;
}

const SENSITIVE_PATTERNS: Array<{ reason: string; pattern: RegExp }> = [
  {
    reason: 'api_key_or_secret_token',
    pattern:
      /\b(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z]{16,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|AKIA[0-9A-Z]{16})\b/,
  },
  {
    reason: 'jwt_or_bearer_token',
    pattern: /\b(bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/i,
  },
  {
    reason: 'private_key_material',
    pattern: /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/i,
  },
  {
    reason: 'password_or_passphrase',
    pattern:
      /\b(my\s+)?(password|passcode|passphrase|pin\s+code|atm\s+pin|wifi\s+password|login\s+password|secret\s+key|access\s+token|refresh\s+token)\s*(is|:|=|to)\s*\S+/i,
  },
  {
    reason: 'ssn_or_tax_id',
    pattern: /\b(\d{3}-\d{2}-\d{4}|ssn\s*(is|:|=)?\s*\d{4,}|aadhaar\s*(number)?\s*(is|:|=)?\s*\d{4}[\s-]?\d{4}[\s-]?\d{4})\b/i,
  },
  {
    reason: 'payment_card_or_cvv',
    pattern:
      /\b((?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6011)[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{3,4}|cvv\s*(is|:|=)?\s*\d{3,4})\b/i,
  },
  {
    reason: 'bank_credentials',
    pattern: /\b(bank\s+account\s+number|routing\s+number|ifsc|netbanking\s+password)\s*(is|:|=)\s*\S+/i,
  },
];

/**
 * Strictly screens candidate and user-submitted memories to prevent persistence
 * of passwords, API keys, authentication tokens, payment cards, or government IDs.
 */
export class SensitiveDataFilter {
  public inspect(text: string): SensitiveCheckResult {
    const normalized = text.trim();
    for (const rule of SENSITIVE_PATTERNS) {
      if (rule.pattern.test(normalized)) {
        return {
          isSensitive: true,
          reason: rule.reason,
        };
      }
    }
    return { isSensitive: false };
  }
}

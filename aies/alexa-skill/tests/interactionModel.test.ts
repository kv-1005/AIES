import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AIES_INTENTS, ALEXA_HARD_TIMEOUT_MS, ALEXA_SAFE_BUDGET_MS } from '../intents/index.js';

const modelsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../models');

describe('Alexa Custom Skill interaction models & constants', () => {
  it('enforces safe latency budget strictly below Alexa 8-second hard timeout', () => {
    expect(ALEXA_HARD_TIMEOUT_MS).toBe(8000);
    expect(ALEXA_SAFE_BUDGET_MS).toBeLessThan(ALEXA_HARD_TIMEOUT_MS);
  });

  it.each(['en-IN.json', 'en-US.json', 'hi-IN.json'])(
    'validates interaction model structure for %s',
    async (filename) => {
      const raw = await fs.readFile(path.join(modelsDir, filename), 'utf8');
      const parsed = JSON.parse(raw) as {
        interactionModel: {
          languageModel: {
            invocationName: string;
            intents: Array<{ name: string; samples?: string[]; slots?: Array<{ name: string; type: string }> }>;
          };
        };
      };

      const lm = parsed.interactionModel.languageModel;
      expect(lm.invocationName.trim().length).toBeGreaterThanOrEqual(2);

      const intentNames = lm.intents.map((i) => i.name);
      expect(intentNames).toContain(AIES_INTENTS.GENERAL_QUERY);
      expect(intentNames).toContain(AIES_INTENTS.WEATHER);
      expect(intentNames).toContain(AIES_INTENTS.CURRENCY);
      expect(intentNames).toContain(AIES_INTENTS.CRYPTO);
      expect(intentNames).toContain(AIES_INTENTS.CONTINUE);
      expect(intentNames).toContain(AIES_INTENTS.CHANGE_RESPONSE_MODE);
      expect(intentNames).toContain(AIES_INTENTS.YES);
      expect(intentNames).toContain(AIES_INTENTS.NO);
      expect(intentNames).toContain(AIES_INTENTS.STOP);
      expect(intentNames).toContain(AIES_INTENTS.FALLBACK);

      const generalIntent = lm.intents.find((i) => i.name === AIES_INTENTS.GENERAL_QUERY);
      expect(generalIntent?.slots?.[0]?.type).toBe('AMAZON.SearchQuery');
      expect((generalIntent?.samples ?? []).length).toBeGreaterThanOrEqual(4);
    },
  );
});

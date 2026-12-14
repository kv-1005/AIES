import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = path.join(rootDir, 'models');
const outDir = path.join(rootDir, 'dist', 'models');

const ENGLISH_LOCALES = new Set(['en-IN.json', 'en-US.json']);
const WEAK_SINGLE_STOPWORD_CARRIERS = new Set([
  'who',
  'what',
  'when',
  'where',
  'which',
  'why',
  'how',
  'is',
  'are',
  'do',
  'did',
  'does',
  'can',
  'should',
  'and',
  'also',
  'about',
  'check',
  'tell me',
]);

function validateModel(filename, model) {
  const errors = [];
  const lm = model?.interactionModel?.languageModel;
  if (!lm) {
    return [`${filename}: missing interactionModel.languageModel`];
  }
  if (typeof lm.invocationName !== 'string' || lm.invocationName.trim().length < 2) {
    errors.push(`${filename}: invalid invocationName "${lm.invocationName}"`);
  } else if (ENGLISH_LOCALES.has(filename) && !/^[a-z][a-z\s]{1,}$/.test(lm.invocationName.trim())) {
    errors.push(`${filename}: English invocationName "${lm.invocationName}" must be lowercase letters/spaces`);
  }

  const customTypes = Array.isArray(lm.types) ? lm.types : [];
  for (const t of customTypes) {
    if (typeof t.name === 'string' && t.name.startsWith('AMAZON.')) {
      errors.push(`${filename}: built-in slot type "${t.name}" must not be declared in custom types`);
    }
  }

  const intents = Array.isArray(lm.intents) ? lm.intents : [];
  const intentNames = new Set(intents.map((i) => i.name));
  if (!intentNames.has('AMAZON.FallbackIntent')) {
    errors.push(`${filename}: missing AMAZON.FallbackIntent`);
  }

  if (ENGLISH_LOCALES.has(filename)) {
    const level = lm.modelConfiguration?.fallbackIntentSensitivity?.level;
    if (level !== 'LOW') {
      errors.push(`${filename}: expected modelConfiguration.fallbackIntentSensitivity.level = "LOW", got "${level}"`);
    }
    for (const requiredIntent of [
      'WhoQuestionIntent',
      'WhatQuestionIntent',
      'WhyQuestionIntent',
      'HowQuestionIntent',
      'ExplainTopicIntent',
      'GeneralQueryIntent',
      'WeatherIntent',
      'CurrencyIntent',
      'CryptoIntent',
      'ContinueIntent',
      'ChangeResponseModeIntent',
    ]) {
      if (!intentNames.has(requiredIntent)) {
        errors.push(`${filename}: missing required intent "${requiredIntent}"`);
      }
    }
  }

  const seenSamples = new Map();
  const seenSearchCarriers = new Map();

  for (const intent of intents) {
    const slots = Array.isArray(intent.slots) ? intent.slots : [];
    const searchSlots = slots.filter((s) => s.type === 'AMAZON.SearchQuery');
    if (searchSlots.length > 1) {
      errors.push(`${filename}: intent "${intent.name}" has >1 AMAZON.SearchQuery slot`);
    }

    const samples = Array.isArray(intent.samples) ? intent.samples : [];
    for (const sample of samples) {
      const normalized = sample.trim().toLowerCase();
      if (/[?!.,;:]/.test(sample)) {
        errors.push(`${filename}: sample "${sample}" in "${intent.name}" contains disallowed punctuation`);
      }
      if (seenSamples.has(normalized)) {
        errors.push(
          `${filename}: duplicate sample "${sample}" in "${intent.name}" (already in "${seenSamples.get(normalized)}")`,
        );
      } else {
        seenSamples.set(normalized, intent.name);
      }

      if (searchSlots.length === 1) {
        const slotToken = `{${searchSlots[0].name}}`;
        if (!sample.includes(slotToken)) {
          errors.push(`${filename}: SearchQuery sample "${sample}" in "${intent.name}" missing ${slotToken}`);
        }
        if (sample.trim() === slotToken) {
          errors.push(`${filename}: bare SearchQuery sample "${sample}" in "${intent.name}" lacks carrier phrase`);
        }
        const allSlotTokens = sample.match(/\{[^}]+\}/g) ?? [];
        if (allSlotTokens.length > 1) {
          errors.push(
            `${filename}: SearchQuery sample "${sample}" in "${intent.name}" combines multiple slots (${allSlotTokens.join(', ')})`,
          );
        }
        const carrier = normalized.replace(slotToken.toLowerCase(), '').replace(/\s+/g, ' ').trim();
        if (ENGLISH_LOCALES.has(filename) && WEAK_SINGLE_STOPWORD_CARRIERS.has(carrier)) {
          errors.push(
            `${filename}: weak/conflicting SearchQuery carrier "${carrier}" in "${intent.name}" ("${sample}")`,
          );
        }
        if (seenSearchCarriers.has(carrier) && seenSearchCarriers.get(carrier) !== intent.name) {
          errors.push(
            `${filename}: SearchQuery carrier collision "${carrier}" between "${seenSearchCarriers.get(carrier)}" and "${intent.name}"`,
          );
        } else {
          seenSearchCarriers.set(carrier, intent.name);
        }
      }
    }
  }

  return errors;
}

async function main() {
  const entries = (await fs.readdir(modelsDir)).filter((f) => f.endsWith('.json')).sort();
  await fs.mkdir(outDir, { recursive: true });

  const allErrors = [];
  const summary = [];

  for (const filename of entries) {
    const srcPath = path.join(modelsDir, filename);
    const raw = await fs.readFile(srcPath, 'utf8');
    const parsed = JSON.parse(raw);
    const errs = validateModel(filename, parsed);
    allErrors.push(...errs);

    if (errs.length === 0) {
      const destPath = path.join(outDir, filename);
      await fs.writeFile(destPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
      const lm = parsed.interactionModel.languageModel;
      summary.push({
        locale: filename.replace('.json', ''),
        invocationName: lm.invocationName,
        intents: lm.intents.length,
        fallbackSensitivity: lm.modelConfiguration?.fallbackIntentSensitivity?.level ?? 'DEFAULT',
        outputPath: path.relative(rootDir, destPath),
      });
    }
  }

  if (allErrors.length > 0) {
    console.error('Alexa interaction model validation failed:\n' + allErrors.map((e) => `  - ${e}`).join('\n'));
    process.exit(1);
  }

  console.log('Alexa interaction models validated & built:', JSON.stringify(summary));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

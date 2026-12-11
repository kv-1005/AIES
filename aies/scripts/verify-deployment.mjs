#!/usr/bin/env node
/**
 * Live post-deployment verification script for Railway AIES Backend.
 * Usage: node scripts/verify-deployment.mjs https://your-backend.up.railway.app
 */

const baseUrlArg = process.argv[2];
if (!baseUrlArg) {
  console.error('Usage: node scripts/verify-deployment.mjs <https://your-aies-backend-domain>');
  process.exit(1);
}

const baseUrl = baseUrlArg.replace(/\/$/, '');
const results = [];

async function check(name, fn) {
  const start = performance.now();
  try {
    const detail = await fn();
    results.push({ name, passed: true, durationMs: Math.round(performance.now() - start), detail });
  } catch (err) {
    results.push({
      name,
      passed: false,
      durationMs: Math.round(performance.now() - start),
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

await check('Health endpoint (/api/v1/system/health)', async () => {
  const res = await fetch(`${baseUrl}/api/v1/system/health`);
  const json = await res.json();
  if (!res.ok || !json.success) throw new Error(`HTTP ${res.status}: ${JSON.stringify(json)}`);
  if (json.data.components.postgres.status !== 'up') throw new Error('Postgres not up');
  if (!json.data.components.postgres.pgvectorEnabled) throw new Error('pgvector not enabled');
  if (json.data.components.redis.status !== 'up') throw new Error('Redis not up');
  if (json.data.components.gemini.status !== 'up') throw new Error('Gemini API key not configured');
  return json.data;
});

await check('Public legal endpoints (/legal/privacy & /legal/terms)', async () => {
  const [priv, terms] = await Promise.all([
    fetch(`${baseUrl}/legal/privacy`),
    fetch(`${baseUrl}/legal/terms`),
  ]);
  if (priv.status !== 200 || terms.status !== 200) {
    throw new Error(`privacy=${priv.status}, terms=${terms.status}`);
  }
  return { privacyStatus: priv.status, termsStatus: terms.status };
});

await check('Production security: unauthenticated AI/Chat/Memory/Tools return 401', async () => {
  const paths = ['/api/v1/ai/models', '/api/v1/chat/sessions', '/api/v1/memory', '/api/v1/tools'];
  const statuses = {};
  for (const p of paths) {
    const r = await fetch(`${baseUrl}${p}`);
    statuses[p] = r.status;
    if (r.status !== 401) throw new Error(`Expected 401 on ${p}, got ${r.status}`);
  }
  return statuses;
});

await check('Alexa endpoint rejects unsigned request (signature verification active)', async () => {
  const r = await fetch(`${baseUrl}/api/v1/alexa/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      version: '1.0',
      request: { type: 'LaunchRequest', requestId: `probe-${Date.now()}` },
    }),
  });
  if (r.status !== 400 && r.status !== 403) {
    throw new Error(`Expected 400/403 for unsigned Alexa request, got ${r.status}`);
  }
  return { status: r.status };
});

await check('OAuth token endpoint latency (< 4500ms Amazon SLA)', async () => {
  const start = performance.now();
  const r = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=authorization_code',
  });
  const elapsed = Math.round(performance.now() - start);
  if (elapsed >= 4500) throw new Error(`Token endpoint exceeded 4.5s SLA (${elapsed}ms)`);
  if (r.status !== 401 && r.status !== 400) {
    throw new Error(`Unexpected OAuth token status: ${r.status}`);
  }
  return { status: r.status, latencyMs: elapsed };
});

console.log(JSON.stringify({ target: baseUrl, results }, null, 2));
if (results.some((r) => !r.passed)) {
  process.exit(1);
}

// The play server must only answer its own page: it spends the player's Claude plan.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';

const PORT = 5391; let child;
const req = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path, method, headers }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d })); });
  r.on('error', reject); r.end(body);
});
before(async () => {
  child = spawn(process.execPath, ['bin/mythloom.mjs', '--no-open', '--port', String(PORT)], { env: { ...process.env, CLAUDE_BIN: 'definitely-not-installed' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await req('/api/health'); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error('server did not start');
});
after(() => child?.kill());

test('serves the prebuilt game and reports no Claude when the CLI is missing', async () => {
  const page = await req('/');
  assert.equal(page.status, 200); assert.match(page.body, /^<!DOCTYPE html>/);
  assert.deepEqual(JSON.parse((await req('/api/health')).body), { claude: false });
  const r = await req('/api/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"prompt":"hi"}' });
  assert.equal(r.status, 503);
});
test('refuses other sites, rebound hostnames and non-JSON posts', async () => {
  const post = (headers) => req('/api/complete', { method: 'POST', headers, body: '{"prompt":"hi"}' });
  assert.equal((await post({ 'content-type': 'application/json', origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ 'content-type': 'application/json', host: 'evil.example:5391' })).status, 403);
  assert.equal((await post({ 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post({ 'content-type': 'application/json', origin: `http://localhost:${PORT}` })).status, 503, 'its own page gets through to the (absent) CLI');
  assert.equal((await req('/', { headers: { host: 'evil.example' } })).status, 403);
});

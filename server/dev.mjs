// Local play server. Serves the bundled page and proxies the director's requests to the
// Claude Code CLI on this machine. Binds to localhost only.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { complete } from './claude-cli.mjs';

const PORT = +process.env.PORT || 5174;
// `npm run dev` rebuilds the page from src/ on every load; `mythloom` (bin/) serves the prebuilt
// dist/index.html, so playing needs no build tools installed.
const DIST = new URL('../dist/index.html', import.meta.url);
const page = process.env.MYTHLOOM_DIST ? async () => readFileSync(DIST, 'utf8') : async () => (await import('../build.mjs')).buildPage({ minify: false });
let hasClaude = false; execFile(process.env.CLAUDE_BIN || 'claude', ['--version'], (e) => { hasClaude = !e; console.log(hasClaude ? 'Claude Code CLI found: the director is live.' : 'Claude Code CLI not found: worlds will be unscripted.'); });
let active = 0; const MAX_ACTIVE = 8; let calls = 0; const MAX_CALLS = +process.env.MYTHLOOM_MAX_CALLS || 400; // per server process

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    // Only this machine's own page may use the server: other sites (and DNS-rebound hostnames) are
    // refused, so a web page you happen to have open cannot spend your Claude plan through it.
    const host = String(req.headers.host || '').replace(/:\d+$/, ''), origin = req.headers.origin;
    const local = (h) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
    if (!local(host) || (origin && !(() => { try { return local(new URL(origin).hostname); } catch { return false; } })())) return json(res, 403, { error: 'forbidden' });
    if (req.method === 'POST' && !/^application\/json\b/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'json only' });
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { const html = await page(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(html); }
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { claude: hasClaude });
    if (req.method === 'POST' && url.pathname === '/api/complete') {
      if (!hasClaude) return json(res, 503, { error: 'claude unavailable' });
      if (active >= MAX_ACTIVE || calls >= MAX_CALLS) return json(res, 429, { error: 'busy', code: 'rate_limited' });
      let body = ''; for await (const c of req) { body += c; if (body.length > 200000) return json(res, 413, { error: 'too large' }); }
      const { prompt, tier, timeoutMs } = JSON.parse(body);
      if (typeof prompt !== 'string' || !prompt) return json(res, 400, { error: 'prompt required' });
      active++; calls++;
      try { const r = await complete(prompt, { tier: ['quick', 'default', 'complex', 'art'].includes(tier) ? tier : 'default', timeoutMs: Math.min(180000, Math.max(5000, +timeoutMs || 180000)) }); console.log(`[${tier}] ${r.ms}ms in ${r.usage.input} out ${r.usage.output}`); return json(res, 200, r); }
      catch (e) { console.warn('completion failed:', e.message); return json(res, 502, { error: e.message }); }
      finally { active--; }
    }
    res.writeHead(404); res.end('not found');
  } catch (e) { console.error(e); if (!res.headersSent) json(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}`; console.log(`Mythloom: ${url}`);
  if (process.env.MYTHLOOM_OPEN) execFile(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [url], () => {});
}).on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Try: PORT=${PORT + 1} mythloom` : e.message); process.exit(1); });

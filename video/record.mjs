// Renders the trailer: bundles video/studio, serves it on localhost, opens it in headless Chrome
// and saves what the page records.
//   node video/record.mjs                 -> video/out/trailer.mp4 (the full cut, real time)
//   node video/record.mjs --still 12.5    -> video/out/still-12.5.png (one frame, for checking layout)
//   node video/record.mjs --from 34 --until 45 --name arch
import http from 'node:http';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), OUT = join(HERE, 'out'); mkdirSync(OUT, { recursive: true });
const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : undefined; };
const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!CHROME) { console.error('Chrome not found; set CHROME=/path/to/chrome'); process.exit(1); }

const js = (await build({ entryPoints: [join(HERE, 'studio/main.js')], bundle: true, format: 'iife', write: false, target: 'es2023' })).outputFiles[0].text;
const page = `<!DOCTYPE html><meta charset="utf-8"><style>html,body{margin:0;background:#000}canvas{display:block}</style><canvas id="out" width="1920" height="1080"></canvas><script>${js.replace(/<\/script/gi, '<\\/script')}</script>`;
const worlds = JSON.stringify(readdirSync(join(HERE, 'worlds')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(HERE, 'worlds', f)))));

const PORT = 5392; let chrome;
const finish = (code) => { chrome?.kill(); server.close(); process.exit(code); };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/upload') {
    const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks), name = (url.searchParams.get('name') || 'x').replace(/[^\w.-]/g, '_');
    res.end('ok');
    if (name === 'done') { console.log('done', body.toString()); return setTimeout(() => finish(0), 300); }
    if (name === 'error') { console.error('PAGE ERROR', body.toString()); return finish(1); }
    writeFileSync(join(OUT, name), body); console.log('saved', join('video/out', name), (body.length / 1e6).toFixed(1) + ' MB'); return;
  }
  if (url.pathname === '/worlds.json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(worlds); }
  if (url.pathname === '/moments.json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(readFileSync(join(HERE, 'moments.json'))); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(page);
}).listen(PORT, '127.0.0.1', () => {
  const q = new URLSearchParams(); for (const k of ['from', 'until', 'name', 'still', 'bitrate', 'small']) if (arg(k)) q.set(k, arg(k)); if (!arg('still')) q.set('rec', '1');
  chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'mythloom-studio-'))}`, '--autoplay-policy=no-user-gesture-required', '--window-size=1920,1080', '--force-device-scale-factor=1', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--no-first-run', '--mute-audio', `http://127.0.0.1:${PORT}/?${q}`], { stdio: 'ignore' });
});
setTimeout(() => { console.error('timed out'); finish(1); }, 180000);

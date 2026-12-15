// Runs one completion through the locally installed Claude Code CLI in print mode, which uses
// whatever account the person running the dev server is signed in to. No API key involved.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Claude runs in an empty folder with no tools, no MCP servers and no settings, so nothing in the
// player's projects (CLAUDE.md, hooks) is loaded and nothing a prompt says can touch their machine.
const CWD = mkdtempSync(join(tmpdir(), 'mythloom-'));

// Which model handles which kind of request. A trailing "!" means "with thinking switched off"
// (MAX_THINKING_TOKENS=0), which only models before the 5.5 generation honour.
//  art: sprites. Drawing 16x16 grids needs no deliberation, and the newest small models spend tens
//  of thousands of hidden thinking tokens on it (2+ minutes a batch), so this goes to an older
//  Haiku with thinking off (about 10 s a batch). If that model is ever retired, it falls back to `default`.
const MODEL = { quick: 'haiku', default: 'sonnet', complex: 'opus', art: 'claude-haiku-4-5!' };
const dead = new Set();
const pickModel = (tier, model) => {
  const spec = model || process.env['MYTHLOOM_MODEL_' + tier.toUpperCase()] || MODEL[tier] || MODEL.default;
  return dead.has(spec) ? (process.env.MYTHLOOM_MODEL_DEFAULT || MODEL.default) : spec;
};
const SYSTEM = 'You generate content for a game engine. Output exactly the format requested and nothing else: no preamble, no explanations, no code fences.';

export async function complete(prompt, opts = {}) {
  const spec = pickModel(opts.tier || 'default', opts.model);
  try { return await run(prompt, spec, opts); }
  catch (e) {
    if (!/model|not[ _]found|invalid|404/i.test(e.message) || dead.has(spec) || spec === pickModel('default')) throw e;
    dead.add(spec); console.warn(`model "${spec}" is unavailable (${e.message.slice(0, 80)}); using the default model instead`);
    return run(prompt, pickModel(opts.tier || 'default', opts.model), opts);
  }
}

function run(prompt, spec, { timeoutMs = 180000, effort } = {}) {
  const noThink = spec.endsWith('!'), model = noThink ? spec.slice(0, -1) : spec;
  return new Promise((resolve, reject) => {
    const args = ['-p', '--model', model, '--output-format', 'json', '--effort', effort || process.env.MYTHLOOM_EFFORT || 'low',
      '--system-prompt', SYSTEM, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence'];
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: CWD, env: noThink ? { ...process.env, MAX_THINKING_TOKENS: '0' } : process.env });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')); }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error) return reject(new Error(String(j.result || 'claude error').slice(0, 200)));
        const u = j.usage || {};
        resolve({ text: j.result || '', usage: { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0 }, ms: j.duration_ms });
      } catch { reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 200)}`)); }
    });
    child.stdin.end(prompt);
  });
}

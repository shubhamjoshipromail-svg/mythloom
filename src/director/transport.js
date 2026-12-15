// Where completions come from. In order of preference:
//  1. a published Claude artifact: the `sample` capability, billed to whoever is viewing the page
//  2. the local dev server, which shells out to the Claude Code CLI on the developer's own account
//  3. nothing: the game still runs, on the dice-built fallback
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// at most `n` requests in flight; the rest queue. Keeps bursts (sprite batches) polite.
function limiter(n) {
  let active = 0; const queue = [];
  const next = () => { if (active >= n || !queue.length) return; active++; const { fn, resolve, reject } = queue.shift(); fn().then(resolve, reject).finally(() => { active--; next(); }); };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

function artifactTransport(sample) {
  const limit = limiter(3);
  return {
    name: 'artifact', label: 'Directed live by Claude, on your own plan',
    complete: (prompt, { tier = 'default', onText, signal } = {}) => limit(async () => {
      const r = await sample(prompt, { modelTier: tier === 'art' ? 'default' : tier, onText, signal, cache: false }); // 'art' is a local-server tier
      return { text: r.text || '' };
    }),
  };
}

async function devTransport() {
  try {
    const h = await fetch('api/health', { signal: AbortSignal.timeout(2500) });
    if (h.ok && (await h.json()).claude) return {
      name: 'dev', label: 'Directed live by Claude, through Claude Code on this machine',
      async complete(prompt, { tier = 'default', signal, timeoutMs } = {}) {
        const r = await fetch('api/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt, tier, timeoutMs }), signal });
        const j = await r.json();
        if (!r.ok) throw Object.assign(new Error(j.error || 'request failed'), { code: j.code });
        return { text: j.text, usage: j.usage };
      },
    };
  } catch { /* not running under the dev server */ }
  return null;
}

// Calls `found(transport | null)` once with the first answer, and again if the artifact runtime
// answers late (it can take a while when the page is opened somewhere it has to ask first).
export async function watchTransport(found) {
  const local = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  if (local) { const dev = await devTransport(); if (dev) return found(dev); }
  for (let i = 0; i < 15 && !(window.claude && typeof window.claude.use === 'function'); i++) await sleep(100);
  if (!(window.claude && typeof window.claude.use === 'function')) return found(null);
  let settled = false;
  const pending = Promise.resolve().then(() => window.claude.use('sample')).catch(() => null);
  pending.then((sample) => { const t = sample ? artifactTransport(sample) : null; if (settled ? t : true) found(t); settled = true; });
  await Promise.race([pending, sleep(6000)]);
  if (!settled) { settled = true; found(null); }
}

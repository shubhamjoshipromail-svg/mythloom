#!/usr/bin/env node
// Play Mythloom: serves the prebuilt game on localhost and opens it. Worlds are directed by the
// Claude Code CLI you are signed in to (https://claude.com/claude-code); without it the game
// still runs, on a dice-built world.
//   mythloom [--port 5174] [--no-open] [--model sonnet] [--effort low]
const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : undefined; };
if (a.includes('--help') || a.includes('-h')) { console.log('mythloom [--port 5174] [--no-open] [--model haiku|sonnet|opus] [--effort low|medium|high]'); process.exit(0); }
process.env.MYTHLOOM_DIST = '1';
if (!a.includes('--no-open')) process.env.MYTHLOOM_OPEN = '1';
if (opt('port')) process.env.PORT = opt('port');
if (opt('model')) process.env.MYTHLOOM_MODEL_DEFAULT = opt('model');
if (opt('effort')) process.env.MYTHLOOM_EFFORT = opt('effort');
await import('../server/dev.mjs');

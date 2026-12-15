# Mythloom: guide for coding agents

Mythloom is a turn-based pixel RPG in the browser. A deterministic engine runs the game; Claude
is asked for content (worlds, regions, sprites, dialogue, music) as text and never touches
state directly. No API key is used anywhere: completions come from the player's own Claude plan.

## Run it for a user

```bash
node bin/mythloom.mjs          # serves the prebuilt game at http://127.0.0.1:5174 and opens it
```

Needs Node 20+ and nothing else (no `npm install`) because `dist/index.html` is committed.
For live worlds the `claude` command (Claude Code) must be installed and signed in; without
it the game still runs on a dice-built world and says so on the title screen.
Flags: `--port N`, `--no-open`, `--model haiku|sonnet|opus`, `--effort low|medium|high`.

Do not ask the user for an API key. Do not bind the server to anything but localhost.

## Work on it

```bash
npm install        # only esbuild
npm run dev        # like the above but rebuilds from src/ on every page load
npm test           # about 70 tests, 30 s; includes bot playthroughs for balance
npm run build      # writes dist/index.html; commit it with your change (CI checks it is current)
npm run bench -- --models haiku,sonnet --worlds 2   # live model comparison; spends real tokens
```

## Layout

| Path | What it is |
| --- | --- |
| `src/engine/` | The game: map generation, combat, statuses, terrain, region laws, balance. Pure, seeded, no DOM. |
| `src/engine/constants.js` | The vocabulary Claude may use (roles, shapes, effects, layouts, laws, voices). The single source of truth. |
| `src/director/prompts.js` | Every prompt the game sends. Built from the constants. |
| `src/director/director.js` | Sends prompts, retries once, falls back to `src/content/fallback.js`. |
| `src/content/schema.js` | Repairs and clamps whatever Claude returns. Nothing reaches the engine unvalidated. |
| `src/director/transport.js` | Where completions come from: Claude artifact runtime, the local server, or nothing. |
| `src/render/`, `src/audio.js`, `src/main.js` | Canvas renderer, synthesised sound and music, UI glue. |
| `server/` | Local play server. `claude-cli.mjs` runs `claude -p` with no tools in an empty folder. |
| `tests/` | `node --test`. `bot.js` plays whole runs to check difficulty. |
| `tools/bench-models.mjs` | Compares models as director and counts vocabulary slips. |
| `skills/play/`, `.claude-plugin/` | Claude Code plugin: `/mythloom:play`. |

## Rules that keep the game fair and cheap

1. **Claude never sets a number.** It picks from the vocabulary and gives `power` 1-3;
   `src/engine/balance.js` turns that into stats from the difficulty budget. Do not add prompt
   fields for damage, health, prices or cooldowns.
2. **Adding something Claude can choose** (a law, a layout, an effect) takes four edits: the
   constant, the engine behaviour, the validator in `schema.js`, and a test. The prompt picks
   it up from the constant. Add it to `tools/bench-models.mjs` checks too.
3. **Every prompt is self-contained.** There is no chat history; continuity is the short
   `ledger` of facts. Keep it that way: it is why a whole world costs about 20k tokens each way.
4. **Assume the reply is wrong.** New fields need a default, a clamp and a fallback world that
   works without them. Old saves must still load.
5. **Nothing a prompt says can reach the machine.** The CLI is run with `--tools ''`, no MCP
   servers, no settings, in an empty temp folder. Do not loosen that.
6. **No downloaded assets and no runtime dependencies.** Sprites are drawn by Claude or by
   `src/render/art.js`; sound is synthesised. `dist/index.html` must stay one file.

## Checking your change

Run `npm test`. For anything visible, run `npm run dev`, start a world and look. For anything
that changes a prompt, run the bench on at least `haiku` and `sonnet` and compare slips and
timings with the table in the README.

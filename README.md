# Mythloom

**An RPG that Claude writes while you play it.** Type a theme and a goal. Claude invents the
world, its regions, the enemies and their weaknesses, the people you can talk to, the items,
the dilemmas, the pixel art and the music. Nothing is pre-authored except the rules, and no two
runs are the same.

It runs on your own Claude plan. There is no API key, no account with us, and no server of ours.

> "a night market run by moths on the back of a sleeping giant" + "buy back the name I sold"
> became *The Name Under the Lanterns*: three regions, a dark-law bazaar, a boss with its own tune.

![Mythloom: two worlds Claude made from one line each, with their maps and monsters](docs/cover.svg)

## Play

**In the browser, nothing to install:** a Claude artifact version exists (each player's own
Claude plan pays for their world). Its link will be added here once it is shared publicly.

**On your machine,** with [Node.js](https://nodejs.org) 20+ and
[Claude Code](https://claude.com/claude-code) signed in:

```bash
git clone https://github.com/shubhamjoshipromail-svg/mythloom && cd mythloom
node bin/mythloom.mjs
```

That serves the game at `http://127.0.0.1:5174` and opens it. No `npm install` is needed to play.

**From inside Claude Code,** as a plugin:

```
/plugin install mythloom --marketplace shubhamjoshipromail-svg/mythloom
/mythloom:play
```

Without Claude available the game still runs, on a dice-built world, and says so.

## Which Claude model?

Measured with `npm run bench` (four worlds per model, low effort, December 2026). A "slip" is
a value outside the game's vocabulary that the validator had to repair.

| Model | Worlds that worked | Slips per world | Sprites usable | Wait for world | Wait per region |
| --- | --- | --- | --- | --- | --- |
| Haiku | 4 of 4 | 0.0 | 100% | 19 s | 21 s |
| Sonnet (default) | 4 of 4 | 0.3 | 100% | 17 s | 33 s |
| Opus | 4 of 4 | 0.0 | 100% | 24 s | 45 s |

All three work. Haiku is the quickest and cheapest; Sonnet is the default; Opus is slower for
little gain. One world's opening (world, first region, about 19 sprites, a conversation) costs
about 15k tokens read and 8k written. Choose with `--model haiku|sonnet|opus`.

Two things made the small models work, and are worth knowing if you build something similar:

- **Sprites go to an older Haiku with thinking switched off.** The newest small models spend
  20-30k hidden thinking tokens (over two minutes) on one batch of six 16x16 sprites. The same
  batch takes about 10 seconds and 700 tokens without thinking, and looks the same.
- **Never trust the reply's syntax.** Haiku copies `"scale":dorian` from a format spec without
  the quotes. The parser repairs bare words and trailing commas instead of failing the world.

## How it works

- **The engine owns every number.** `src/engine/` is a deterministic roguelike: map generation,
  field of view, pathfinding, combat, statuses, terrain (fire spreads through growth, frost
  freezes liquid, clouds detonate), items, levelling.
- **Claude is the director.** `src/director/` asks for content in a fixed vocabulary (roles,
  shapes, effect kinds, elements). `src/content/schema.js` repairs and clamps whatever comes
  back; `src/engine/balance.js` prices it. Claude cannot make the game easy or impossible:
  it picks the flavour, the engine sets the stats from a difficulty budget.
- **Biomes are more than a look.** For each region Claude picks one of ten layouts (caves,
  ruins, wilds, fortress, islands, village, canyon, labyrinth, dunes, rings), floor and wall
  materials, colours, and one *law*: a standing rule the engine runs.
  - `tide`: shallows drain and flood on a cycle; the flood sweeps away whatever stands there.
  - `dark`: everyone sees only a few steps; a blow on the unaware strikes double.
  - `barrage`: marked ground is struck two turns later, friend or foe.
  - `creep`: the hazard spreads the longer you stay.
  - `thicket`: growth hides whoever stands in it, and grows back.
  - `gale`: a regular gust throws everything in the open two steps downwind.

  Claude also names and draws two or three kinds of landmark per region. They are solid
  scenery; some burn away and some burst when fire reaches them.
- **Each world has its own score.** Claude picks an instrument set (chip, bells, strings, flute,
  pluck, organ, drone), a mood, tempo, key and scale, and composes a main tune and a boss tune in
  a compact `step/length` notation. `src/audio.js` plays the tune as written, fits chords under
  it, answers it with generated phrases, and switches to the boss tune while the boss is on you.
- **Difficulty** has four settings plus a pressure value that rises when you coast and never
  drops below the setting's floor.
- **Continuity without a transcript.** Each region is generated from a short ledger of what
  actually happened (your choice, your deaths, what you improvised), not from chat history,
  which keeps a whole three-region world at roughly 35k tokens read and 25k written.
- **If Claude is unreachable** the game still runs on a dice-built fallback and says so.

## Develop

```bash
npm install
npm run dev      # rebuilds from src/ on every page load
npm test         # engine, validator, map, audio and server tests, plus bot win-rate checks
npm run build    # one self-contained dist/index.html (commit it)
npm run bench -- --models haiku,sonnet --worlds 2   # live model comparison; spends tokens
```

`dist/index.html` is a single file that can be published as a Claude artifact with the
`sample` capability, where each player's own Claude plan pays for their world.

Settings (environment): `MYTHLOOM_EFFORT` (default `low`), `MYTHLOOM_MODEL_QUICK|DEFAULT|ART`
(default `haiku`, `sonnet`, `claude-haiku-4-5!`; a trailing `!` switches thinking off),
`MYTHLOOM_MAX_CALLS`, `PORT`.

Coding agents: read [AGENTS.md](AGENTS.md).

## Safety and privacy

- The local server listens on localhost only and refuses requests from other websites.
- Claude is run with no tools, no MCP servers and no settings, in an empty temporary folder.
  What you type as a theme is sent to Claude as text and can do nothing on your machine.
- Nothing is sent anywhere except to Claude, through your own sign-in. Saves stay in your browser.

## Controls

WASD or arrows to move and attack, click to walk or target, space to wait, 1-4 abilities,
5-0 consumables, Q improvise (describe anything; Claude judges it, the dice decide),
I pack, J journal and director log, Esc cancel.

## Licence

MIT. See [LICENSE](LICENSE).

---
name: play
description: Start the Mythloom game (an RPG that Claude writes live) on this machine and open it in the browser. Use when the user asks to play Mythloom, start the game, or try a world with a given theme.
---

# Play Mythloom

Mythloom is a browser game served from this machine. A small local server hands the game's
requests to the `claude` command line, so worlds are generated on the user's own Claude plan.
You do not play the game or generate its content yourself; you start it and get out of the way.

## Steps

1. Check Node.js 20 or newer is installed: `node --version`. If not, tell the user to install
   it from https://nodejs.org and stop.
2. Start the server in the background (it keeps running until stopped):

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/bin/mythloom.mjs"
   ```

   Outside a plugin install, from a checkout of the repository: `node bin/mythloom.mjs`.
   It prints `Mythloom: http://127.0.0.1:5174` and opens the browser. If the port is taken it
   says so; retry with `--port 5175`.
3. Tell the user the address and that the game is ready. Mention they can type any theme and
   goal on the title screen, or press "Surprise me".

## Options

- `--model haiku|sonnet|opus`: which Claude model writes worlds (default `sonnet`).
- `--effort low|medium|high`: how hard it thinks (default `low`; higher is slower).
- `--port N`, `--no-open`.

## If something is wrong

- The title screen says the world will be "unscripted": the `claude` command was not found or
  is not signed in. Have the user run `claude` once in a terminal and sign in, then restart.
- Worlds take 30-60 seconds to begin. That is generation time, not a hang; the title screen
  shows progress and the journal (J) lists every request and what it cost.
- To stop the game, stop the background server process you started.

## What not to do

- Do not pass an API key, and do not ask the user for one. The game never needs it.
- Do not expose the server beyond localhost; it spends the user's Claude plan.

# Launch posts (drafts)

Nothing here has been posted. Edit the voice to sound like you before sending.
Repo: https://github.com/shubhamjoshipromail-svg/mythloom

## Hacker News

Link the repo, not the video. Post it yourself, then add the first comment straight away.
Do not ask anyone for upvotes.

**Title**

    Show HN: Mythloom – an RPG where Claude writes the world and an engine keeps score

**First comment**

    I wanted a game that is different every time without it turning into an AI text
    adventure where anything goes. So Mythloom splits the job in two.

    You type a theme ("a desert of singing glass dunes under two suns"). Claude writes
    the world: story, regions, enemies, abilities, 16x16 sprites as text, and a tune.
    It never sets a number. It picks from a fixed vocabulary (roles, effect kinds,
    layouts, one "law" per region) and gives each thing a power of 1 to 3. A
    deterministic engine turns that into stats from a difficulty budget, validates and
    repairs everything Claude returns, and runs the turn-based game.

    There is no API key and no server of mine. It runs on your own Claude plan, either
    through a small local server that calls the `claude` CLI with no tools in an empty
    folder, or as a Claude artifact. Without Claude it still runs on a dice-built world.

    Things I learned that might be useful to others:
    - Small models returned JSON with unquoted enum words. A repair pass fixed that.
    - Models cannot count note lengths. Writing tunes in bars of 16 fixed it.
    - Left to choose, every model picked the same rule and the same instrument. The
      engine now deals each run a seeded hand to choose from.
    - Haiku spent 20k+ hidden thinking tokens on a six-sprite batch. Pinning the art
      calls to a model with thinking off took it from about two minutes to about ten
      seconds.

    A world is roughly 15k tokens in and 9k out and takes about a minute to build.
    The trailer is rendered from the real engine with a bot holding the controller;
    the build time shown in it is labelled as sped up.

    It is MIT. One file, no runtime dependencies, about 70 tests. Happy to answer
    anything, and I would like to hear where it breaks.

## X

Attach `video/out/trailer-small.mp4`.

**Post 1**

    Type a few words. Get a whole RPG.

    Mythloom: Claude writes the world (story, enemies, sprites, even the music).
    A fixed engine keeps score, so it stays a fair game.

    Open source. No API key, it runs on your own Claude plan.

**Post 2 (reply)**

    How it stays fair: Claude never sets a number. It picks from a fixed vocabulary
    and the engine prices everything. Same rules every run, different world every run.

**Post 3 (reply)**

    Code, and how to run it in one line:
    github.com/shubhamjoshipromail-svg/mythloom

## LinkedIn

Attach the video. Put the link in the first comment rather than the post.

    I built a game that writes itself while you play.

    You type a theme, a few words. Claude writes the whole world from it: the story,
    the regions, the enemies and what they do, the pixel art, and a tune. Then you
    play it as a turn-based RPG in the browser.

    The part I care about most is what the AI is not allowed to do. It never sets a
    number. It chooses from a fixed vocabulary, and a deterministic engine turns those
    choices into stats, checks everything, and runs the game. That is why a different
    theme gives a different game and not a broken one.

    A few things made it practical:
    - It runs on the player's own Claude plan. No API key and no server bill.
    - A full world costs about 15k tokens in and 9k out.
    - It works on the small, fast models, after a fair amount of work on why it did not.

    It is open source under MIT. Link in the comments.

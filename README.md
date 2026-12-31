# clixad

A terminal coding agent that routes model calls through the Clixad metering gateway. No
subscription: one free limit, plus credits. DeepSeek V4.1 Flash, Claude Haiku 5.5 and Gemini 3.5
Flash-Lite are free every day up to a daily limit, which resets at 00:00 UTC. Which models
are free can change: when yours stops being free, Clixad goes on free with another free model and says
so, and picking yours again with `/model` stays on it with credits. Our own
surveys and the daily login streak raise the limit, each for that day and the next. You earn credits
on the offer walls or buy them. They work on every model and do not expire. Free models use the free
limit first, then credits. Anthropic and Google do not offer their models in every country;
where they do not, DeepSeek V4.1 Flash is the free one in most, and
[the docs](https://clixad.io/docs/models/#countries) name the countries. Keep the CLI up to date (`/update`): the current version has a higher
free limit than older ones.

The free limit is paid for by advertising. With your yes (`/ads`, asked once when the tool opens), an
ad from Gravity, an ad network, sits in a box above the input box, matched to the message you type
for that turn with keys, passwords, email addresses and similar details taken out first; your
files, command output and the model's answers are never sent. Without a yes nothing goes to Gravity
and you use credits or your own OpenRouter key (`/key`) instead. The free limit is used only where
the ad is shown: not in `clixad -p`, with `CLIXAD_SPONSOR=0` or on a terminal too small for the box.
Accounts opened before this rule keep the free limit for 30 days whatever they answer. The
[privacy policy](https://clixad.io/privacy.html), section 8, lists exactly what an ad request carries.

`/model` marks which models are free and shows roughly how many free turns the limit still buys on
each. The same limit goes a lot further on the cheapest one. The status line counts it down,
and once it is gone the model carries on against credits. The REPL names the free models when it
opens and again if your balance runs out. `/help` leads with them too, and a new account starts on
one.

While you type a task, the status line shows roughly what it will cost and whether your credits
cover it, for example `task ≈ 560–3.1k · free` or `task ≈ 7.5k–47k · not enough, /model`. It is an
estimate from the size of the conversation and how tasks usually run; what is charged is what the
model actually used.

The same account also works in the browser, at <https://app.clixad.io/chat>: sign in with the
GitHub account you use here. A model, a reasoning setting, your name and instructions set there or on
its account page hold here too (from 0.0.1-beta.31), and `/model` and `/effort` here hold there.

`/effort` sets how long the model thinks before it answers, saved separately for each model.
Thinking is billed as output tokens like the answer, so a higher setting costs more credits per turn
and a lower one costs less. `auto` leaves the model at its own default, and a model with nothing to
adjust says so. The cost preview is not shown while a setting above the model's default is active,
because it is measured at the defaults.

**Early beta.** Commands, interfaces and credit mechanics may change between beta versions. Run the
most recent published build with:

```bash
npx clixad
```

or install it globally:

```bash
npm install -g clixad
```

When a newer version is out, the REPL says so once a day, and `/update` installs it for a global npm
install. It names the command to run yourself when it cannot, for example when npm may not write to
its global folder.

Requires Node.js >= 20.

## What it does

It reads, searches and edits files and runs shell commands in the directory you start it in, asking
before it changes anything. `shift+tab` cycles through the permission modes. Beyond that:

- **Auto mode** asks you nothing while it works. Commands it knows are harmless run straight away,
  and a short list of destructive ones (`sudo`, deleting your home directory, piping a download into
  a shell, reading your SSH keys) is refused outright. Anything else is checked first by one short
  call to the model you are using, billed like any other call, and if that check cannot run you are
  asked instead. It is offered on every model except GLM 5.3 Flash.

- **Reads the web:** searches for current documentation and error messages, and fetches a page,
  JSON endpoint or PDF to read it.
- **Runs things in the background:** dev servers, watchers, tailed logs. They keep running across
  turns; `/bg` lists them and stops them, and nothing survives the session.
- **Looks at images:** point it at a screenshot with `@shot.png` and it sees the picture, not the
  filename.
- **Delegates wide searches** to a sub-agent, so the forty files it opened to find the three that
  mattered stay out of the conversation you are paying for.
- **Takes back a message:** `/undo` puts your last message back in the input box to edit and send
  again. The files the agent changed for it stay changed, and the credits it used stay spent; it says
  which files.
- **Keeps a task list** on multi-step work, and **asks you** when guessing wrong would waste real
  work.
- **Finishes long tasks on its own:** one message may run up to 100 model calls before the agent
  stops and asks you to continue, and it stops sooner if it repeats the same tool calls with the
  same results four times in a row. Either way it says why and what the turn cost. `/steps` shows
  the limit and `/steps 200` raises it (10 to 500).
- **Keeps going when your credits run out:** carry on with your own OpenRouter key (`/key sk-or-…`,
  the same model billed to your OpenRouter account) or with a model running on your machine
  (`/local`, for Ollama, LM Studio or any OpenAI-compatible server at `CLIXAD_LOCAL_URL`). Those
  requests go from your machine to that provider and not through Clixad; afterwards the agent tells
  Clixad only how many requests and tokens they took. `/key off` and `/local off` switch back.
- **Uses MCP servers** you configure in `.mcp.json` or `~/.clixad/mcp.json`; `/mcp` shows their
  status. Every tool a server offers is put to you before it runs. A server from a project's
  `.mcp.json` or `.clixad/mcp.json` starts only after you approve it (asked once per project, and
  again if its entry changes; `/mcp approve` starts one later). A server gets `PATH`, `HOME` and the
  locale from your environment and nothing else, so pass what it needs in its `env`, for example
  `"env": { "GITHUB_TOKEN": "${GITHUB_TOKEN}" }`.

Type `/help` for the commands, `@` to attach a file, and `!` to run a shell command yourself.

## Build from source

The source is at <https://github.com/clixad/cli>. It is the CLI only: the gateway it talks to,
which meters model calls and keeps your balance, is a separate service and is not part of it.

```bash
git clone https://github.com/clixad/cli.git
cd cli
npm ci
npm run build       # bundles the CLI into dist/
node dist/clixad.mjs --version
npm test
npm run typecheck
```

`npm start` runs the CLI from source without building it.

## Issues and pull requests

Bug reports and feature requests are welcome, as
[GitHub issues](https://github.com/clixad/cli/issues) or on
[Discord](https://discord.gg/bD6FYdJfcy).

We don't accept pull requests. Clixad is developed in a private repository, and
github.com/clixad/cli is an automatic one-way copy of the CLI's part of it, so a pull request has
nowhere to be merged and is closed automatically. If you have a fix in mind, describe it in an
issue.

Please report security problems by email to [info@clixad.io](mailto:info@clixad.io), not in a
public GitHub issue. See [SECURITY.md](https://github.com/clixad/cli/blob/main/SECURITY.md).

## Status

Pre-release, published under the `beta` dist-tag. `npx clixad` resolves to the latest published
version. Signups are open: `clixad` creates your account with GitHub the first time you run it.

## License

Copyright 2026 Florian Rappold. Licensed under the [Apache License 2.0](LICENSE); see also
[NOTICE](NOTICE).

The license covers the CLI's source code. Using the Clixad service through it is subject to the
[terms](https://clixad.io/terms.html), and the license does not cover the Clixad name or logo.

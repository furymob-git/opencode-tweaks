# opencode-tweaks

[![CI](https://github.com/furymob-git/opencode-tweaks/actions/workflows/ci.yml/badge.svg)](https://github.com/furymob-git/opencode-tweaks/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Settings and small interface improvements for [OpenCode](https://opencode.ai), collected in one place.

OpenCode is already comfortable out of the box. This plugin is for the details you may still want to tune: a command
that is missing, a keybinding that does not fit your workflow, a behavior you would rather switch off. Every tweak is
optional, and the defaults stay exactly where they are.

## Status

Early development. The `/tweaks` menu with its `Info` section, the OpenCode Go quota sidebar, the `/quota` history report,
`/spend`, the `/progress` strip, and portable conversations are in place. Both the tweak list and the configuration
format may change before the first stable release.

## Principles

- **Sensible defaults.** Tweaks are on out of the box, tuned to the setup that works best day to day. Every one has a
  switch in `/tweaks` when you want OpenCode untouched.
- **Native first.** If OpenCode already handles something well, this plugin does not replace it.
- **Public API only.** No forks, patches, or private imports. Everything goes through `@opencode/plugin`.
- **Small surface.** Each tweak is isolated and documented, so you can see exactly what it changes.

## Requirements

- OpenCode 2.x
- Node.js 24 or newer for local development

## Install

```sh
opencode plugin add opencode-tweaks
```

Or let OpenCode install and verify it for you. Paste this prompt into a session:

```text
Install the opencode-tweaks plugin on this machine.

- Run `opencode --version` first and stop with a clear message if it is not 2.x.
- Run `opencode plugin add opencode-tweaks`.
- Run `opencode plugin list` and confirm opencode-tweaks is registered.
- Tell me the plugin version, the config file that changed, and anything I need to restart.
- Do not edit my existing settings or plugin options.
```

To add it by hand, put it in the `plugins` list in `opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-tweaks"]
}
```

To follow the source instead, point the same list at a local checkout, such as `"../opencode-tweaks"`. Relative paths
resolve from the config file that contains the entry and must point at a directory.

## Settings

Run `/tweaks` to open the settings menu. It follows OpenCode's own settings screen: the search box sits on top, and rows
run edge to edge with a selection bar. The selected row's description sits below the list, and the value on the right
shows `‹ ›` while it changes with `←`/`→`, or `↵` when the row opens another page. Search matches titles, categories,
and descriptions.

The menu opens on the tweak list. Selecting a tweak shows its settings; boolean settings toggle in place, other settings
cycle through their values with `enter` or `←`/`→`. The list ends with an `Info` section for read-only local statistics:
`Project`, `Progress`, `Portable`, `Tweaks`, and `Prompt cost`. Selecting one opens that group's values. `ctrl+r` resets
the selected setting, or rescans portable files from the `Portable` group. `esc` goes back to the list from a tweak or
an info group, and closes the menu from the list.

The command also appears in the palette under `Tweaks`. Its id is `opencode-tweaks.tweaks` if you want to bind a key in
`cli.json`.

Values are resolved in this order:

1. a value changed from `/tweaks` and stored locally by the plugin
2. an option in `opencode.json`
3. the default in the tweak definition

Options are useful when you want the same configuration on several machines:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-tweaks",
      "options": {
        "quota": {
          "enabled": true,
          "barWidth": 30
        }
      }
    }
  ]
}
```

Resetting a setting drops the local value, so the option or default applies again.

## Tweaks

`/tweaks` groups these into three sections: `Budget`, `Usage`, and `Sessions`. An `Info` section follows them with
read-only local statistics.

| Section  | Tweak      | What it does                                                       | Default |
| -------- | ---------- | ------------------------------------------------------------------ | ------- |
| Budget   | `quota`    | Provider quota, daily budget, and the `/quota` report.             | On      |
| Budget   | `limits`   | Ask before a turn once the daily budget is spent.                  | Off     |
| Budget   | `spend`    | `/spend` spending report for recent sessions.                      | On      |
| Usage    | `tokens`   | Token usage per turn, plus session totals at the bottom.           | On      |
| Usage    | `cost`     | Cost per turn, plus session totals at the bottom.                  | On      |
| Usage    | `model`    | Current model list price and peak state in the sidebar.            | On      |
| Sessions | `progress` | Live plan progress; free unless `Model estimate` is on.            | On      |
| Sessions | `portable` | Conversations carried with the workspace and reopened on every PC. | On      |
| Sessions | `auto`     | A conductor mode that plans and delegates to a team of subagents.  | Off     |

### Quota

Quota shows the OpenCode Go limits for the 5h, 7d, and 30d windows. It uses the active OpenCode Console sign-in when
there is one, then an `opencode-go` API key. Sign in with `opencode auth login opencode` or
`opencode auth login opencode-go` before enabling the tweak.

The panel refreshes every two minutes, and a failed read retries after twenty seconds and keeps the last rows. Click the
`Quota` header to collapse or expand the rows. Bar width defaults to `auto`, which uses the space the sidebar leaves
after the percent and reset columns. A fixed width is available from `/tweaks`.

`Percent decimals` chooses 0, 1, or 2 decimals for every percentage, the `day` row included. The Console endpoints
publish a finer share than a whole percent, so the figures move between points instead of jumping a whole one; a source
that only reports whole percents shows the same value either way.

The provider name sits on the `Quota` line by default and can be aligned left, center, or right. Turning
`One tab per provider` off gives it a line of its own, above the rows that collapse underneath.

`Current provider only` is on by default. Each quota source is registered on the server under the provider ID the model
catalog uses, so the panel names no provider itself and follows the model in use: it appears for a provider whose quota
the plugin can read, and stays hidden for one that publishes none. Turn the setting off to show every quota the plugin
knows at once. OpenCode Go is the only source today; adding another is a reader and one entry in the registry.

`Daily budget` adds a `day` row under the longest window: the share of that quota set aside for today, spread over the
workdays left before it resets. The bar starts full each morning and empties as the provider reports less quota, so you
see how much of today's share is left. It takes the theme accent color and turns orange near the end, then red once the
share is spent. The figures are frozen at the first reading of the day, so the bar only moves when quota is used, not
on every refresh.

`Reserve` keeps a percentage of the window out of the daily budget, so the month does not end at zero. The `Workdays`
settings choose which weekdays count; every day counts by default, and a day left off gets no budget and shows `rest` on
the row. The budget resets at local midnight, and a changed provider reset or workday pattern starts a fresh one.

### Limits

The `limits` tweak holds optional guardrails. Its `Enabled` master switch is off by default and gates every check: with
it off, nothing below it can run. `Daily check` is on by default inside, so turning `Enabled` on is enough to get the
daily budget check.

When the daily check runs, the first turn started after the day's share is spent shows a dialog: `Keep going` leaves the
turn running and dismisses the check for the rest of the day, `Stop turn` interrupts that turn, and `esc` leaves it
running and dismisses the check the same way. It fires at most once per provider and day, only while the quota panel and
`Daily budget` are on, and it never blocks a turn on its own.

The daily share it checks comes from the quota panel's `day` row. The tweak is separate so the quota panel stays purely
informational: turning `Enabled` off leaves the budget display untouched and removes the check entirely.

### Quota history

`/quota` opens a daily report for the quota window the sidebar follows. It records one reading per day and lists the
percentage points spent on each of seven days, with a bar scaled to the day's planned share. A day without a reading
shows a dash, and a day above its share turns orange. `←`/`→` moves the report one week back and forward again, up to
three weeks behind today, which is all the history keeps; `r` reads the quota again and `esc` closes it.

`Week view` is on by default: the rows run Monday to Sunday for the current week, and the arrows move a whole week.
Turn it off for a rolling window that ends today, where the arrows move seven days at a time. The header names the
provider and the window, with the day's budget the bars are measured against. The footer sums the days on screen and
gives the average per day.

A full bar stands for the day's planned share, the same allowance the `day` row uses, with one percentage point as the
smallest scale, so a quiet day stays short instead of filling the row. The reading of a day is the last one the panel
saw, and a day without a reading never borrows the previous day's baseline. History keeps 31 days on disk, clears when
the provider reset moves, and starts again from the first reading of the new window. The panel records while it is on;
opening `/quota` records today's reading too, so the report is current even when the panel is off.

`Daily history` turns recording off and removes `/quota` from the palette and slash completion. The command also
appears in the palette under `Tweaks`, with id `opencode-tweaks.quota`.

### Spend

`/spend` opens a spending report for the sessions the TUI keeps. It reads the messages the client already synced, so
it makes no provider call and needs no server endpoint. The dialog shows what today and the selected window cost, the
generated tokens, the cache hit rate, and how many sessions and turns are in the window. `esc` closes it, `←`/`→`
switches the window between 7, 14, and 30 days, and `r` reads the sessions again. The chosen window is saved for the
next report. The command also appears in the palette under `Tweaks`, with id `opencode-tweaks.spend`.

Costs are what the provider reported, with a list-price estimate when it reported nothing and the catalog knows the
model, so a free plan still shows the API rates. The per-model split sorts by cost and keeps the six most expensive
models, with a `+N more` line for the rest. `Window` picks the opening window, and `Per-model split` and
`Cache hit rate` hide their part of the report. `Enabled` removes `/spend` from the palette and slash completion.

The report covers the sessions the TUI lists, subagents included, and reads the hundred most recently updated ones in
the window. A session whose messages are not loaded yet is synced when the dialog opens; a failed sync keeps whatever
messages were already there, so a session that has never been opened may contribute only its loaded turns.

### Tokens

Tokens shows two token counts, each with its own toggle.

`Turn tokens` adds what the latest finished turn spent to its `tok/s` line: `12.3K tok · 62.2 tok/s`. OpenCode draws
that line itself and publishes no slot inside it, so the tweak splices the value into the line's text node and repairs
the splice while a turn runs. That placement is best effort and may lag or break when OpenCode changes the line. When the
splice is not available the count stays out of the line rather than moving elsewhere.

The line belongs to the turn that finished above it, so each line keeps its own figures: while the next turn runs, the
previous line still shows the previous turn's numbers rather than the running one's. When a turn finishes, its line
receives its figures and the older lines keep theirs.

`First token time` controls the host's own `1.7s ttft` figure at the end of that line: it is off by default, so the
span is removed and `tok/s` stays alone. Turning it on restores the host's figure.

`Session tokens` adds the session's total usage to the bottom status line, before the host's context figure:
`1 shell · 790.6K tok total · 115K (29%)`. When the cost tweak is on, its figure sits between the total and the
context. It reads the counters the session itself keeps, so the number stays exact even when the transcript has only
loaded its latest messages. The figures follow the shell indicator when one is running and otherwise open the context
text, so the order stays shell, total, session cost, context. OpenCode draws those texts itself and publishes no slot
inside them, so the figures are spliced in and repaired while the line changes; when the splice is not available the
figures stay out of the line rather than moving elsewhere.

`Token count` picks what the numbers add up. `Generated only` is the default: it keeps just what the model wrote.
`New tokens` adds prompt, completion, reasoning, and cache writes, without cache reads, because a turn re-reads the
whole context at every step and those reads would dwarf everything else. `Everything` matches the counters `/stats`
reports, cache reads included. `Include subagents` is on by default, so both session totals cover the whole session tree
instead of only the session on screen; the per-turn figures always stay on the session on screen, because a prompt
belongs to it. `Token format` switches between compact counts such as `12.4K` and every digit such as `12,431`.

### Cost

Cost shows what a turn and the session spent, each with its own toggle. It reads the same counters as Tokens, and
either tweak can be off without hiding the other.

`Turn cost` adds that turn's cost after the throughput figure: `62.2 tok/s · $0.0042`.

`Session cost` adds the session's total cost to the bottom status line, before the host's context figure:
`1 shell · 790.6K tok total · $0.91 · 115K (29%)`. It follows the same session tree as the token total, including
`Include subagents`.

Costs come from what the provider reports, so a free plan shows `$0.00`. `Cost decimals` controls the decimals:
`Auto` keeps two decimals and grows until the first significant digit shows (`$0.004`), while a fixed choice always
keeps that many (`$0.0042`).

`Price windows` marks rounds billed above the catalog price. DeepSeek doubles its listed prices from 01:00 to
04:00 and from 06:00 to 10:00 UTC, Monday to Friday, and bills Chinese public holidays at the off-peak rate; OpenCode
Go publishes the same DeepSeek rates. The badge reads `peak ×2` beside the turn cost when that round started in a peak
window, so it stays on screen after the window closes. The catalog already holds the off-peak price, so the figures
themselves stay the listed rate. The 2026 and 2027 holidays are built in; update `src/usage/price-window.ts` when the
next calendar is published.

`Estimate cost` fills in a price the provider did not report, using the model's list price from the same catalog
OpenCode already synced: prompt, completion, reasoning billed as output, and cache traffic, each at its own rate. A
provider that reports a price always wins, and a session that changed model is estimated with the model it ended on, so
treat the figure as an estimate. This is what makes the OpenCode Go monthly credit readable: the plan reports `$0.00`
per turn, and the estimate follows the API rates instead. Costs use the raw counters whatever `Token count` says.

The cost settings used to live in the Tokens entry. A choice saved there before the split keeps applying.

### Model

Model shows the current model's list price in the sidebar, under the quota. The model name, provider, and variant
already sit on the bottom bar, so the card only carries the rates and the peak state. The rates follow the prompt's
selected model, so picking another one in `/models` updates them at once, before the next turn. Click the `Model`
header to collapse or expand it.

`Input price`, `Output price`, and `Cache read price` choose the rates, all in dollars per million tokens. The card
draws them as a price list with the labels on the left and the values in the theme accent. `Price alignment` picks
whether the prices start on one shared column (`left`) or sit against the right edge (`right`). It uses the catalog
price that applies to the session's context, so a long-context tier shows the higher rate with its threshold
(`>512K`).

A model that bills nothing, such as a free promo, follows `Free models`. `List price` shows the rates of the paid
catalog entry it borrows. `Free label` shows a single `Free` line instead. `Hide card` removes the card until a paid
model is selected.

`Peak state` puts the price multiplier on the right of the card header for schedules the plugin knows, such as
DeepSeek and OpenCode Go: `×2` in the warning colour during the higher window and `×1` in the normal text colour off
it. A model without a schedule shows nothing. The marker stays visible when the card is collapsed. `Peak only` hides
`×1`, so the header stays empty at the base price. The badge on the turn cost still records the window each round
started in.

### Progress

A live strip above the prompt follows the plan the agent writes with `todowrite`, or a completion estimate the model
gives when you ask for one. By default it reads the todo list from the session messages, so it adds no tool, no prompt
text, and no model request: the default path costs `0` prompt tokens.

The plan is OpenCode's own todo tool, enabled with `experimental.todo: true`. Without a plan or an estimate, the strip
shows an indeterminate activity line with the running tool or step and the elapsed time. That label comes from messages
already on screen, never from the model.

`When to show` defaults to `On /progress`. The strip stays hidden until `/progress` arms the current turn; run it again
to disarm. The command also works mid-turn, so the bar appears with the turn's real elapsed time instead of starting at
zero; the estimate instruction follows on the next model request of that turn. `Every turn` shows the strip for any
running turn that has a plan or a model estimate, without the command.
`Activity fallback` decides whether `Every turn` also shows the activity line when neither exists; `/progress` always
shows it for the armed turn.

`Model estimate` is off by default and is the only setting that spends prompt tokens. When it is on, the plugin appends
one short fixed instruction to the system prompt, roughly 50 tokens, and the model prefixes each visible reply with a
hidden zero-width link whose label and target are both U+200B and whose title is the percentage, such as
`[U+200B](U+200B "67")`. The link renders as nothing and the answer follows on the next line, so the conversation stays
clean and no extra request is made. The instruction is only sent while the strip can use it: an armed turn in
`On /progress`, or any turn in `Every turn`. The system copy is static, so the cached prefix stays stable; each link
costs a few output tokens. The strip follows the last link of the current turn, shows `67%` as the count, and drives the
bar to `67` percent while the turn runs. A successful turn fills the bar and shows `Done` without asking the model for a
final `100`; the instruction caps the link at `99`. A turn that fails or is interrupted keeps the red stopped state. The
parser only accepts the exact hidden link at the start of a reply, with text after it on the same line or the next, so a
visible percentage, a quoted example, or a link-only message never fakes an estimate; the strip falls back to the
activity line instead. Turn the setting off and the instruction disappears; a turn with no estimate costs nothing.
Changing the estimate or update mode mid-session invalidates the cached prefix once. Only the armed sessions, or the
turn on screen in `Every turn`, receive the instruction; subagents and unarmed background sessions keep their normal
prompt.

`Estimate updates` defaults to `Replies only`. `Before tools` asks the model to write one short visible status line
before each tool call, starting with the same hidden link, such as `[U+200B](U+200B "45") Working`. The status line may
be only the link; when a tool call follows it in the same message, the strip still counts it. The parser reads the marker
from that line, so while the strip follows the estimate instead of a fresh todo plan, a long tool loop keeps the
percentage moving between replies. The system instruction is about 25 tokens longer, and a one-line reminder rides at
the end of the turn's user message, about 20 more tokens per request, because models otherwise skip the status line at
the point of a tool call. That reminder is only on the request and is never written to the session. Each status line
adds a few output tokens and one short line per tool call, and on a tool-heavy turn those lines add up and stay in the
conversation as context. `Replies only` adds no chatter.

`Task label` shows the current todo, or the running tool without a plan. It only changes the text: turning it off never
asks the model for anything. `Elapsed time` shows how long the turn has run. `Animation` copies OpenCode's own update
rail: a spring-glided `━` fill over a `·` track, a radius-6 glow that travels along the filled part at the footer's
cell speed, and a 420 ms wash to the success color at the end. The strip widens that glow by four cells, two on each
side, so the sweep reads at a glance. Turning it off snaps the fill, drops the glow, and keeps the track static. The bar
takes the active agent's configured six-digit `color`; without one, it uses the same categorical palette as the agent
label and prompt border, so the strip changes hue with the agent instead of approximating it. When the turn ends, the
completed or stopped state stays for 2.5 seconds by default and then the strip disappears. `Keep after completion`
changes that hold to 1.5 seconds, 5 seconds, or `Never`; `Never` keeps the finished bar until the next turn starts, and
that turn hides it again unless `/progress` is armed or `Every turn` would show it. `Enabled` removes the strip and the
command.

A plan written during the current turn takes priority over an estimate. An older plan that still has open work follows the
estimate, so a fresh percentage is not hidden by a stale list. The bar counts completed todos, leaves cancelled ones
out, and ignores a finished plan from a previous turn. A plan written during the current turn is always used, even when
the agent writes it at the end. An estimate does not need to reach `100%`: a successful turn end fills and completes
the bar.

The `Info` section of `/tweaks` carries the local progress counters (bars shown, plans read, commands run, completed
turns, tracked time, last bar), alongside the project's sessions, tokens, cost, branch, portable file totals, and the
number of enabled tweaks. It is read-only and nothing leaves the machine.

### Auto

Auto adds an `Auto` mode next to Build and Plan. It is off by default; turn it on in `/tweaks` and the mode plus a team of role agents appear: a conductor, a scout, a planner, a worker, a reviewer, and an integrator. The conductor sizes the task first, like a person with a team on call: a small task it does itself in the workspace, a medium one it hands to one worker and reviews, and a large one it plans, runs in parallel waves with worktree isolation, reviews and repairs, then integrates. It never hires for work it can finish itself, and never does alone what would overflow its context. Each role has a fixed prompt and tool set so the cached prefix stays stable.

`Profile` decides how models are picked for each role. `Free` uses only zero-cost models, `Eco` the cheapest that fits, `Balanced` adapts to the task, `Result` prefers quality, and `Unlimited` ignores cost. `Plan first` forces or skips the planner, and `Max parallel workers` caps how many workers run at once. `Conductor model` decides whether the conductor itself gets a routed model from the pool or keeps the one you picked with `/model`; the role subagents are always routed. When the conductor uses its routed model, the composer's model line is shown in italics as a hint that the choice was automatic; an explicit `/model` override stays upright.

The budget has nothing to configure: Auto reads the provider quota (the lowest remaining 5h, 7d or 30d window) and estimates the dollar value left from today's spend, keeping a small reserve unspent. Without quota data a conservative default keeps a paid provider bounded.

Model routing is benchmark-aware. With `Benchmarks` on, Auto reads free, keyless public leaderboards (LMArena, the official SWE-bench boards, Aider Polyglot, LiveBench, the LLM Benchmarks Tracker and ULTRABENCH), caches them locally for `Benchmark cache` days, and matches their model names to your catalog. Each benchmark is normalized inside the snapshot, weighted by source trust, conditions and recency, and folded into per-model skill profiles with a confidence; thin evidence is pulled toward neutral instead of trusted. `Routing weights` tunes the score: capability from those profiles, centered on the neutral prior so a model with no data contributes nothing and a measured model above it contributes positively, context on a two-sided curve (a small window is a real handicap, about 300k is the comfort point, and a 1M or 4M window keeps only a modest bonus with heavy diminishing returns; the center adapts per role, so a scout or worker values a big window more than a conductor), price (scaled by the profile), measured tokens per second, reasoning support, freshness and variants. `Variant routing` gives each role a default effort variant, which a planned task can override with its own effort (0..5) and which a failed attempt raises before a stronger model is tried. The data refreshes itself: when a source is missing from the cache or past `Benchmark cache`, the next Auto configuration fetches it in the background, then re-routes the team. Everything degrades cleanly: no network or no cache falls back to the catalog heuristics, and nothing ever fetches while `Benchmarks` is off. Only public GETs are made, no user data is sent. `/auto benchmarks` shows the cached report; `/auto benchmarks refresh` forces the fetch now. Model names are matched against the catalog with a bounded resolver that groups provider copies, ignores configuration in parentheses and release stamps, and refuses an ambiguous name instead of guessing; a fuzzy match weighs proportionally less than an exact one.

The sidebar's `Agents` module lists the team that will run. Clicking a role opens its ranking as a full-screen page in the spirit of `/stats`: the best score as a block number, a metric row, then every candidate model with the weighted contribution of each routing factor as a solid bar, its effort ladder with the variant it would run and the effort the role asks for, and the model the team currently routes marked as chosen. Four models fit per page. Pages run from the weakest models to the strongest and the view opens on the strongest page; left and right move through them, escape goes back. Speed is measured from your own finished messages (completion time) per provider and model, with the median of the steps and any step long enough to hide a suspend dropped, so a model with no clean measurement shows `n/a` instead of a made-up number.

Subagent sessions of an Auto turn are archived when they finish: they leave the conversation history but stay reachable by ID for the team views. `Subagent history` set to `Keep` leaves them listed instead.

Each delegation can be narrowed, not just briefed: the files a task owns become an enforced edit scope, `limits.deny` blocks tool actions, and `limits.commands` restricts the shell to the listed prefixes. Verification commands always stay allowed, and reading is never restricted by the file scope, so a limited worker can still inspect and check its work. A reviewer may run the verification commands it was given too, so its verdict can rest on executed tests instead of a reading. Worktree isolation is skipped when the workspace is not a git checkout: the task runs in place instead of failing on a host call it cannot serve. A failed attempt escalates to the next model of the router's ladder, a read-only role can fan out into several candidates and keep the best report (`Best of N`), and a finished worker is reviewed and repaired in the same session before being accepted (`Repairs`).

### Portable conversations

`/portable` opens a list of the conversations this workspace keeps in the repository. The first row is the current
conversation. `make portable` creates a separate portable copy: a fork of the local conversation in a new tab, pinned
at the front. The local conversation stays in the session list; the portable copy is the one that follows the
repository file. The portable tab opens as soon as the copy is written, and the local tab closes. Running `/portable`
on the local conversation again opens its portable copy instead of making another one.

`manage` opens a screen for passwords and syncing. It holds `Save now`, which rewrites the repository file from the
portable copy; `Keep a local copy` on a conversation imported from another PC, which forks it into a local
conversation; `Make local again`, which replaces the local copy with the portable one, deletes the portable copy and
its tab, and reopens the local tab; and `Delete portable copy`, which deletes the portable copy and its tab after
writing a recovery file. When no local copy exists, `Make local again` becomes `Delete portable copy`. `Stop syncing`
removes the file but keeps the conversation on this PC as a local one. When `Keep unlocked` is on, the screen toggles
between `Unlock` and `Lock`. Making a conversation portable first offers `Set password` or `Ignore`; a password set
there encrypts the file before it is written. The `Pinned` section lists the other portable conversations with their
state: `synced`, `push`, `update`, `conflict`, `pull`, `locked`, or `broken`.

Portable conversations open as tabs and stay in front of the other tabs. If session tabs are disabled, the list still
opens them through the normal route. The file lives with the code, so the usual `git add`, `git commit`, and `git pull`
move it between machines. The plugin does not run git itself: it writes and reads the file, and you decide when to
commit and push.

The `.portable` file is a compact binary container: the transcript is Brotli-compressed, which turns a long conversation
into a few megabytes. Version 1 `.json` files are still readable, and a normal export rewrites them in the new format.
By default, `Since last summary` keeps only the latest completed summary and the messages it keeps verbatim; older
history stays on this PC and is left out of the file. Turn it off to save the full transcript.

At startup, conversations present in the repository but not on this PC are imported, and local changes that did not
reach a file before the last shutdown are exported. When a portable conversation stops, after a finished turn, an
error, a quota failure, or a manual interrupt, its file is exported again. The file is not overwritten when it changed
in the meantime; then the row waits for an explicit update instead of overwriting another machine's work. When
`Auto update` is on, a repository file that is newer than the local portable copy replaces that copy automatically when
the conversation opens, and at startup when `Startup sync` is on. The local copy is backed up first, and the tab stays
pinned at the front. Only the `pull` direction is automatic; a real conflict still asks. A conflict offers `Keep local`,
`Take repository`, and `Keep both`. `Keep both` forks the local conversation and then takes the repository version, so
neither side is lost. Replacing a running conversation is refused; the current tab is closed and reopened around an
allowed replacement, and a recovery copy is written before a replacement starts.

`Set password` encrypts a portable file. The password is never written to the repository: it derives an AES-256-GCM key
through scrypt, and the file header is authenticated too. While you type, the prompt shows a `Brute-force difficulty`
bar with a conservative estimate, from `Very weak` to `Very strong`, and the estimated bits. The new password is asked
twice in the same dialog, and a short or mismatched password is reported inline without closing it. Once a password is
entered for a conversation, it stays in memory until this OpenCode window closes. With `Remember password` on
Windows, it is also stored in the Windows Credential Manager, never in the repository, so `Auto export` and
`Auto update` can run after a restart. `Lock` forgets it in memory and in the vault; turning `Keep unlocked` off
forgets the in-memory copy, and turning `Remember password` off removes the stored vault entries. On other systems,
passwords stay in memory only. There is no recovery key, so a lost password means a lost file; use a long passphrase
of at least 12 characters. A locked file shows only as `Locked portable` until it is unlocked.

The file stores the session transcript, including tool output and file contents. `Since last summary` can reduce it to
the latest summary and the messages it keeps. Exports replace the workspace and home directories with `<workspace>` and
`~` by default, so they carry no username or machine-specific location; prompt text stays as written. `Anonymize paths`
turns this off. Portable exports are never sanitized: hiding titles, text, paths, attachments, and IDs would make the
file impossible to reopen. Use the native export for a redacted copy. `Startup sync`, `Auto export`, and `Auto update`
control the automatic steps, and `Keep in tabs` controls the tab placement. `Title marker` prefixes portable
conversation titles with a diamond in tabs and session lists; it is display-only and never reaches the file. `Enabled`
removes the command, the startup sync, the automatic export, and the automatic update.

Only root conversations can be portable. The native export does not include subagent sessions, and a conversation with
subagent sessions is not replaced automatically. Making a conversation portable forks it, so the local copy keeps its
full history even when `Since last summary` trims the file.

## Development

```sh
npm install
npm run check
```

`npm run check` runs the type checker, the linter, and the tests. `npm run format` applies the formatter.

OpenCode loads the package from `src`, so there is no build step. To test changes, configure the checkout as a local
plugin (see Install) and let the config watcher reload it. If a change is not picked up, run `opencode service restart`.

```text
src/
  index.ts          server entry: RPC registration and the prompt hook
  rpc.ts            typed RPC contract
  quota/
    service.ts      credential lookup and quota fetch
    parse.ts        provider response parsing
    pace.ts         daily budget pacing
    history.ts      daily readings and their labels
    format.ts       percents, reset times, and bars
  spend/
    report.ts       window bounds, sums, and per-model split
  portable/
    format.ts       legacy JSON format, paths, and validation
    container.ts    Brotli container and AES-256-GCM encryption
    anonymize.ts    workspace and home path replacement
    strength.ts     conservative password entropy estimate
    sync.ts         sync decision between the file and the local session
    store.ts        scan, temporary-file writes, and recovery files
    vault.ts        Windows Credential Manager password storage
  progress/
    plan.ts         todowrite plan selection and display text
    estimate.ts     model percentage parsing and turn selection
    feedback.ts     cached progress instruction and its session gate
    animation.ts    update-rail spring, glow, and fill geometry
    stats.ts        local progress counters
  info/
    summary.ts      project and portable totals
  usage/
    messages.ts     message shape and turn selection
    tokens.ts       token sums and formatting
    cost.ts         list prices, estimates, and cost formatting
    catalog.ts      catalog entries and paid sibling lookup
    price-window.ts provider peak hours and holidays
  tui.tsx           terminal entry: commands and slots
  tweaks/
    types.ts        settings schema and validation
    registry.ts     list of tweaks
    settings.ts     stored, config, and default resolution
    menu.ts         /tweaks entry
    menu-dialog.tsx reactive settings dialog
    menu-model.ts   filtering and selection helpers
    quota.ts        quota tweak definition
    quota-panel.tsx sidebar quota panel
    quota-dialog.tsx /quota daily report dialog
    limits.ts       daily budget check definition
    spend.ts        spend tweak definition
    spend-dialog.tsx /spend report dialog
    progress.ts     progress tweak definition
    progress-sync.ts per-turn arm and local counters
    progress-bar.tsx custom progress renderable and strip
    info-panel.tsx  read-only Info section rows
    info-sections.ts Info categories shown in /tweaks
    portable.ts     portable tweak definition
    portable-sync.ts import, export, local copies, conflicts, and tab placement
    portable-dialog.tsx /portable list and conflict resolution
    portable-title.ts title marker helpers
    password-dialog.tsx masked password prompt
    tokens.ts       token tweak definition
    cost.ts         cost tweak definition
    model.ts        model tweak definition
    model-panel.tsx sidebar model price card
    usage-slots.tsx inline and status line figures
    usage-inject.ts splice into the host's lines
```

## Contributing

Tweaks should stay small, opt-in, and built on the public plugin API. If something can be done with normal OpenCode
configuration, it does not belong here. Open an issue before starting on anything substantial.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch model, commit format, code rules, and release process.

## License

[MIT](LICENSE)

# Design notes

`dsh-lean-context` is deliberately small. It is a Host-only DSH bundle with no npm
dependencies, no build step, and no session event types of its own.

## Goal

Replace the extra model call that DSH's native compaction engine makes to summarize folded
history, without asking the main model to do any additional work. In particular the plugin adds:

- no tools to the tool catalog;
- no sections to the system prompt;
- no injected user/developer messages or reminder tags;
- no changes to reasoning effort, model selection, or compaction thresholds.

The main model's visible input still comes only from DSH's own compaction checkpoint. The
difference is that the checkpoint text is produced deterministically on the Host.

## Extension surface

The plugin uses three existing DSH facilities, all registered inside `apply(ctx, config)`:

| Surface | Use |
| --- | --- |
| `ctx.on('llm/stream', ...)` | Intercept `purpose === 'compaction'` requests and return a synthetic stream |
| `ctx.commands.register(...)` | Human-facing `/lean-context` command; `recordInput: false` |
| `ctx.tokenMeter.contextPressure(session)` | Read-only pressure numbers for `status` |

`inject` declares `['llm', 'commands', 'tokenMeter']`. If DSH lacks `tokenMeter`, plugin
activation fails rather than silently presenting wrong status numbers. No other service is
touched, and no new session event types are appended.

## Compaction interception

DSH's `BasicCompactionEngine` builds a request whose last message is its fixed
summarization instruction (marker:
`You are now acting as a compaction engine for this AI coding assistant.`) and whose earlier
messages are the folded history. The listener:

1. Ignores every request whose `purpose` is not `compaction`.
2. Ignores compaction requests whose final message is not the built-in instruction. This keeps
   manual or third-party compaction paths intact.
3. Estimates the shadowed-history size and requires at least `minShadowTokens`; strips leading
   system messages from the digest (the native engine re-attaches its own system head).
4. Renders the digest with plain string operations in `src/summarize.js`.
5. Re-checks that the framed digest is smaller than the folded history and at least
   `minSummaryTokens` (unless `maxSummaryTokens` is smaller).
6. Streams exactly one text block using the normal `StreamChunk` protocol:
   `block-start` → `text-delta` → `block-end` → `finish{kind:'stop'}`.

Any exception, too-small history, or unrecognized request falls back with `next()`, so the native
summarizer runs as if the plugin were absent. The fallback is counted for `/lean-context status`.

Native compaction keeps ownership of checkpoint framing (`<compacted-summary>` tags and
preamble), surface replacement (`surfaceOp: replace`), locking, retries, persistence and
`/compact` command behavior. The listener never reads or writes the session log.

## Deterministic digest

The digest is extractive and bounded, in this section order:

- **Header**: task date, folded-message count and source count. A note records how many platform
  context messages were omitted because DSH re-injects them (`runtime-context`, `skill-catalog`).
- **User intent**: real user messages, weighted toward the first request (the first request gets
  50% of a 40%-of-target budget), so output formats and constraints in the task prompt survive.
  Other user/context entries are clipped in a separate 10% section (latest two).
- **Key facts**: non-reasoning `Key: value` lines found in tool results (optional line numbering
  and bullet prefixes allowed). Fields are grouped in first-seen order and capped at
  `maxFactKeys`. If every source shares one identical source order (the common "one file per
  source, same fields" shape), values are joined into shared lists and a `Sources:` legend is
  printed once; verbose fields whose values do not share one order keep a `[source]` tag per
  value. A field that repeats within a single result (for example per-shift `Date:` lines) is
  dropped as noisy. Code-like values are excluded. Facts get 68% of the target (34% when an
  earlier checkpoint must also fit), split with proportional per-line budgets so no field is
  starved and the last field is not clipped away.
- **Read files**: basenames from `<path>` tags in tool results (`N` total, then a list capped by
  `maxPaths`), so a resumed model knows which files it already inspected. The generic **Files**
  section is skipped while this progress list exists; otherwise paths from text and tool
  arguments are listed, capped by `maxPaths`.
- **Errors**: lines matching common failure words, capped by `maxErrors`.
- **Earlier checkpoints**: content of prior `compact-checkpoint` user messages, so earlier
  digests survive repeated compaction (latest two, clipped).
- **Recent activity**: recent assistant/tool entries (tool calls with clipped arguments and
  results), capped by `recentItems` and `itemChars`.

Assistant reasoning blocks are never included. Every entry is clipped and the total text is
clipped to `summaryRatio × folded tokens`, then hard-capped at `maxSummaryTokens` (default 2000).
Token counts use the local conservative estimate in `src/estimate.js` (ASCII ≈ 1 token per 3.2
characters, non-ASCII ≈ 1 token per code point). DSH's real token meter remains authoritative for
pressure and billing; the estimate only makes the digest comfortably smaller than what it
replaces.

## Commands and privacy

`/lean-context` output is returned to the session UI as command output. It is not injected into
the model context and does not append session events. The command reads the session's existing
log through `session.snapshotEvents()` and `session.surface.nodes`; both are wrapped in
try/catch so a read failure degrades to empty output instead of throwing.

- `status`: pressure, compaction record count, how many checkpoints remain on the surface,
  process-local summary/fallback counters, and the active digest parameters.
- `expand`: reconstructs original entries from `compaction/summary.shadowedSeqs`. It only uses
  successful compactions (`compaction/end` without an error). Tight budgets clip the first entry
  rather than dropping everything.
- `search`: case-insensitive substring search over user, assistant, tool and developer/context
  messages, newest first, including records no longer on the model-visible surface.

The command never makes a model request and never mutates session state. State counters
(`stats`) are process-local and reset on restart.

## Compatibility

- **billion-context**: its compaction gate disables DSH's native compaction rows at runtime and
  replaces the path with its own proxy/tool flow. Because `dsh-lean-context` is a replacement for
  the native summarization call only, the two must not be active together. Disable or remove
  billion-context first.
- **DSH instruction changes**: if the native compaction instruction or message shape changes, the
  marker check fails and the request falls through to native summarization. This is a safe
  degradation, not a broken checkpoint.
- **Custom compaction engines**: requests that do not carry the built-in instruction are never
  intercepted.

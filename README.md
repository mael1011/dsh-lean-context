# dsh-lean-context

Lean context for [DeepSeek Harness](https://github.com/ranxianglei/deepseek-harness) (DSH):
deterministic, **zero-extra-thinking** compaction of older conversation history, plus
session-log search and recall.

[中文说明](README.zh.md)

## Why

DSH's native compaction engine usually asks a model to write the summary of the history it is
folding away. That is an extra model call, and solutions that hand the summary work to the main
agent with extra tools and prompt rules can also make the model think more on every later turn.

`dsh-lean-context` takes a different route: it keeps DSH's native compaction in charge of *when*
and *how* history is folded, but answers the compaction summarization request locally with a
bounded, deterministic extractive digest. The main model receives no extra tools, system prompt
sections or reminder tags.

## What it does

- **Replaces only the compaction summarization call** (`purpose === 'compaction'`). The digest is
  built from the messages being folded: the complete task intent, `Key: value` facts (grouped in
  compact source order for cross-file memory), read-file progress, file paths, errors, recent
  activity, earlier checkpoints, and the first/latest requests. Platform context that DSH
  re-injects on its own (`runtime-context`, `skill-catalog`) is not duplicated into the digest.
- **No model call, no reasoning, no tokens** for the summary itself. Digest size is bounded by
  `summaryRatio` and `maxSummaryTokens` and is smaller than the folded history.
- **Original records stay in the session log.** Three human-facing commands inspect, search and
  recover them without putting anything into the model's context:
  - `/lean-context status` — context pressure, compaction records and plugin counters.
  - `/lean-context expand` — show the original entries of the latest compaction;
    `expand <n>`, `expand all`, or `expand #<seq>` for one original message.
  - `/lean-context search <text>` — case-insensitive search over the full session log,
    including entries hidden by compaction.
- **Falls back safely.** If the history is too small, the digest is unusable, or the compaction
  instruction shape is not recognized, the native model summarizer handles that compaction as
  usual.
- **Does not touch your model settings.** It adds no tools, no system prompt, and does not lower
  the reasoning effort you configured.

## Requirements and compatibility

- DeepSeek Harness with **native compaction enabled**
  (`compaction-basic` / `/compact`). If compaction is disabled, this plugin has nothing to
  replace.
- **Do not operate it together with billion-context.** Billion-context disables DSH's native
  compaction (it installs its own path) and injects its own instructions and tools. Disable or
  uninstall billion-context first, then enable `dsh-lean-context`.
- Developed and tested against DSH `0.2.2-rc.5` internals (`llm/stream`, `compaction-basic`).
  If a future DSH changes the compaction instruction wording, the plugin fails safe and falls
  back to native summarization instead of producing a bad checkpoint.
- Node.js 22+ for running the test suite; the installed plugin itself has no npm dependencies and
  no build step.

## Install

1. Disable or uninstall `billion-context` in DSH's Plugin Manager. Make sure DSH's native
   compaction is active.
2. Install this repository folder (or the GitHub repository) through DSH's Plugin Manager.
   The repository root is the plugin package; no build is required.
3. Restart DSH if the Plugin Manager asks for it, then run `/lean-context status` in a session.
   A working install shows context pressure and `压缩记录: 0` (or more) instead of an error.
4. Optionally turn on DSH's auto-compaction if you want summaries without invoking `/compact`
   manually.

## Commands

```
/lean-context status
/lean-context expand [n | all | #<seq>]
/lean-context search <text>
```

`status` also accepts no arguments. `expand` without a number shows the latest active
compaction. `expand <n>` uses 1 = newest, while `expand #<seq>` addresses one original session-log
entry by sequence number (the numbers shown in `search` results). Command output is shown to you
in the session UI and never enters the model context.

## Configuration

Defaults live in `src/config.js`. Advanced users can override them under the bundle row's
`config` object:

```yaml
- insert:
    - id: lean-context
      name: dsh-lean-context
      config:
        summaryRatio: 0.12
        maxSummaryTokens: 2000
```

| Key | Default | Range | Meaning |
| --- | --- | --- | --- |
| `summaryRatio` | `0.12` | 0.03–0.4 | Share of folded-history tokens the digest may use |
| `maxSummaryTokens` | `2000` | 120–8000 | Hard cap for one digest (estimated tokens) |
| `minSummaryTokens` | `80` | 40–2000 | Below this a digest falls back to native summarization |
| `minShadowTokens` | `600` | 200–100000 | Below this folded history, leave compaction to the model |
| `itemChars` | `500` | 80–4000 | Per-entry character cap |
| `recentItems` | `10` | 1–40 | Recent assistant/tool entries in the digest |
| `recentUserMessages` | `3` | 1–10 | User/context entries in the intent section |
| `maxPaths` | `40` | 0–100 | File paths listed (including the read-file progress list) |
| `maxFactKeys` | `24` | 0–64 | Maximum `Key: value` fact fields retained |
| `maxErrors` | `3` | 0–10 | Error lines listed |
| `expandMaxChars` | `60000` | 1000–500000 | Output budget for `/lean-context expand` |
| `searchMaxHits` | `8` | 1–50 | Maximum search hits |
| `searchSnippetChars` | `240` | 80–1000 | Characters per search snippet |
| `includeReasoning` | `false` | boolean | Include assistant reasoning when expanding originals |

Invalid values fail plugin activation with a descriptive error. Unknown keys are ignored.
`minSummaryTokens` must not exceed `maxSummaryTokens`.

## How it works

`index.js` registers one `llm/stream` listener and one command. The listener only acts when the
request purpose is `compaction` and the final message matches DSH's built-in compaction
instruction. It renders the folded messages as a deterministic Markdown digest (task intent, key
facts, read-file progress, errors, recent activity, earlier checkpoints, file paths) and streams it back using DSH's
normal `StreamChunk` protocol. Native compaction still owns the checkpoint framing, surface
replacement, locking, retries and persistence. The original events are never deleted from the
session log, which is what `expand` and `search` read.

Design details and invariants are documented in `docs/DESIGN.md`.

## Limitations

- Extractive digests are less semantic than a model-written summary. Important decisions are
  preserved through explicit requests, `Key: value` facts, read progress, paths, errors,
  checkpoints and recent entries, but implications and free-form nuance may be omitted.
  Originals remain searchable and expandable.
- Key facts are stored as one value list per field in source order (listed on the `Sources:` line);
  very wide fields or long values may still be clipped by the digest budget.
- It does not change when compaction triggers, how tool results are pruned, or the compaction
  model/threshold. It only replaces the summarization call.
- It does not intercept other auxiliary calls (for example session-title generation).
- Status counters are process-local and reset when DSH restarts.
- Billion-context and other plugins that disable native compaction cannot be combined with it.

## Development

```sh
npm test        # node --test test/*.test.js
npm run check   # package/manifest/asset consistency checks
```

Requires Node.js 22+. The test suite covers configuration validation, token/character budgets,
digest determinism and fallbacks, archive/search rendering, command parsing, and the plugin's
`llm/stream` + command registration contract.

## License

MIT © mael1011

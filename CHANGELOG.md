# Changelog

## 0.2.0 - 2026-12-15

- Digest keeps the task instruction intact: real user messages get their own
  weighted `User intent` section, while platform re-injected context
  (`runtime-context`, `skill-catalog`) is dropped and other context is clipped
  separately.
- Carries non-reasoning progress across compactions: `Key facts` (grouped
  `Key: value` lines, compact shared-source lists, noisy repeated keys skipped)
  and a `Read files` progress list, so a resumed model knows what it already
  read and what it found.
- Larger defaults for long tasks: `maxSummaryTokens` 2000, `maxPaths` 40
  (range up to 100), new `maxFactKeys` 24.
- Test suite: 39 tests.

## 0.1.0 — 2026-12-15

- Initial release.
- Deterministic extractive digests replace DSH's auxiliary compaction model call
  (`llm/stream`, `purpose === 'compaction'`), with bounded size and safe fallback to the
  native summarizer.
- Human-facing `/lean-context` commands: `status`, `expand` (latest, index, `all`, `#seq`),
  and `search` over the full session log, including compacted originals.
- No tools, no system prompt sections, no injected reminders, no npm dependencies.
- Test suite (37 tests) and package consistency check.

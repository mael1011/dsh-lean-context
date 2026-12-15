# Changelog

## 0.1.0 — 2026-12-15

- Initial release.
- Deterministic extractive digests replace DSH's auxiliary compaction model call
  (`llm/stream`, `purpose === 'compaction'`), with bounded size and safe fallback to the
  native summarizer.
- Human-facing `/lean-context` commands: `status`, `expand` (latest, index, `all`, `#seq`),
  and `search` over the full session log, including compacted originals.
- No tools, no system prompt sections, no injected reminders, no npm dependencies.
- Test suite (37 tests) and package consistency check.

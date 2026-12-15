/**
 * dsh-lean-context — a zero-extra-thinking replacement for LLM summarization
 * inside DeepSeek Harness compaction.
 *
 * How it works
 * ------------
 * DSH's native compaction engine asks the configured model to summarize older
 * history and then replaces that history with the returned checkpoint. This
 * plugin intercepts exactly that auxiliary LLM call (`ctx.on('llm/stream')`
 * with `purpose === 'compaction'`) and answers it locally with a deterministic
 * extractive digest. The summary is built from the shadowed messages themselves
 * (paths, errors, recent activity, checkpoints), so:
 *
 *   - the main model never sees extra instructions, tools or reminders;
 *   - the compaction call costs zero tokens, zero latency and zero reasoning;
 *   - the original events stay in the session log and can be searched/recalled
 *     from `/lean-context` (human-facing command output only).
 *
 * Native compaction remains the trigger and keeps owning the checkpoint
 * framing, surface replacement, locking and persistence. When the digest is not
 * usable (tiny history, empty result, oversized digest), the plugin falls back
 * to the native summarizer instead of producing a bad checkpoint.
 *
 * Extension surface used: `llm/stream` listener + `commands.register` + read-only
 * `tokenMeter.contextPressure`. No tools, no system-prompt sections, no session
 * event types are added. See README.md for design notes and limits.
 */

import { resolveConfig } from './src/config.js'
import { buildExtractiveSummary, isCompactionRequest } from './src/summarize.js'
import { COMMAND_NAME, runCommand } from './src/commands.js'

export const name = 'lean-context'

/** Services this plugin reads. tokenMeter is optional at runtime but shipped in DSH base. */
export const inject = ['llm', 'commands', 'tokenMeter']

const VERSION = '0.1.0'

/**
 * Create a fake stream that satisfies DSH's StreamChunk protocol.
 * @param {string} text
 * @param {AbortSignal | undefined} signal
 */
async function* emitSummary(text, signal) {
  if (signal?.aborted) {
    const error = new Error('lean-context summarization aborted')
    error.name = 'AbortError'
    throw error
  }
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  if (signal?.aborted) {
    const error = new Error('lean-context summarization aborted')
    error.name = 'AbortError'
    throw error
  }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

/**
 * @param {any} ctx Cordis context provided by DeepSeek Harness
 * @param {unknown} rawConfig bundle row config
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  /** Process-local observability for `/lean-context status`. */
  const stats = { summaries: 0, fallbacks: 0, last: undefined }

  ctx.on('llm/stream', (options, next) => {
    if (options?.purpose !== 'compaction') return next()
    let summary = null
    try {
      if (isCompactionRequest(options.messages)) {
        summary = buildExtractiveSummary(options.messages, config)
      }
    } catch (error) {
      stats.fallbacks += 1
      console.warn('[lean-context] extractive digest failed; using the native summarizer:', error)
      return next()
    }
    if (summary === null) {
      stats.fallbacks += 1
      return next()
    }
    stats.summaries += 1
    stats.last = { ...summary.stats, at: Date.now() }
    return emitSummary(summary.text, options.signal)
  })

  ctx.effect(function* () {
    yield ctx.commands.register({
      name: COMMAND_NAME,
      description: 'Inspect, search and expand lean-context compactions (no model context)',
      recordInput: false,
      handler: async (invocation) => {
        try {
          const session = invocation?.agent?.session
          let pressure = null
          if (session !== undefined) {
            try {
              pressure = ctx.tokenMeter.contextPressure(session)
            } catch {
              pressure = null
            }
          }
          return runCommand({
            raw: invocation?.rawInput,
            session,
            pressure,
            config,
            stats,
            version: VERSION,
          })
        } catch (error) {
          return {
            kind: 'error',
            text: `lean-context failed: ${error instanceof Error ? error.message : String(error)}`,
          }
        }
      },
    })
  }, 'lean-context lifecycle')
}

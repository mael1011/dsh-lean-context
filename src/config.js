/**
 * Plugin configuration defaults and validation.
 *
 * The plugin is dependency-free: values are validated here instead of through a
 * Cordis schema import, so the package can be installed straight from a folder
 * or from GitHub without a build step. Advanced users may still pass any of
 * these keys in the bundle row's `config` object.
 */

export const DEFAULT_CONFIG = Object.freeze({
  /** Share of the shadowed history (estimated tokens) the digest may use. */
  summaryRatio: 0.12,
  /** Hard upper bound for one digest, in estimated tokens. */
  maxSummaryTokens: 2000,
  /** Digests smaller than this are not useful; fall back to the native summarizer. */
  minSummaryTokens: 80,
  /** Below this much history, leave compaction to the native summarizer. */
  minShadowTokens: 600,
  /** Per-entry character limit for the recent-activity section. */
  itemChars: 500,
  /** How many recent assistant/tool entries the activity section shows. */
  recentItems: 10,
  /** How many user/context entries the intent section shows. */
  recentUserMessages: 3,
  /** Maximum file paths listed. */
  maxPaths: 40,
  /** Maximum "Key: value" fact fields carried across a compaction. */
  maxFactKeys: 24,
  /** Maximum error lines listed. */
  maxErrors: 3,
  /** Output budget for `/lean-context expand` (characters). */
  expandMaxChars: 60000,
  /** Maximum hits returned by `/lean-context search`. */
  searchMaxHits: 8,
  /** Characters per search snippet. */
  searchSnippetChars: 240,
  /** Include assistant reasoning text when expanding originals. */
  includeReasoning: false,
})

const RULES = Object.freeze({
  summaryRatio: { min: 0.03, max: 0.4, integer: false },
  maxSummaryTokens: { min: 120, max: 8000, integer: true },
  minSummaryTokens: { min: 40, max: 2000, integer: true },
  minShadowTokens: { min: 200, max: 100000, integer: true },
  itemChars: { min: 80, max: 4000, integer: true },
  recentItems: { min: 1, max: 40, integer: true },
  recentUserMessages: { min: 1, max: 10, integer: true },
  maxPaths: { min: 0, max: 100, integer: true },
  maxFactKeys: { min: 0, max: 64, integer: true },
  maxErrors: { min: 0, max: 10, integer: true },
  expandMaxChars: { min: 1000, max: 500000, integer: true },
  searchMaxHits: { min: 1, max: 50, integer: true },
  searchSnippetChars: { min: 80, max: 1000, integer: true },
  includeReasoning: { boolean: true },
})

/**
 * Resolve a raw config object into a validated, frozen config.
 *
 * Unknown keys are ignored so future bundle metadata never breaks activation.
 * Invalid values throw a descriptive error rather than silently changing
 * behavior.
 *
 * @param {unknown} raw
 * @returns {Readonly<typeof DEFAULT_CONFIG>}
 */
export function resolveConfig(raw) {
  const resolved = { ...DEFAULT_CONFIG }
  if (raw === undefined || raw === null) return Object.freeze(resolved)
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('lean-context config must be an object')
  }
  for (const [key, value] of Object.entries(raw)) {
    const rule = RULES[key]
    if (rule === undefined) continue
    if (rule.boolean) {
      if (typeof value !== 'boolean') {
        throw new TypeError(`lean-context config.${key} must be a boolean`)
      }
      resolved[key] = value
      continue
    }
    const number = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(number)) {
      throw new TypeError(`lean-context config.${key} must be a finite number`)
    }
    if (rule.integer && !Number.isInteger(number)) {
      throw new TypeError(`lean-context config.${key} must be an integer`)
    }
    if (number < rule.min || number > rule.max) {
      throw new RangeError(`lean-context config.${key} must be between ${rule.min} and ${rule.max}`)
    }
    resolved[key] = number
  }
  if (resolved.minSummaryTokens > resolved.maxSummaryTokens) {
    throw new RangeError('lean-context config.minSummaryTokens must not exceed config.maxSummaryTokens')
  }
  return Object.freeze(resolved)
}

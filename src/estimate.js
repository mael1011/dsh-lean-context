/**
 * Dependency-free token estimation and clipping helpers.
 *
 * DSH's own TokenMeter is authoritative for billing and pressure, but a plugin
 * that runs inside `llm/stream` cannot rely on doing I/O mid-stream. This
 * estimate is deliberately conservative (CJK and other non-ASCII count as one
 * token per code point, ASCII as one token per ~3.2 characters) and is only
 * used to stay comfortably below the real summarizer's size check.
 */

const ASCII_CHARS_PER_TOKEN = 3.2

function charCost(char) {
  return char.codePointAt(0) <= 0x7f ? 1 / ASCII_CHARS_PER_TOKEN : 1
}

/**
 * Estimate the token count of a string.
 * @param {unknown} value
 * @returns {number}
 */
export function estimateTokens(value) {
  if (value === undefined || value === null) return 0
  const text = String(value)
  if (text.length === 0) return 0
  let cost = 0
  for (const char of text) cost += charCost(char)
  return Math.max(1, Math.ceil(cost))
}

function takeFromStart(text, budget) {
  let cost = 0
  let out = ''
  for (const char of text) {
    const next = charCost(char)
    if (cost + next > budget) break
    cost += next
    out += char
  }
  return out
}

function takeFromEnd(text, budget) {
  const chars = Array.from(text)
  let cost = 0
  let out = ''
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const next = charCost(chars[index])
    if (cost + next > budget) break
    cost += next
    out = chars[index] + out
  }
  return out
}

/**
 * Clip text to a token budget, keeping a head and a tail so error messages and
 * file paths at the end of long output survive.
 * @param {unknown} value
 * @param {number} maxTokens
 * @returns {string}
 */
export function clipToTokens(value, maxTokens) {
  const text = String(value ?? '')
  if (maxTokens <= 0 || text.length === 0) return ''
  if (estimateTokens(text) <= maxTokens) return text
  if (maxTokens <= 4) return takeFromStart(text, maxTokens)
  const ellipsisCost = estimateTokens('…')
  const headBudget = Math.max(1, Math.floor(maxTokens * 0.55))
  const tailBudget = Math.max(1, maxTokens - headBudget - ellipsisCost)
  let head = takeFromStart(text, headBudget)
  const tail = takeFromEnd(text, tailBudget)
  let out = `${head}…${tail}`
  while (estimateTokens(out) > maxTokens && head.length > 1) {
    head = Array.from(head).slice(0, -1).join('')
    out = `${head}…${tail}`
  }
  return out
}

/**
 * Clip text to a character budget, keeping a head and a tail.
 * @param {unknown} value
 * @param {number} maxChars
 * @returns {string}
 */
export function clipByChars(value, maxChars) {
  const chars = Array.from(String(value ?? ''))
  if (maxChars <= 0 || chars.length === 0) return ''
  if (chars.length <= maxChars) return chars.join('')
  if (maxChars <= 2) return chars.slice(0, Math.max(0, maxChars)).join('')
  const headLength = Math.max(1, Math.min(maxChars - 2, Math.ceil((maxChars - 1) * 0.6)))
  const tailLength = Math.max(0, maxChars - headLength - 1)
  const tail = tailLength > 0 ? chars.slice(-tailLength).join('') : ''
  return `${chars.slice(0, headLength).join('')}…${tail}`
}

/**
 * Collapse whitespace so one digest entry stays on one line.
 * @param {unknown} value
 * @returns {string}
 */
export function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

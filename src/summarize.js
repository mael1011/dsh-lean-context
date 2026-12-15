/**
 * Deterministic extractive digest for DSH's native compaction request.
 *
 * DSH's BasicCompactionEngine builds a compaction request whose final message
 * is a fixed summarization instruction. All earlier messages are the shadowed
 * history. This module recognizes exactly that request shape and renders a
 * bounded digest with plain string processing: no LLM call, no reasoning pass,
 * no tool call and no injected system prompt.
 */

import { clipByChars, clipToTokens, estimateTokens, oneLine } from './estimate.js'

/** Tags DSH uses around the summary inside the landed checkpoint node. */
export const SUMMARY_OPEN = '<compacted-summary>'
export const SUMMARY_CLOSE = '</compacted-summary>'

/** Stable opening sentence of DSH's built-in compaction instruction. */
const INSTRUCTION_MARKER = 'You are now acting as a compaction engine for this AI coding assistant.'
const INSTRUCTION_STRUCTURE = 'Output EXACTLY the Markdown structure below'
const CHECKPOINT_PREAMBLE = 'This is an automatically generated checkpoint condensing'

/** Common source extensions, used to keep file-path extraction from matching prose. */
const EXTENSIONS = new Set(
  (
    'js mjs cjs jsx ts mts cts tsx json jsonc md markdown txt yml yaml toml ini cfg conf env '
    + 'py rb go rs java kt kts c h cc cpp cxx hpp hh cs fs vb php html htm css scss sass less '
    + 'vue svelte astro sql csv tsv xml svg png jpg jpeg gif webp ico bmp pdf doc docx xls xlsx '
    + 'ppt pptx sh bash zsh ps1 bat cmd psm1 dll exe arx dwg dxf dwf igs stl obj stp step rvt '
    + 'skp dbf shx prj lsp fas util ctb stb pc3 tar gz zip 7z rar lock log ipynb wasm lua dart '
    + 'swift scala ex exs erl hs ml clj lisp tex bib'
  ).split(' '),
)

const PATH_RE = /^(?:[A-Za-z]:[\\/]|[\\/]|\.{1,2}[\\/])?(?:[\w.@+\-\u4e00-\u9fff]+[\\/])*[\w.@+\-\u4e00-\u9fff]+\.[A-Za-z][A-Za-z0-9]{0,7}$/u
const ERROR_RE = /\b(?:error|errors|exception|traceback|failed|failure|fatal|denied|enoent|eperm|eacces|econnrefused|etimedout|enotfound|exit code [1-9]\d*|not found|timed out|timeout|cannot|unable to)\b/i

function blocksOf(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (!Array.isArray(content)) return []
  return content.filter((block) => block !== null && typeof block === 'object')
}

/**
 * Extract only visible text blocks from a content array.
 * @param {unknown} content
 * @returns {string}
 */
export function textOnly(content) {
  let out = ''
  for (const block of blocksOf(content)) {
    if (block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

function rawArguments(value) {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * Render a content array for a digest ('summary') or for recall ('archive').
 * Reasoning blocks are never part of a digest.
 * @param {unknown} content
 * @param {{ includeReasoning?: boolean }} config
 * @param {'summary' | 'archive'} mode
 * @returns {string}
 */
export function renderContent(content, config = {}, mode = 'summary') {
  const parts = []
  for (const block of blocksOf(content)) {
    switch (block.type) {
      case 'text':
        if (typeof block.text === 'string' && block.text.length > 0) parts.push(block.text)
        break
      case 'reasoning':
        if (mode === 'archive') {
          parts.push(config.includeReasoning === true
            ? (block.text ?? '')
            : `[reasoning omitted: ${String(block.text ?? '').length} chars]`)
        }
        break
      case 'tool-call':
        parts.push(mode === 'archive'
          ? `[tool call ${block.name ?? 'unknown'}]\n${clipByChars(rawArguments(block.arguments), 4000)}`
          : `[tool call ${block.name ?? 'unknown'}] ${oneLine(rawArguments(block.arguments))}`)
        break
      case 'image':
        parts.push(block.offloaded === true ? '[image (offloaded)]' : '[image]')
        break
      case 'file':
        parts.push('[file]')
        break
      default:
        break
    }
  }
  return parts.join(mode === 'archive' ? '\n' : ' ').trim()
}

/**
 * Conservative estimate of a message's token count, including reasoning and
 * tool arguments that the digest itself omits. Used only for budgeting.
 * @param {unknown} message
 * @returns {number}
 */
export function estimateMessageTokens(message) {
  if (message === null || typeof message !== 'object') return 0
  let total = 4
  for (const block of blocksOf(message.content)) {
    if (block.type === 'text' || block.type === 'reasoning') {
      total += estimateTokens(block.text)
    } else if (block.type === 'tool-call') {
      total += estimateTokens(block.name) + estimateTokens(block.arguments) + 6
    } else if (block.type === 'image' || block.type === 'file') {
      total += 4
    } else {
      total += 2
    }
  }
  return total
}

/**
 * Recognize the built-in compaction request: its final message is the fixed
 * instruction, carries no source, and starts with the stable marker sentence.
 * @param {unknown} messages
 * @returns {boolean}
 */
export function isCompactionRequest(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return false
  const last = messages[messages.length - 1]
  if (last === null || typeof last !== 'object') return false
  if (last.role !== 'user' || last.source !== undefined) return false
  const instruction = textOnly(last.content).trim()
  return instruction.startsWith(INSTRUCTION_MARKER) && instruction.includes(INSTRUCTION_STRUCTURE)
}

function extractCheckpointText(text) {
  const start = text.indexOf(SUMMARY_OPEN)
  if (start < 0) return null
  const end = text.indexOf(SUMMARY_CLOSE, start + SUMMARY_OPEN.length)
  if (end < 0) return null
  return text.slice(start + SUMMARY_OPEN.length, end).trim()
}

function itemFromMessage(message, callNames, config) {
  if (message === null || typeof message !== 'object') return null
  const role = message.role
  if (role === 'user') {
    const sourceKind = message.source?.kind
    const plain = textOnly(message.content)
    const looksLikeCheckpoint = sourceKind === 'compact-checkpoint'
      || (plain.trimStart().startsWith(CHECKPOINT_PREAMBLE) && plain.includes(SUMMARY_OPEN))
    if (looksLikeCheckpoint) {
      const inner = extractCheckpointText(plain)
      const text = (inner ?? plain).trim()
      return text.length > 0 ? { role: 'checkpoint', label: 'CHECKPOINT', text, sourceKind } : null
    }
    const text = renderContent(message.content, config, 'summary')
    if (text.length === 0) return null
    const isUser = sourceKind === undefined || sourceKind === 'user'
    return {
      role: isUser ? 'user' : 'context',
      label: isUser ? 'USER' : 'CONTEXT',
      text,
      sourceKind,
    }
  }
  if (role === 'assistant') {
    const text = renderContent(message.content, config, 'summary')
    return text.length > 0 ? { role: 'assistant', label: 'ASSISTANT', text } : null
  }
  if (role === 'tool') {
    const text = renderContent(message.content, config, 'summary')
    if (text.length === 0 && message.isError !== true) return null
    const name = callNames.get(message.toolCallId) ?? message.name ?? null
    const label = `TOOL${name === null ? '' : ` ${name}`}${message.isError === true ? ' ERROR' : ''}`
    return {
      role: 'tool',
      label,
      text: text.length > 0 ? text : '(no output)',
      toolName: name,
      isError: message.isError === true,
    }
  }
  if (role === 'developer') {
    const text = renderContent(message.content, config, 'summary')
    return text.length > 0 ? { role: 'context', label: 'DEVELOPER', text } : null
  }
  return null
}

function makeWriter(budget) {
  let used = 0
  const parts = []
  return {
    push(text) {
      const cost = estimateTokens(text) + 1
      if (used + cost > budget) return false
      used += cost
      parts.push(text)
      return true
    },
    remaining() {
      return budget - used
    },
    used() {
      return used
    },
    text() {
      return parts.join('\n')
    },
  }
}

function makeSection(title, capTokens) {
  const titleCost = estimateTokens(title) + 1
  const lines = []
  let used = titleCost
  return {
    add(prefix, text, maxTokens) {
      const remaining = capTokens - used
      if (remaining < 8) return false
      const prefixCost = estimateTokens(prefix)
      const allowed = Math.min(maxTokens ?? remaining, remaining) - 1
      const roomForText = allowed - prefixCost
      if (roomForText < 4) return false
      const line = prefix + clipToTokens(oneLine(text), roomForText)
      const cost = estimateTokens(line) + 1
      if (used + cost > capTokens) return false
      used += cost
      lines.push(line)
      return true
    },
    flush(writer) {
      if (lines.length === 0) return false
      if (writer.remaining() < used) return false
      writer.push(title)
      for (const line of lines) writer.push(line)
      return true
    },
  }
}

function selectUserItems(userItems, maxRecent) {
  if (userItems.length <= maxRecent + 1) return userItems
  return [userItems[0], ...userItems.slice(-maxRecent)]
}

function weightsFor(count) {
  if (count <= 0) return []
  if (count === 1) return [1]
  if (count === 2) return [0.4, 0.6]
  const weights = new Array(count).fill(0.38 / (count - 2))
  weights[0] = 0.22
  weights[count - 1] = 0.4
  const sum = weights.reduce((total, weight) => total + weight, 0)
  return weights.map((weight) => weight / sum)
}

function extractPaths(items, limit) {
  if (limit <= 0) return []
  const found = []
  const seen = new Set()
  for (let index = items.length - 1; index >= 0 && found.length < limit; index -= 1) {
    const item = items[index]
    if (item.role === 'checkpoint') continue
    const tokens = item.text.split(/[\s"'`()[\]{}<>|,;]+/)
    for (const raw of tokens) {
      const token = raw.replace(/[。，：；、]+$/u, '').replace(/[.:]+$/, '')
      if (token.length === 0 || token.includes('://') || !PATH_RE.test(token)) continue
      const extension = token.slice(token.lastIndexOf('.') + 1).toLowerCase()
      if (!EXTENSIONS.has(extension)) continue
      const key = token.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      found.push(token)
      if (found.length >= limit) break
    }
  }
  return found
}

function collectErrors(items, limit) {
  if (limit <= 0) return []
  const errors = []
  const seen = new Set()
  for (let index = items.length - 1; index >= 0 && errors.length < limit; index -= 1) {
    const item = items[index]
    if (item.role !== 'tool') continue
    const lines = item.text.split(/\r?\n/).map(oneLine).filter((line) => line.length > 0)
    let line = item.isError === true ? lines[0] : lines.find((candidate) => ERROR_RE.test(candidate))
    if (line === undefined && ERROR_RE.test(item.text)) line = oneLine(item.text)
    if (line === undefined || line === '') continue
    line = clipByChars(line, 220)
    const key = line.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    errors.push({ label: item.label, line })
  }
  return errors
}

/**
 * Build the deterministic digest for one recognized compaction request.
 * Returns null when the request is too small or its shape does not match, so
 * the caller can fall through to the normal native summarizer.
 *
 * @param {readonly unknown[]} messages the compaction request messages
 * @param {Readonly<typeof import('./config.js').DEFAULT_CONFIG>} config
 * @returns {{ text: string, stats: { targetTokens: number, shadowTokens: number, entries: number, messages: number } } | null}
 */
export function buildExtractiveSummary(messages, config) {
  if (!isCompactionRequest(messages)) return null
  const bodyAll = messages.slice(0, -1)
  let start = 0
  while (start < bodyAll.length && bodyAll[start]?.role === 'system') start += 1
  const body = bodyAll.slice(start)
  if (body.length === 0) return null

  const callNames = new Map()
  let shadowTokens = 0
  for (const message of body) {
    if (message === null || typeof message !== 'object' || message.role === 'system') continue
    if (message.role === 'assistant') {
      for (const block of blocksOf(message.content)) {
        if (block.type === 'tool-call' && typeof block.id === 'string') callNames.set(block.id, block.name)
      }
    }
    shadowTokens += estimateMessageTokens(message)
  }
  if (shadowTokens < config.minShadowTokens) return null

  const items = []
  for (const message of body) {
    if (message === null || typeof message !== 'object' || message.role === 'system') continue
    const item = itemFromMessage(message, callNames, config)
    if (item !== null) items.push(item)
  }
  if (items.length === 0) return null

  let target = Math.floor(shadowTokens * config.summaryRatio)
  target = Math.max(config.minSummaryTokens, Math.min(config.maxSummaryTokens, target))
  target = Math.min(target, Math.floor(shadowTokens * 0.35))
  if (target < 40) return null

  const counts = { user: 0, context: 0, assistant: 0, tool: 0, checkpoint: 0 }
  for (const item of items) counts[item.role] += 1
  const countParts = []
  if (counts.user > 0) countParts.push(`${counts.user} user`)
  if (counts.context > 0) countParts.push(`${counts.context} context`)
  if (counts.assistant > 0) countParts.push(`${counts.assistant} assistant`)
  if (counts.tool > 0) countParts.push(`${counts.tool} tool`)
  if (counts.checkpoint > 0) countParts.push(`${counts.checkpoint} checkpoint`)
  const header = `[lean-context extractive checkpoint] Deterministic digest of ${items.length} entries `
    + `(${countParts.join(', ')}) from ${body.length} messages; no model call. `
    + 'Originals remain in the session log (/lean-context expand).'

  const writer = makeWriter(target)
  if (!writer.push(header)) return null

  // 1. User intent and injected context: first entry plus the most recent few.
  const userItems = items.filter((item) => item.role === 'user' || item.role === 'context')
  if (userItems.length > 0) {
    const chosen = selectUserItems(userItems, config.recentUserMessages)
    const note = chosen.length === userItems.length
      ? `${userItems.length}`
      : `${userItems.length}; first + latest ${chosen.length - 1}`
    const cap = Math.floor(target * 0.25)
    const section = makeSection(`User/context (${note}):`, cap)
    const weights = weightsFor(chosen.length)
    for (let index = 0; index < chosen.length; index += 1) {
      const item = chosen[index]
      const max = Math.max(16, Math.floor(cap * weights[index]) - 2)
      section.add(`- ${item.label}: `, item.text, max)
    }
    section.flush(writer)
  }

  // 2. An earlier checkpoint, if the shadowed range already contained one.
  const prior = items.filter((item) => item.role === 'checkpoint')
  if (prior.length > 0) {
    const cap = Math.floor(target * 0.22)
    const section = makeSection('Earlier checkpoint:', cap)
    for (const item of prior.slice().reverse()) {
      if (!section.add('- ', item.text, Math.max(20, cap - 16))) break
    }
    section.flush(writer)
  }

  // 3. File paths mentioned, newest occurrences first.
  const paths = extractPaths(items, config.maxPaths)
  if (paths.length > 0) {
    const cap = Math.floor(target * 0.06)
    const section = makeSection(`Files (${paths.length}):`, cap)
    for (const path of paths) section.add('- ', path, 24)
    section.flush(writer)
  }

  // 4. Recent tool errors.
  const errors = collectErrors(items, config.maxErrors)
  if (errors.length > 0) {
    const cap = Math.floor(target * 0.1)
    const section = makeSection(`Errors (${errors.length}, newest first):`, cap)
    for (const error of errors) section.add(`- ${error.label}: `, error.line, 48)
    section.flush(writer)
  }

  // 5. Recent activity fills whatever budget is left.
  const activity = []
  for (let index = items.length - 1; index >= 0 && activity.length < config.recentItems; index -= 1) {
    const item = items[index]
    if (item.role === 'assistant' || item.role === 'tool') activity.push(item)
  }
  if (activity.length > 0) {
    const cap = writer.remaining()
    const section = makeSection(`Recent activity (${activity.length}, newest first):`, cap)
    for (const item of activity) {
      const text = clipByChars(item.text, config.itemChars)
      const prefix = `- ${item.label}: `
      const max = estimateTokens(text) + estimateTokens(prefix) + 2
      section.add(prefix, text, max)
    }
    section.flush(writer)
  }

  const text = writer.text().trim()
  if (text.length === 0 || estimateTokens(text) > target + 2) return null
  return {
    text,
    stats: {
      targetTokens: target,
      shadowTokens,
      entries: items.length,
      messages: body.length,
    },
  }
}

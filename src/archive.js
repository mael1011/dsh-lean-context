/**
 * Read-only access to the session log: compaction records, search and recall.
 *
 * DSH keeps every original event in the session log after compaction; only the
 * surface (what the model sees) is replaced by a checkpoint. These helpers read
 * the log directly and never append events of their own.
 */

import { clipByChars, estimateTokens, oneLine } from './estimate.js'
import { renderContent, SUMMARY_CLOSE, SUMMARY_OPEN, textOnly } from './summarize.js'

function unwrapSummaryText(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.startsWith(SUMMARY_OPEN) && trimmed.endsWith(SUMMARY_CLOSE)) {
    return trimmed.slice(SUMMARY_OPEN.length, -SUMMARY_CLOSE.length).trim()
  }
  return trimmed
}

function callNameMap(events) {
  const names = new Map()
  for (const event of events) {
    if (event?.type === 'tool/call') {
      if (event.data?.callId !== undefined) names.set(event.data.callId, event.data.name)
      continue
    }
    if (event?.type === 'assistant/message') {
      for (const block of event.data?.message?.content ?? []) {
        if (block?.type === 'tool-call' && block.id !== undefined) names.set(block.id, block.name)
      }
    }
  }
  return names
}

/**
 * List completed compactions in log order, with whether their checkpoint is
 * still on the current model-visible surface.
 * @param {readonly any[]} events
 * @param {readonly number[]} surfaceNodes `session.surface.nodes`
 */
export function listCompactions(events, surfaceNodes = []) {
  const activeSeqs = new Set(surfaceNodes)
  const ends = new Map()
  const checkpoints = new Map()
  for (const event of events) {
    if (event?.type === 'compaction/end' && event.data?.compactionId !== undefined) {
      ends.set(event.data.compactionId, event)
    }
    if (event?.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint') {
      checkpoints.set(event.data.source.compactionId, event.seq)
    }
  }
  const records = []
  for (const event of events) {
    if (event?.type !== 'compaction/summary') continue
    const data = event.data ?? {}
    const end = ends.get(data.compactionId)
    if (end === undefined || end.data?.error !== undefined) continue
    const replacementSeq = checkpoints.get(data.compactionId)
    records.push({
      id: data.compactionId,
      summarySeq: event.seq,
      time: event.time,
      summary: unwrapSummaryText(textOnly(data.summary)),
      shadowedSeqs: Array.isArray(data.shadowedSeqs) ? [...data.shadowedSeqs] : [],
      shadowedTokenCount: data.shadowedTokenCount ?? 0,
      replacementSeq,
      active: replacementSeq !== undefined && activeSeqs.has(replacementSeq),
    })
  }
  return records
}

function eventItem(event, callNames, config) {
  if (event === null || typeof event !== 'object') return null
  switch (event.type) {
    case 'user/message': {
      const message = event.data
      if (message === null || typeof message !== 'object') return null
      const sourceKind = message.source?.kind
      let label = 'USER'
      if (sourceKind === 'compact-checkpoint') label = 'CHECKPOINT'
      else if (sourceKind !== undefined && sourceKind !== 'user') label = `CONTEXT(${sourceKind})`
      const text = renderContent(message.content, config, 'archive')
      return text.length > 0 ? { seq: event.seq, time: event.time, role: 'user', label, text } : null
    }
    case 'assistant/message': {
      const message = event.data?.message
      if (message === null || typeof message !== 'object') return null
      const text = renderContent(message.content, config, 'archive')
      return text.length > 0 ? { seq: event.seq, time: event.time, role: 'assistant', label: 'ASSISTANT', text } : null
    }
    case 'tool/result': {
      const message = event.data?.message
      if (message === null || typeof message !== 'object') return null
      const name = callNames.get(message.toolCallId)
      let label = `TOOL${name === undefined ? '' : ` ${name}`}${message.isError === true ? ' ERROR' : ''}`
      let text = renderContent(message.content, config, 'archive')
      const reason = event.data?.error?.reason
      if (typeof reason === 'string' && reason.length > 0 && !text.includes(reason)) {
        text = text.length > 0 ? `${text}\n[error reason: ${reason}]` : `[error reason: ${reason}]`
      }
      return text.length > 0
        ? { seq: event.seq, time: event.time, role: 'tool', label, text }
        : null
    }
    case 'developer/message': {
      const message = event.data?.message
      if (message === null || typeof message !== 'object') return null
      const text = renderContent(message.content, config, 'archive')
      return text.length > 0 ? { seq: event.seq, time: event.time, role: 'context', label: 'DEVELOPER', text } : null
    }
    default:
      return null
  }
}

/**
 * Index every message-producing event in the log for search.
 * @param {readonly any[]} events
 * @param {Readonly<typeof import('./config.js').DEFAULT_CONFIG>} config
 */
export function buildMessageIndex(events, config) {
  const names = callNameMap(events)
  const items = []
  for (const event of events) {
    const item = eventItem(event, names, config)
    if (item !== null) items.push(item)
  }
  return items
}

/**
 * Render a single event as recall text.
 * @param {readonly any[]} events
 * @param {number} seq
 * @param {Readonly<typeof import('./config.js').DEFAULT_CONFIG>} config
 */
export function renderEventAt(events, seq, config) {
  const event = events.find((candidate) => candidate?.seq === seq)
  if (event === undefined) return null
  const item = eventItem(event, callNameMap(events), config)
  if (item === null) return null
  return `[#${item.seq} ${item.label}]\n${item.text}`
}

function flatten(text) {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Substring search over the message index, newest hits first.
 * @param {readonly any[]} events
 * @param {string} query
 * @param {Readonly<typeof import('./config.js').DEFAULT_CONFIG>} config
 */
export function searchEvents(events, query, config) {
  const needle = String(query ?? '').trim().toLowerCase()
  if (needle.length === 0) return []
  const items = buildMessageIndex(events, config)
  const hits = []
  for (let index = items.length - 1; index >= 0 && hits.length < config.searchMaxHits; index -= 1) {
    const item = items[index]
    const flat = flatten(item.text)
    const at = flat.toLowerCase().indexOf(needle)
    if (at < 0) continue
    const max = config.searchSnippetChars
    const start = Math.max(0, at - Math.floor(max / 3))
    let snippet = flat.slice(start, start + max)
    if (start > 0) snippet = `…${snippet}`
    if (start + max < flat.length) snippet = `${snippet}…`
    hits.push({ seq: item.seq, label: item.label, role: item.role, snippet })
  }
  return hits
}

/**
 * Render one compaction's original events. The concatenated text stays under
 * `budgetChars`; set `truncated` when something was dropped.
 * @param {readonly any[]} events
 * @param {readonly number[]} shadowedSeqs
 * @param {Readonly<typeof import('./config.js').DEFAULT_CONFIG>} config
 * @param {number} budgetChars
 */
export function renderCompactionOriginals(events, shadowedSeqs, config, budgetChars) {
  const bySeq = new Map()
  for (const event of events) bySeq.set(event.seq, event)
  const names = callNameMap(events)
  const blocks = []
  let used = 0
  let truncated = false
  for (const seq of shadowedSeqs) {
    const event = bySeq.get(seq)
    if (event === undefined) continue
    const item = eventItem(event, names, config)
    if (item === null) continue
    const block = `[#${item.seq} ${item.label}]\n${item.text}`
    const separator = blocks.length > 0 ? 2 : 0
    if (used + separator + block.length > budgetChars) {
      truncated = true
      const available = budgetChars - used - separator
      if (available > 0) {
        const clipped = clipByChars(block, available)
        if (clipped.length > 0) {
          blocks.push(clipped)
          used += separator + clipped.length
        }
      }
      break
    }
    blocks.push(block)
    used += separator + block.length
  }
  return { text: blocks.join('\n\n'), truncated, included: blocks.length, total: shadowedSeqs.length }
}

/**
 * Format a timestamp for command output.
 * @param {unknown} time
 */
export function formatTime(time) {
  if (typeof time !== 'number' || !Number.isFinite(time)) return ''
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Re-exported for tests and commands that need simple formatting. */
export { clipByChars, estimateTokens, oneLine }

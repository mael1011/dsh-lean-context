import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveConfig } from '../src/config.js'
import { estimateTokens } from '../src/estimate.js'
import {
  SUMMARY_CLOSE,
  SUMMARY_OPEN,
  buildExtractiveSummary,
  estimateMessageTokens,
  isCompactionRequest,
  renderContent,
  textOnly,
} from '../src/summarize.js'
import {
  INSTRUCTION,
  assistantMessage,
  checkpointMessage,
  checkpointText,
  instructionMessage,
  sampleMessages,
  toolMessage,
  userMessage,
} from './helpers.js'

const config = resolveConfig({})

test('isCompactionRequest recognizes exactly the built-in instruction shape', () => {
  const messages = sampleMessages({ backgroundChars: 1, count: 1 })
  assert.equal(isCompactionRequest(messages), true)

  const withSource = messages.slice(0, -1).concat({
    ...instructionMessage(),
    source: { kind: 'user' },
  })
  assert.equal(isCompactionRequest(withSource), false)

  const noStructure = messages.slice(0, -1).concat({
    role: 'user',
    content: [{ type: 'text', text: 'You are now acting as a compaction engine for this AI coding assistant. Short.' }],
  })
  assert.equal(isCompactionRequest(noStructure), false)

  assert.equal(isCompactionRequest([]), false)
  assert.equal(isCompactionRequest(null), false)
  assert.equal(isCompactionRequest('x'), false)
  assert.equal(isCompactionRequest([{ role: 'assistant', content: [{ type: 'text', text: INSTRUCTION }] }]), false)
  assert.equal(isCompactionRequest([{ role: 'user', content: [{ type: 'text', text: 'ordinary request' }] }]), false)
})

test('buildExtractiveSummary produces a bounded digest with all sections', () => {
  const messages = sampleMessages()
  assert.ok(messages.length > 40)
  const result = buildExtractiveSummary(messages, config)
  assert.ok(result !== null)
  assert.match(result.text, /^\[lean-context extractive checkpoint\]/)
  assert.match(result.text, /no model call/)
  assert.match(result.text, /User\/context \(/)
  assert.match(result.text, /Files \(/)
  assert.match(result.text, /Errors \(/)
  assert.match(result.text, /Recent activity \(/)
  assert.ok(result.text.includes('First request'))
  assert.ok(result.text.includes('Latest request'))
  assert.ok(result.text.includes('package.json') || result.text.includes('README.md'))
  assert.ok(result.text.includes('ENOENT'))
  assert.ok(result.text.includes('TOOL read ERROR'))
  assert.equal(result.text.includes('Earlier checkpoint:'), false)
  assert.equal(result.text.includes('SECRET_REASONING'), false)
  assert.equal(result.text.includes('System prompt'), false)
  assert.equal(result.stats.messages, messages.length - 2)

  assert.equal(result.stats.targetTokens, 1000)
  assert.ok(result.stats.shadowTokens > 5000)
  assert.ok(result.stats.entries > 30)
  assert.ok(estimateTokens(result.text) <= result.stats.targetTokens + 2)
  assert.ok(estimateTokens(result.text) < result.stats.shadowTokens / 8)
})

test('buildExtractiveSummary keeps an earlier checkpoint section', () => {
  const marked = buildExtractiveSummary(
    sampleMessages({ checkpoint: 'PRIOR_DIGEST_MARKER', count: 20 }),
    config,
  )
  assert.ok(marked !== null)
  assert.match(marked.text, /Earlier checkpoint:/)
  assert.ok(marked.text.includes('PRIOR_DIGEST_MARKER'))
  assert.equal(marked.stats.entries > 0, true)

  const unmarkedMessages = sampleMessages({ count: 20 })
  unmarkedMessages.splice(unmarkedMessages.length - 1, 0, userMessage(checkpointText('UNMARKED_DIGEST')))
  const unmarked = buildExtractiveSummary(unmarkedMessages, config)
  assert.ok(unmarked !== null)
  assert.match(unmarked.text, /Earlier checkpoint:/)
  assert.ok(unmarked.text.includes('UNMARKED_DIGEST'))
})

test('buildExtractiveSummary falls back to null when the history is not worth digesting', () => {
  const small = [
    userMessage('hi'),
    assistantMessage('hello'),
    instructionMessage(),
  ]
  assert.equal(buildExtractiveSummary(small, config), null)
  assert.equal(buildExtractiveSummary(sampleMessages({ count: 1, backgroundChars: 1 }), config), null)
  assert.equal(buildExtractiveSummary(sampleMessages(), resolveConfig({ minShadowTokens: 100000 })), null)
  assert.equal(buildExtractiveSummary([userMessage('not an instruction')], config), null)
})

test('buildExtractiveSummary honours section toggles and never includes reasoning', () => {
  const result = buildExtractiveSummary(
    sampleMessages(),
    resolveConfig({ maxPaths: 0, maxErrors: 0, includeReasoning: true }),
  )
  assert.ok(result !== null)
  assert.equal(result.text.includes('Files ('), false)
  assert.equal(result.text.includes('Errors ('), false)
  assert.equal(result.text.includes('SECRET_REASONING'), false)
  assert.equal(result.text.includes('System prompt'), false)
})

test('renderContent separates summary and archive rendering', () => {
  const content = [
    { type: 'reasoning', text: 'private thoughts' },
    { type: 'text', text: 'visible answer' },
    { type: 'tool-call', name: 'read', arguments: { file_path: 'a.txt' } },
    { type: 'image', offloaded: true },
    { type: 'file' },
  ]
  const summary = renderContent(content, config, 'summary')
  assert.equal(summary.includes('private thoughts'), false)
  assert.ok(summary.includes('visible answer'))
  assert.ok(summary.includes('[tool call read]'))
  assert.ok(summary.includes('[image (offloaded)]'))
  assert.ok(summary.includes('[file]'))

  const archive = renderContent(content, config, 'archive')
  assert.ok(archive.includes('[reasoning omitted: 16 chars]'))
  assert.ok(archive.includes('private thoughts') === false)

  const withReasoning = renderContent(content, { includeReasoning: true }, 'archive')
  assert.ok(withReasoning.includes('private thoughts'))

  assert.equal(renderContent('plain string', config, 'summary'), 'plain string')
  assert.equal(renderContent(null, config, 'summary'), '')
})

test('textOnly returns only text blocks and estimateMessageTokens covers hidden blocks', () => {
  const content = [
    { type: 'reasoning', text: 'reasoning' },
    { type: 'text', text: 'hello ' },
    { type: 'text', text: 'world' },
  ]
  assert.equal(textOnly(content), 'hello world')
  assert.equal(textOnly('plain'), 'plain')
  assert.equal(textOnly([{ type: 'image' }]), '')

  const withHidden = estimateMessageTokens(assistantMessage('answer', {
    reasoning: 'r'.repeat(100),
    toolCalls: [{ id: 'c1', name: 'read', arguments: { file_path: 'a'.repeat(100) } }],
  }))
  const visibleOnly = estimateMessageTokens(userMessage('answer'))
  assert.ok(withHidden > visibleOnly)
  assert.equal(estimateMessageTokens(null), 0)
  assert.ok(estimateMessageTokens(toolMessage('c1', 'Error: failed', true)) > 0)
  assert.ok(estimateMessageTokens(checkpointMessage('digest')) > 0)
  assert.equal(SUMMARY_OPEN, '<compacted-summary>')
  assert.equal(SUMMARY_CLOSE, '</compacted-summary>')
})

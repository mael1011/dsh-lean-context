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
  assert.match(result.text, /User intent \(/)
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

  assert.ok(result.stats.targetTokens <= config.maxSummaryTokens)
  assert.ok(result.stats.targetTokens >= config.minSummaryTokens)
  assert.ok(result.stats.shadowTokens > 5000)
  assert.ok(result.stats.entries > 30)
  assert.ok(estimateTokens(result.text) <= result.stats.targetTokens + 2)
  assert.ok(estimateTokens(result.text) < result.stats.shadowTokens / 8)
})

test('buildExtractiveSummary keeps the task instruction and drops re-injected context', () => {
  const messages = sampleMessages()
  const task = [
    'Benchmark ticket: TICKET-7B2K.',
    'Read every file in facts/part-01.md through facts/part-32.md completely with the read tool.',
    'Each file lists a peak load in its annual review notes.',
    'After reading all files, reply with exactly one line:',
    'count=<number of files>; sum=<sum of all peak loads in MW>; max=<part-NN with the highest peak load>',
    'Do not write or modify any files.',
  ].join('\n')
  messages.splice(1, 0, userMessage(task, 'user'))
  messages.splice(
    2,
    0,
    userMessage('runtime-context boilerplate SHOULD_NOT_APPEAR', 'runtime-context'),
    userMessage('skill-catalog boilerplate SHOULD_NOT_APPEAR', 'skill-catalog'),
  )
  const result = buildExtractiveSummary(messages, config)
  assert.ok(result !== null)
  assert.match(result.text, /User intent \(/)
  assert.match(result.text, /re-injected context omitted/)
  assert.ok(result.text.includes('reply with exactly one line'))
  assert.ok(result.text.includes('count=<number of files>'))
  assert.equal(result.text.includes('SHOULD_NOT_APPEAR'), false)
})

test('buildExtractiveSummary carries Key: value facts, read progress and skips noisy keys', () => {
  const messages = sampleMessages({ count: 20 })
  const names = ['part-01.md', 'part-02.md', 'part-03.md']
  const reads = []
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index]
    reads.push(assistantMessage('', {
      toolCalls: [{ id: `call-${index}`, name: 'read', arguments: { file_path: `D:/facts/${name}` } }],
    }))
    reads.push(toolMessage(`call-${index}`, [
      `<path>D:\\facts\\${name}</path>`,
      '<type>file</type>',
      '<content>',
      `1: # Site log — ${name}`,
      `3: - Site code: SITE-${100 + index}`,
      `4: - Peak load: ${1000 + index} MW`,
      '5: - Date: Monday',
      '6: - Date: Tuesday',
      '</content>',
    ].join('\n')))
  }
  messages.splice(2, 0, ...reads)
  const result = buildExtractiveSummary(messages, config)
  assert.ok(result !== null)
  assert.match(result.text, /Key facts \(/)
  assert.match(result.text, /Read files \(3\):\npart-01\.md, part-02\.md, part-03\.md/)
  assert.ok(result.text.includes('Sources: part-01, part-02, part-03'))
  assert.ok(result.text.includes('SITE-100, SITE-101, SITE-102'))
  assert.ok(result.text.includes('1000 MW, 1001 MW, 1002 MW'))
  assert.equal(result.text.includes('Date:'), false)
  assert.equal(result.text.includes('SITE-'), true)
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

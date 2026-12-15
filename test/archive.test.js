import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveConfig } from '../src/config.js'
import {
  buildMessageIndex,
  formatTime,
  listCompactions,
  renderCompactionOriginals,
  renderEventAt,
  searchEvents,
} from '../src/archive.js'
import {
  assistantMessage,
  checkpointMessage,
  toolMessage,
  userMessage,
} from './helpers.js'

const config = resolveConfig({})

function sampleEvents() {
  return [
    { seq: 0, time: 1_700_000_000_000, type: 'user/message', data: userMessage('Original request: inspect Secret-Token-123 in file.txt') },
    {
      seq: 1,
      time: 1_700_000_000_001,
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        stream: [],
        message: assistantMessage('Checking the file now.', {
          reasoning: 'ARCHIVE_REASONING_SECRET',
          toolCalls: [{ id: 'call-1', name: 'read', arguments: { file_path: 'file.txt' } }],
        }),
      },
    },
    { seq: 2, time: 1_700_000_000_002, type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-1', name: 'read', arguments: '{}' } },
    {
      seq: 3,
      time: 1_700_000_000_003,
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        message: toolMessage('call-1', 'Error: ENOENT no such file file.txt', true),
        error: { name: 'ToolError', code: 'ENOENT', reason: 'file missing' },
      },
    },
    { seq: 4, time: 1_700_000_000_004, type: 'compaction/start', data: { compactionId: 'c1', turn: 1 } },
    {
      seq: 5,
      time: 1_700_000_000_005,
      type: 'compaction/summary',
      data: {
        compactionId: 'c1',
        summary: [{ type: 'text', text: '<compacted-summary>digest c1</compacted-summary>' }],
        shadowedRange: { start: 0, end: 3 },
        shadowedSeqs: [0, 1, 2, 3],
        shadowedTokenCount: 777,
        provider: 'local',
        model: 'extractive',
      },
    },
    {
      seq: 6,
      time: 1_700_000_000_006,
      type: 'user/message',
      data: checkpointMessage('digest c1', 'c1'),
    },
    { seq: 7, time: 1_700_000_000_007, type: 'compaction/end', data: { compactionId: 'c1', turn: 1 } },
    { seq: 8, time: 1_700_000_000_008, type: 'compaction/start', data: { compactionId: 'c2', turn: 2 } },
    {
      seq: 9,
      time: 1_700_000_000_009,
      type: 'compaction/summary',
      data: {
        compactionId: 'c2',
        summary: [{ type: 'text', text: '<compacted-summary>failed digest</compacted-summary>' }],
        shadowedRange: { start: 0, end: 3 },
        shadowedSeqs: [0, 1, 2, 3],
        shadowedTokenCount: 777,
        provider: 'local',
        model: 'extractive',
      },
    },
    { seq: 10, time: 1_700_000_000_010, type: 'compaction/end', data: { compactionId: 'c2', turn: 2, error: 'summarization failed' } },
  ]
}

test('listCompactions reports only successful compactions and surface activity', () => {
  const events = sampleEvents()
  const active = listCompactions(events, [6])
  assert.equal(active.length, 1)
  assert.deepEqual(active[0], {
    id: 'c1',
    summarySeq: 5,
    time: 1_700_000_000_005,
    summary: 'digest c1',
    shadowedSeqs: [0, 1, 2, 3],
    shadowedTokenCount: 777,
    replacementSeq: 6,
    active: true,
  })

  const inactive = listCompactions(events, [])
  assert.equal(inactive[0].active, false)
  assert.deepEqual(listCompactions([], []), [])
})

test('buildMessageIndex indexes message events and resolves tool names', () => {
  const items = buildMessageIndex(sampleEvents(), config)
  assert.deepEqual(items.map((item) => item.seq), [0, 1, 3, 6])
  assert.equal(items[0].label, 'USER')
  assert.equal(items[1].label, 'ASSISTANT')
  assert.equal(items[2].label, 'TOOL read ERROR')
  assert.ok(items[2].text.includes('[error reason: file missing]'))
  assert.equal(items[3].label, 'CHECKPOINT')
  assert.ok(items[3].text.includes('digest c1'))
})

test('searchEvents finds, clips and orders hits newest first', () => {
  const events = sampleEvents()
  const hits = searchEvents(events, 'secret-token-123', config)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].seq, 0)
  assert.match(hits[0].snippet, /Secret-Token-123/)

  const errorHits = searchEvents(events, 'file missing', config)
  assert.equal(errorHits.length, 1)
  assert.equal(errorHits[0].seq, 3)
  assert.equal(errorHits[0].label, 'TOOL read ERROR')

  assert.deepEqual(searchEvents(events, 'no-such-text-anywhere', config), [])
  assert.deepEqual(searchEvents(events, '   ', config), [])

  const limited = searchEvents(events, 'e', resolveConfig({ searchMaxHits: 2, searchSnippetChars: 80 }))
  assert.ok(limited.length <= 2)
  for (const hit of limited) {
    assert.ok(Array.from(hit.snippet).length <= 82)
    if (limited.indexOf(hit) > 0) assert.ok(limited[limited.indexOf(hit) - 1].seq > hit.seq)
  }
})

test('renderCompactionOriginals returns originals and truncates by budget', () => {
  const events = sampleEvents()
  const full = renderCompactionOriginals(events, [0, 1, 2, 3], config, 100_000)
  assert.equal(full.truncated, false)
  assert.equal(full.included, 3)
  assert.equal(full.total, 4)
  assert.ok(full.text.includes('[#0 USER]'))
  assert.ok(full.text.includes('Original request'))
  assert.ok(full.text.includes('[#1 ASSISTANT]'))
  assert.ok(full.text.includes('[#3 TOOL read ERROR]'))
  assert.ok(full.text.includes('Error: ENOENT'))
  assert.ok(full.text.includes('[reasoning omitted:'))
  assert.equal(full.text.includes('ARCHIVE_REASONING_SECRET'), false)

  const tight = renderCompactionOriginals(events, [0, 1, 2, 3], config, 60)
  assert.equal(tight.truncated, true)
  assert.equal(tight.included, 1)
  assert.ok(tight.text.length <= 60)

  const withReasoning = renderCompactionOriginals(
    events,
    [1],
    resolveConfig({ includeReasoning: true }),
    100_000,
  )
  assert.ok(withReasoning.text.includes('ARCHIVE_REASONING_SECRET'))
})

test('renderEventAt renders message events only', () => {
  const events = sampleEvents()
  assert.ok(renderEventAt(events, 0, config).includes('Original request'))
  assert.ok(renderEventAt(events, 3, config).includes('TOOL read ERROR'))
  assert.ok(renderEventAt(events, 6, config).includes('CHECKPOINT'))
  assert.equal(renderEventAt(events, 4, config), null)
  assert.equal(renderEventAt(events, 999, config), null)
})

test('formatTime handles valid and invalid timestamps', () => {
  assert.equal(formatTime(undefined), '')
  assert.equal(formatTime(Number.NaN), '')
  assert.equal(formatTime('1000'), '')
  assert.match(formatTime(1_700_000_000_000), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
})

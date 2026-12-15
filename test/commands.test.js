import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveConfig } from '../src/config.js'
import { COMMAND_NAME, USAGE, runCommand } from '../src/commands.js'
import {
  assistantMessage,
  checkpointMessage,
  userMessage,
} from './helpers.js'

const config = resolveConfig({})
const stats = {
  summaries: 1,
  fallbacks: 2,
  last: { entries: 4, targetTokens: 300, shadowTokens: 2500, messages: 8, at: Date.now() },
}
const pressure = { pressureTokens: 50000, contextWindow: 200000 }

function makeEvents() {
  return [
    { seq: 0, time: 1_700_000_000_000, type: 'user/message', data: userMessage('Original request: alpha beta gamma') },
    {
      seq: 1,
      time: 1_700_000_000_001,
      type: 'assistant/message',
      data: { turn: 1, step: 1, stream: [], message: assistantMessage('Assistant reply about delta') },
    },
    { seq: 2, time: 1_700_000_000_002, type: 'compaction/start', data: { compactionId: 'c1', turn: 1 } },
    {
      seq: 3,
      time: 1_700_000_000_003,
      type: 'compaction/summary',
      data: {
        compactionId: 'c1',
        summary: [{ type: 'text', text: '<compacted-summary>digest c1</compacted-summary>' }],
        shadowedRange: { start: 0, end: 1 },
        shadowedSeqs: [0, 1],
        shadowedTokenCount: 321,
        provider: 'local',
        model: 'extractive',
      },
    },
    { seq: 4, time: 1_700_000_000_004, type: 'user/message', data: checkpointMessage('digest c1', 'c1') },
    { seq: 5, time: 1_700_000_000_005, type: 'compaction/end', data: { compactionId: 'c1', turn: 1 } },
  ]
}

function makeSession(events = makeEvents(), nodes = [4]) {
  return { snapshotEvents: () => events, surface: { nodes } }
}

function run(raw, overrides = {}) {
  return runCommand({
    raw,
    session: makeSession(),
    pressure,
    config,
    stats,
    version: '0.1.0',
    ...overrides,
  })
}

test('command exports stable name and usage', () => {
  assert.equal(COMMAND_NAME, 'lean-context')
  assert.match(USAGE, /\/lean-context status/)
  assert.match(USAGE, /\/lean-context search <关键词>/)
})

test('status reports pressure, compaction records, stats and usage', () => {
  for (const raw of [undefined, '', 'status', '  STATUS  ']) {
    const result = run(raw)
    assert.equal(result.kind, 'success')
    assert.ok(result.text.includes('lean-context v0.1.0'))
    assert.ok(result.text.includes('上下文占用: 50,000 / 200,000 tokens (25.0%)'))
    assert.ok(result.text.includes('压缩记录: 1 条，当前表面保留 1 条'))
    assert.ok(result.text.includes('确定性摘要 1 次，回退原生摘要 2 次'))
    assert.ok(result.text.includes('最近一次摘要: 4 条 → 300 tokens'))
    assert.ok(result.text.includes(USAGE))
    assert.equal('sourceEventSeq' in result, false)
  }
})

test('status handles missing pressure, missing records and inactive checkpoints', () => {
  const noPressure = run('status', { pressure: null })
  assert.equal(noPressure.kind, 'success')
  assert.ok(noPressure.text.includes('上下文占用: 未取得（tokenMeter 服务不可用）'))

  const noWindow = run('status', { pressure: { pressureTokens: 50000 } })
  assert.ok(noWindow.text.includes('上下文占用: 50,000 tokens\n'))

  const inactive = run('status', { session: makeSession(makeEvents(), []) })
  assert.ok(inactive.text.includes('压缩记录: 1 条，当前表面保留 0 条'))

  const empty = run('status', { session: makeSession([], []) })
  assert.ok(empty.text.includes('压缩记录: 0'))

  const noSession = run('status', { session: undefined, pressure: null })
  assert.equal(noSession.kind, 'success')
  assert.ok(noSession.text.includes('压缩记录: 0'))
})

test('expand recalls originals by default, by index, by seq and all', () => {
  const latest = run('expand')
  assert.equal(latest.kind, 'success')
  assert.ok(latest.text.startsWith('展开压缩记录 #3（当前生效，原文 2 条 / 约 321 tokens）'))
  assert.ok(latest.text.includes('[#0 USER]'))
  assert.ok(latest.text.includes('Original request: alpha beta gamma'))
  assert.ok(latest.text.includes('[#1 ASSISTANT]'))
  assert.ok(latest.text.includes('Assistant reply about delta'))

  const byIndex = run('expand 1')
  assert.equal(byIndex.kind, 'success')
  assert.equal(byIndex.text, latest.text)

  const all = run('expand all')
  assert.equal(all.kind, 'success')
  assert.ok(all.text.includes('=== 压缩记录 #3（当前生效，2 条 / 约 321 tokens）==='))
  assert.ok(all.text.includes('Original request'))

  const bySeq = run('expand #0')
  assert.equal(bySeq.kind, 'success')
  assert.equal(bySeq.text, '[#0 USER]\nOriginal request: alpha beta gamma')

  for (const [raw, pattern] of [
    ['expand 2', /无效的压缩记录编号: 2（可用 1\.\.1）/],
    ['expand 0', /无效的压缩记录编号: 0/],
    ['expand #abc', /无效的序号: #abc/],
    ['expand #-1', /无效的序号: #-1/],
    ['expand #3', /序号 #3 没有可显示的文本消息/],
    ['expand #999', /序号 #999 没有可显示的文本消息/],
  ]) {
    const result = run(raw)
    assert.equal(result.kind, 'error', raw)
    assert.match(result.text, pattern)
  }

  const noRecords = run('expand', { session: makeSession([], []) })
  assert.equal(noRecords.kind, 'error')
  assert.match(noRecords.text, /没有可展开的压缩记录/)
})

test('expand truncates output to the configured character budget', () => {
  const small = resolveConfig({ expandMaxChars: 1000 })
  const result = run('expand', { config: small })
  assert.equal(result.kind, 'success')
  assert.ok(result.text.length <= 1000 + 120)
})

test('search runs over original log entries and reports misses clearly', () => {
  const hit = run('search alpha')
  assert.equal(hit.kind, 'success')
  assert.ok(hit.text.includes('搜索 "alpha"：命中 1 条'))
  assert.ok(hit.text.includes('[#0 USER]'))
  assert.ok(hit.text.includes('Original request'))

  const upper = run('search ALPHA')
  assert.equal(upper.kind, 'success')
  assert.ok(upper.text.includes('命中 1 条'))

  const missing = run('search zzz-no-hit')
  assert.equal(missing.kind, 'success')
  assert.ok(missing.text.includes('未找到 "zzz-no-hit"'))

  const noQuery = run('search')
  assert.equal(noQuery.kind, 'error')
  assert.match(noQuery.text, /请提供搜索关键词/)

  const noSession = run('search alpha', { session: undefined })
  assert.equal(noSession.kind, 'success')
  assert.ok(noSession.text.includes('未找到 "alpha"'))
})

test('help and unknown subcommands', () => {
  for (const raw of ['help', '?']) {
    const result = run(raw)
    assert.equal(result.kind, 'success')
    assert.ok(result.text.includes('lean-context 命令:'))
  }
  const unknown = run('bogus')
  assert.equal(unknown.kind, 'error')
  assert.match(unknown.text, /未知子命令: bogus/)
  assert.ok(unknown.text.includes(USAGE))
})

test('a throwing session read degrades to empty log access', () => {
  const session = {
    snapshotEvents: () => { throw new Error('read failed') },
    get surface() { throw new Error('surface failed') },
  }
  const result = run('status', { session })
  assert.equal(result.kind, 'success')
  assert.ok(result.text.includes('压缩记录: 0'))
  const search = run('search alpha', { session })
  assert.equal(search.kind, 'success')
  assert.ok(search.text.includes('未找到'))
})

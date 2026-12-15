import test from 'node:test'
import assert from 'node:assert/strict'

import * as plugin from '../index.js'
import { resolveConfig } from '../src/config.js'
import { buildExtractiveSummary } from '../src/summarize.js'
import { sampleMessages, userMessage } from './helpers.js'

function makeHarness() {
  const listeners = new Map()
  const commands = []
  const target = {
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {}
    },
    effect(generator, label) {
      const iterator = generator()
      let step = iterator.next()
      while (!step.done) {
        if (typeof step.value === 'function') step.value()
        step = iterator.next()
      }
      return label
    },
    commands: {
      register(definition) {
        commands.push(definition)
        return () => {}
      },
    },
    tokenMeter: {
      contextPressure: () => ({ pressureTokens: 1200, contextWindow: 10000 }),
    },
  }
  const allowed = new Set(['on', 'effect', 'commands', 'tokenMeter'])
  const ctx = new Proxy(target, {
    get(object, property) {
      if (typeof property === 'string' && !allowed.has(property)) {
        throw new Error(`unexpected ctx.${property} access`)
      }
      return object[property]
    },
  })
  return { ctx, listeners, commands }
}

function makeSession(events = []) {
  return { snapshotEvents: () => events, surface: { nodes: [] } }
}

const sentinel = (async function* () {})()
const next = () => sentinel

test('plugin exports the host apply surface', () => {
  assert.equal(plugin.name, 'lean-context')
  assert.deepEqual(plugin.inject, ['llm', 'commands', 'tokenMeter'])
  assert.equal(typeof plugin.apply, 'function')
})

test('apply registers one llm/stream listener and one human command only', () => {
  const { ctx, listeners, commands } = makeHarness()
  plugin.apply(ctx, {})
  assert.deepEqual([...listeners.keys()], ['llm/stream'])
  assert.equal(listeners.get('llm/stream').length, 1)
  assert.equal(commands.length, 1)
  assert.equal(commands[0].name, 'lean-context')
  assert.equal(commands[0].recordInput, false)
  assert.equal(typeof commands[0].description, 'string')
  assert.equal(typeof commands[0].handler, 'function')
})

test('non-compaction requests pass through untouched', () => {
  const { ctx, listeners } = makeHarness()
  plugin.apply(ctx, {})
  const handler = listeners.get('llm/stream')[0]
  assert.equal(handler({ purpose: 'chat', messages: sampleMessages() }, next), sentinel)
  assert.equal(handler(undefined, next), sentinel)
})

test('compaction requests are answered by the deterministic digest without calling next', async () => {
  const { ctx, listeners, commands } = makeHarness()
  plugin.apply(ctx, {})
  const handler = listeners.get('llm/stream')[0]
  const messages = sampleMessages()
  let nextCalls = 0

  const stream = handler({ purpose: 'compaction', messages }, () => {
    nextCalls += 1
    return sentinel
  })
  assert.notEqual(stream, sentinel)
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)

  const expected = buildExtractiveSummary(messages, resolveConfig({}))
  assert.ok(expected !== null)
  assert.deepEqual(chunks.map((chunk) => chunk.type), ['block-start', 'text-delta', 'block-end', 'finish'])
  assert.deepEqual(chunks[0], { type: 'block-start', index: 0, blockType: 'text' })
  assert.deepEqual(chunks[1], { type: 'text-delta', index: 0, text: expected.text })
  assert.deepEqual(chunks[2], { type: 'block-end', index: 0, block: { type: 'text', text: expected.text } })
  assert.deepEqual(chunks[3], { type: 'finish', reason: { kind: 'stop' } })
  assert.equal(nextCalls, 0)

  const status = await commands[0].handler({ rawInput: 'status', agent: { session: makeSession() } })
  assert.equal(status.kind, 'success')
  assert.ok(status.text.includes('确定性摘要 1 次，回退原生摘要 0 次'))
  assert.ok(status.text.includes('最近一次摘要:'))
  assert.ok(status.text.includes(`原文约 ${expected.stats.shadowTokens} tokens`))
})

test('unusable histories fall back to the native summarizer and count as fallbacks', async () => {
  const { ctx, listeners, commands } = makeHarness()
  plugin.apply(ctx, {})
  const handler = listeners.get('llm/stream')[0]
  let nextCalls = 0
  const answer = () => {
    nextCalls += 1
    return sentinel
  }

  const tiny = [
    userMessage('hi'),
    { role: 'user', content: [{ type: 'text', text: 'You are now acting as a compaction engine for this AI coding assistant. Output EXACTLY the Markdown structure below' }] },
  ]
  assert.equal(handler({ purpose: 'compaction', messages: tiny }, answer), sentinel)
  assert.equal(handler({ purpose: 'compaction', messages: [] }, answer), sentinel)
  assert.equal(nextCalls, 2)

  const status = await commands[0].handler({ rawInput: 'status', agent: { session: makeSession() } })
  assert.ok(status.text.includes('确定性摘要 0 次，回退原生摘要 2 次'))
})

test('an aborted signal stops the synthetic stream', async () => {
  const { ctx, listeners } = makeHarness()
  plugin.apply(ctx, {})
  const handler = listeners.get('llm/stream')[0]
  const controller = new AbortController()
  controller.abort()
  const stream = handler({
    purpose: 'compaction',
    messages: sampleMessages(),
    signal: controller.signal,
  }, next)
  await assert.rejects(
    async () => {
      for await (const chunk of stream) void chunk
    },
    (error) => error instanceof Error && error.name === 'AbortError',
  )
})

test('the command handler reads pressure and degrades gracefully without a session', async () => {
  const { ctx, commands } = makeHarness()
  plugin.apply(ctx, {})
  const handler = commands[0].handler

  const withSession = await handler({ rawInput: 'status', agent: { session: makeSession() } })
  assert.equal(withSession.kind, 'success')
  assert.ok(withSession.text.includes('上下文占用: 1,200 / 10,000 tokens (12.0%)'))
  assert.ok(withSession.text.includes('lean-context v0.1.0'))

  const withoutSession = await handler({ rawInput: 'status' })
  assert.equal(withoutSession.kind, 'success')
  assert.ok(withoutSession.text.includes('上下文占用: 未取得'))

  const unknown = await handler({ rawInput: 'bogus', agent: { session: makeSession() } })
  assert.equal(unknown.kind, 'error')
  assert.match(unknown.text, /未知子命令: bogus/)
})

test('invalid configuration fails activation loudly', () => {
  const { ctx } = makeHarness()
  assert.throws(() => plugin.apply(ctx, { summaryRatio: 5 }), /between 0\.03 and 0\.4/)
  assert.throws(() => plugin.apply(ctx, { recentItems: 1.5 }), /must be an integer/)
})

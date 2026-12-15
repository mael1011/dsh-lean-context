import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG, resolveConfig } from '../src/config.js'

test('resolveConfig returns the frozen defaults for empty input', () => {
  for (const raw of [undefined, null, {}]) {
    const config = resolveConfig(raw)
    assert.deepEqual(config, DEFAULT_CONFIG)
    assert.equal(Object.isFrozen(config), true)
    assert.equal(config.summaryRatio, 0.12)
    assert.equal(config.maxSummaryTokens, 2000)
    assert.equal(config.includeReasoning, false)
  }
})

test('resolveConfig accepts numbers and numeric strings, and ignores unknown keys', () => {
  const config = resolveConfig({
    summaryRatio: '0.2',
    maxSummaryTokens: 2000,
    includeReasoning: true,
    futureOption: 'ignored',
  })
  assert.equal(config.summaryRatio, 0.2)
  assert.equal(config.maxSummaryTokens, 2000)
  assert.equal(config.includeReasoning, true)
  assert.equal('futureOption' in config, false)
})

test('resolveConfig rejects invalid values with descriptive errors', () => {
  assert.throws(() => resolveConfig('nope'), /must be an object/)
  assert.throws(() => resolveConfig([]), /must be an object/)
  assert.throws(() => resolveConfig({ summaryRatio: 'abc' }), /must be a finite number/)
  assert.throws(() => resolveConfig({ summaryRatio: 2 }), /between 0\.03 and 0\.4/)
  assert.throws(() => resolveConfig({ maxSummaryTokens: 100.5 }), /must be an integer/)
  assert.throws(() => resolveConfig({ recentItems: 0 }), /between 1 and 40/)
  assert.throws(() => resolveConfig({ includeReasoning: 'yes' }), /must be a boolean/)
  assert.throws(
    () => resolveConfig({ minSummaryTokens: 2000, maxSummaryTokens: 1000 }),
    /minSummaryTokens must not exceed config\.maxSummaryTokens/,
  )
})

test('resolveConfig allows configurable section limits including zero', () => {
  const config = resolveConfig({ maxPaths: 0, maxErrors: 0, minShadowTokens: 200 })
  assert.equal(config.maxPaths, 0)
  assert.equal(config.maxErrors, 0)
  assert.equal(config.minShadowTokens, 200)
})

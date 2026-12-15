import test from 'node:test'
import assert from 'node:assert/strict'

import { clipByChars, clipToTokens, estimateTokens, oneLine } from '../src/estimate.js'

test('estimateTokens counts ASCII and CJK conservatively', () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens(null), 0)
  assert.equal(estimateTokens(undefined), 0)
  assert.equal(estimateTokens('abcd'), 2)
  assert.equal(estimateTokens('中文'), 2)
  assert.equal(estimateTokens('😀😀'), 2)
  assert.equal(estimateTokens('a'), 1)
  assert.equal(estimateTokens(123), 1)
})

test('clipToTokens keeps within budget and preserves head and tail', () => {
  assert.equal(clipToTokens('short', 10), 'short')
  assert.equal(clipToTokens('short', 0), '')
  assert.equal(clipToTokens('', 10), '')
  const small = clipToTokens('abcdefgh', 2)
  assert.ok(small.startsWith('a'))
  assert.ok(estimateTokens(small) <= 2)
  assert.equal(clipToTokens('abcdefgh', 0.5), 'a')

  const text = `${'HEAD '.repeat(30)}中间内容${' TAIL'.repeat(30)}`
  const clipped = clipToTokens(text, 30)
  assert.ok(clipped.includes('…'))
  assert.ok(clipped.startsWith('HEAD'))
  assert.ok(clipped.endsWith('TAIL'))
  assert.ok(estimateTokens(clipped) <= 30)
})

test('clipByChars keeps within character budget and preserves code points', () => {
  assert.equal(clipByChars('short', 10), 'short')
  assert.equal(clipByChars('short', 0), '')
  assert.equal(clipByChars('abc', 2), 'ab')

  const clipped = clipByChars('abcdefghijklmnopqrst', 9)
  assert.ok(clipped.includes('…'))
  assert.ok(Array.from(clipped).length <= 9)
  assert.ok(clipped.startsWith('abcde'))
  assert.ok(clipped.endsWith('st'))

  const emoji = clipByChars('😀😀😀😀😀', 3)
  assert.ok(Array.from(emoji).length <= 3)
  assert.equal(emoji, '😀…😀')
})

test('oneLine collapses all whitespace', () => {
  assert.equal(oneLine('  a\n\tb\r\nc  '), 'a b c')
  assert.equal(oneLine(undefined), '')
})

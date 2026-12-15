/** Shared fixtures for the lean-context tests. */

export const INSTRUCTION = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
].join('\n')

export const CHECKPOINT_PREAMBLE =
  'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. '
  + 'Treat the captured context as established background and build on it without restating it. '
  + 'Continue the task directly from the messages that follow, without acknowledging this checkpoint.'

export function instructionMessage() {
  return { role: 'user', content: [{ type: 'text', text: INSTRUCTION }] }
}

export function userMessage(text, sourceKind = 'user') {
  const message = { role: 'user', content: [{ type: 'text', text }] }
  if (sourceKind !== undefined) message.source = { kind: sourceKind }
  return message
}

export function assistantMessage(text, { reasoning, toolCalls = [] } = {}) {
  const content = []
  if (reasoning !== undefined) content.push({ type: 'reasoning', text: reasoning })
  if (text !== undefined) content.push({ type: 'text', text })
  for (const call of toolCalls) {
    content.push({
      type: 'tool-call',
      id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.arguments ?? {}),
    })
  }
  return {
    role: 'assistant',
    source: { kind: 'model', provider: 'deepseek', model: 'deepseek-flash' },
    content,
  }
}

export function toolMessage(callId, text, isError = false) {
  return {
    role: 'tool',
    toolCallId: callId,
    isError,
    source: { kind: 'tool', callId },
    content: [{ type: 'text', text }],
  }
}

export function checkpointText(inner) {
  return `${CHECKPOINT_PREAMBLE}\n\n<compacted-summary>${inner}</compacted-summary>`
}

export function checkpointMessage(inner, compactionId = 'c1') {
  return {
    role: 'user',
    source: { kind: 'compact-checkpoint', compactionId },
    content: [{ type: 'text', text: checkpointText(inner) }],
  }
}

/**
 * A compaction request whose shadowed history is large enough to reach the
 * default maxSummaryTokens budget and exercise every digest section.
 */
export function sampleMessages({
  count = 40,
  backgroundChars = 900,
  checkpoint = null,
} = {}) {
  const messages = [
    {
      role: 'system',
      source: { kind: 'system-prompt' },
      content: [{ type: 'text', text: 'System prompt: never show this text in the digest.' }],
    },
    userMessage('First request: build a CAD plugin and keep D:/work/plan.dwg. 中文需求：保留原始记录。', 'user'),
    userMessage(`背景资料：${'很长的历史说明。'.repeat(backgroundChars)}`, 'user'),
    assistantMessage('I will read src/index.js and package.json first.', {
      reasoning: 'SECRET_REASONING should never be included.',
      toolCalls: [{ id: 'call-1', name: 'read', arguments: { file_path: 'D:/work/plan.dwg' } }],
    }),
    toolMessage('call-1', 'Error: ENOENT no such file D:/work/missing.txt', true),
  ]
  if (checkpoint !== null) messages.push(checkpointMessage(checkpoint, 'c-prior'))
  for (let index = 0; index < count; index += 1) {
    if (index % 2 === 0) {
      messages.push(userMessage(
        `Filler request ${index}: please inspect src/module-${index}.js and confirm project-${index}.json. `
        + `需求说明：${'检查细节。'.repeat(12)} detail-${index}`,
        'user',
      ))
    } else {
      messages.push(assistantMessage(
        `Filler response ${index}: processed src/module-${index}.js and kept ${'notes '.repeat(15)}for module ${index}.`,
      ))
    }
  }
  messages.push(userMessage('Latest request: update README.md and keep package.json in sync.', 'user'))
  messages.push(instructionMessage())
  return messages
}

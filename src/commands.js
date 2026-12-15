/**
 * `/lean-context` command: inspect context pressure, search the full session
 * log, and recall original entries hidden by compaction. Command output is
 * human-facing only; it never enters the model context.
 */

import {
  formatTime,
  listCompactions,
  renderCompactionOriginals,
  renderEventAt,
  searchEvents,
} from './archive.js'

export const COMMAND_NAME = 'lean-context'
export const USAGE = '用法: /lean-context status | /lean-context expand [n|all|#seq] | /lean-context search <关键词>'

function formatNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.round(number)).toLocaleString('en-US') : String(value)
}

function error(text) {
  return { kind: 'error', text }
}

function success(text) {
  return { kind: 'success', text }
}

function usageText() {
  return [
    'lean-context 命令:',
    '  /lean-context status                 查看上下文占用、压缩记录与插件状态',
    '  /lean-context expand                 展开最近一次压缩的原始条目',
    '  /lean-context expand <n>             展开第 n 条压缩记录（1=最近）',
    '  /lean-context expand all             展开全部压缩记录',
    '  /lean-context expand #<seq>          按会话日志序号展开单条原始消息',
    '  /lean-context search <关键词>        在完整会话日志中搜索（含已折叠内容）',
    '说明: 压缩摘要由确定性规则生成，不调用模型；原始记录始终保留在会话日志中。',
  ].join('\n')
}

function statusText({ session, pressure, config, stats, version, events, surfaceNodes }) {
  const lines = [`lean-context v${version}`]
  if (pressure !== null && pressure !== undefined && Number.isFinite(pressure.pressureTokens)) {
    if (Number.isFinite(pressure.contextWindow) && pressure.contextWindow > 0) {
      const percent = ((pressure.pressureTokens / pressure.contextWindow) * 100).toFixed(1)
      lines.push(`上下文占用: ${formatNumber(pressure.pressureTokens)} / ${formatNumber(pressure.contextWindow)} tokens (${percent}%)`)
    } else {
      lines.push(`上下文占用: ${formatNumber(pressure.pressureTokens)} tokens`)
    }
  } else {
    lines.push('上下文占用: 未取得（tokenMeter 服务不可用）')
  }
  const records = listCompactions(events, surfaceNodes)
  const active = records.filter((record) => record.active)
  if (records.length === 0) {
    lines.push('压缩记录: 0（本会话尚未被压缩；需要 DSH 原生 compaction 正常运行）')
  } else {
    lines.push(`压缩记录: ${records.length} 条，当前表面保留 ${active.length} 条`)
  }
  lines.push(`本插件进程累计: 确定性摘要 ${stats?.summaries ?? 0} 次，回退原生摘要 ${stats?.fallbacks ?? 0} 次`)
  if (stats?.last !== undefined) {
    const last = stats.last
    lines.push(`最近一次摘要: ${last.entries} 条 → ${last.targetTokens} tokens 预算（原文约 ${last.shadowTokens} tokens，${formatTime(last.at)}）`)
  }
  lines.push(`摘要参数: 比例 ${config.summaryRatio}，上限 ${config.maxSummaryTokens} tokens，最近活动 ${config.recentItems} 条`)
  lines.push(USAGE)
  return success(lines.join('\n'))
}

function expandOne(events, record, config, budget) {
  const rendered = renderCompactionOriginals(events, record.shadowedSeqs, config, budget)
  const header = `展开压缩记录 #${record.summarySeq}（${record.active ? '当前生效' : '已被后续压缩折叠'}，`
    + `原文 ${record.shadowedSeqs.length} 条 / 约 ${formatNumber(record.shadowedTokenCount)} tokens）`
  let text = `${header}\n${rendered.text.length > 0 ? rendered.text : '（该范围没有可显示的文本消息）'}`
  if (rendered.truncated) {
    text += `\n\n… 输出已截断（expandMaxChars=${config.expandMaxChars}）。可用 /lean-context expand #<seq> 查看单条原始消息。`
  }
  return text
}

function expandText({ rest, events, surfaceNodes, config }) {
  const records = listCompactions(events, surfaceNodes)
    .sort((left, right) => right.summarySeq - left.summarySeq)
  const arg = String(rest ?? '').trim()
  if (arg.startsWith('#')) {
    const seq = Number(arg.slice(1))
    if (!Number.isInteger(seq) || seq < 0) return error(`无效的序号: ${arg}\n${USAGE}`)
    const text = renderEventAt(events, seq, config)
    if (text === null) return error(`序号 #${seq} 没有可显示的文本消息。`)
    return success(text.length > config.expandMaxChars
      ? `${text.slice(0, config.expandMaxChars)}\n… 输出已截断（expandMaxChars=${config.expandMaxChars}）`
      : text)
  }
  if (records.length === 0) {
    return error('没有可展开的压缩记录。本会话尚未发生 DSH 原生压缩。')
  }
  if (arg.toLowerCase() === 'all') {
    let remaining = config.expandMaxChars
    const chunks = []
    let truncated = false
    for (const record of records) {
      if (remaining < 240) {
        truncated = true
        break
      }
      const header = `=== 压缩记录 #${record.summarySeq}（${record.active ? '当前生效' : '折叠'}，`
        + `${record.shadowedSeqs.length} 条 / 约 ${formatNumber(record.shadowedTokenCount)} tokens）===`
      const rendered = renderCompactionOriginals(events, record.shadowedSeqs, config, remaining - header.length - 2)
      const chunk = `${header}\n${rendered.text.length > 0 ? rendered.text : '（无可显示文本）'}`
      chunks.push(chunk)
      remaining -= chunk.length + 2
      if (rendered.truncated) {
        truncated = true
        break
      }
    }
    let text = chunks.join('\n\n')
    if (truncated) text += `\n\n… 输出已截断（expandMaxChars=${config.expandMaxChars}）`
    return success(text)
  }
  let record
  if (arg === '') {
    record = records.find((candidate) => candidate.active) ?? records[0]
  } else {
    const index = Number(arg)
    if (!Number.isInteger(index) || index < 1 || index > records.length) {
      return error(`无效的压缩记录编号: ${arg}（可用 1..${records.length}）\n${USAGE}`)
    }
    record = records[index - 1]
  }
  return success(expandOne(events, record, config, config.expandMaxChars))
}

function searchText({ rest, events, config }) {
  const query = String(rest ?? '').trim()
  if (query.length === 0) return error(`请提供搜索关键词。\n${USAGE}`)
  const hits = searchEvents(events, query, config)
  if (hits.length === 0) {
    return success(`未找到 "${query}"（搜索范围：本会话完整日志中的用户/助手/工具/上下文消息）。`)
  }
  const lines = [`搜索 "${query}"：命中 ${hits.length} 条（最近优先，片段 ±${config.searchSnippetChars} 字符）`]
  for (const hit of hits) lines.push(`[#${hit.seq} ${hit.label}] ${hit.snippet}`)
  lines.push('用 /lean-context expand #<seq> 查看完整原始条目。')
  return success(lines.join('\n'))
}

/**
 * Run one `/lean-context` invocation.
 * @param {object} input
 * @param {string | undefined} input.raw the raw command arguments
 * @param {any} input.session DSH session
 * @param {{ pressureTokens?: number, contextWindow?: number } | null} input.pressure
 * @param {Readonly<typeof import('./config.js').DEFAULT_CONFIG>} input.config
 * @param {{ summaries: number, fallbacks: number, last?: any }} input.stats
 * @param {string} input.version
 * @returns {{ kind: 'success' | 'error', text: string }}
 */
export function runCommand({ raw, session, pressure, config, stats, version }) {
  const input = String(raw ?? '').trim()
  if (input === '' || input.toLowerCase() === 'status') {
    const events = readEvents(session)
    return statusText({
      session,
      pressure,
      config,
      stats,
      version,
      events,
      surfaceNodes: readSurface(session),
    })
  }
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(input)
  const subcommand = match?.[1]?.toLowerCase() ?? ''
  const rest = match?.[2] ?? ''
  if (subcommand === 'help' || subcommand === '?') return success(usageText())
  if (subcommand === 'expand') {
    return expandText({
      rest,
      events: readEvents(session),
      surfaceNodes: readSurface(session),
      config,
    })
  }
  if (subcommand === 'search') {
    return searchText({ rest, events: readEvents(session), config })
  }
  return error(`未知子命令: ${subcommand}\n${USAGE}`)
}

function readEvents(session) {
  try {
    return typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
  } catch {
    return []
  }
}

function readSurface(session) {
  try {
    return Array.isArray(session?.surface?.nodes) ? session.surface.nodes : []
  } catch {
    return []
  }
}

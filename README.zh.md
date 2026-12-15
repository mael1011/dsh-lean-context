# dsh-lean-context

给 [DeepSeek Harness](https://github.com/ranxianglei/deepseek-harness)（DSH）的精简上下文插件：
用**确定性抽取式摘要**完成历史压缩，不额外调用模型、不增加主模型的思考量；同时支持在完整会话日志里搜索和还原被折叠的原始记录。

[English](README.md)

## 为什么做这个

DSH 原生压缩在折叠较早的历史时，通常会再调用一次模型来生成摘要。这会产生额外的模型调用；而某些方案为了压缩，还会把压缩工具和提示规则交给主模型，导致之后每一轮都多加思考和上下文开销。

`dsh-lean-context` 换了一条路：是否压缩、何时压缩、如何替换上下文仍然由 DSH 原生 compaction 引擎负责，但“为被折叠历史写摘要”这一次请求改由本地确定性规则生成。主模型不会多出工具、系统提示或提醒标签。

## 功能

- **只替换压缩摘要这一次请求**（`purpose === 'compaction'`）。摘要直接抽取被折叠的消息：完整保留的任务意图、`Key: value` 关键事实（按来源并列，便于跨文件记忆）、已读文件进度、文件路径、错误、最近活动、已有检查点，以及最早/最新的请求；DSH 会自动重新注入的 `runtime-context` / `skill-catalog` 不重复占用摘要预算。
- **摘要本身不调用模型、不产生思考、不消耗 token。** 摘要大小受 `summaryRatio` 和 `maxSummaryTokens` 限制，并且小于被折叠的历史。
- **原始记录仍保留在会话日志中。** 三个面向人的命令用于查看、搜索和还原，输出不会进入模型上下文：
  - `/lean-context status`：查看上下文占用、压缩记录与插件计数。
  - `/lean-context expand`：展开最近一次压缩的原始条目；也可用 `expand <n>`、`expand all`、`expand #<seq>` 查看单条。
  - `/lean-context search <关键词>`：在完整会话日志中不区分大小写搜索，包含已被折叠的内容。
- **安全回退。** 历史太小、摘要不可用，或 DSH 的压缩指令格式变化时，该次压缩自动回退到原生模型摘要。
- **不改你的模型设置。** 不注册工具、不添加系统提示，也不会降低你配置的思考强度。

## 要求与兼容性

- 需要启用 **DSH 原生压缩**（`compaction-basic` / `/compact`）。如果原生压缩被关闭，本插件没有可以替换的请求。
- **不要和 billion-context 同时启用。** billion-context 会禁用 DSH 原生压缩并走自己的压缩路径，还会注入它自己的提示和工具。请先停用或卸载 billion-context，再启用 `dsh-lean-context`。
- 基于 DSH `0.2.2-rc.5` 内部接口（`llm/stream`、`compaction-basic`）开发与测试。如果后续 DSH 改动压缩指令文案，本插件会安全回退到原生摘要，而不是写出坏检查点。
- 运行测试需要 Node.js 22+；插件本身没有 npm 依赖，也不需要构建。

## 安装

1. 在 DSH 插件管理器中停用或卸载 `billion-context`，确认 DSH 原生压缩处于启用状态。
2. 通过 DSH 插件管理器安装本仓库目录（或 GitHub 仓库）。仓库根目录就是插件包，无需构建。
3. 如果插件管理器提示重开，请重启 DSH，然后在会话中运行 `/lean-context status`。正常安装会显示上下文占用与“压缩记录”数量，而不是报错。
4. 如需自动压缩，可在 DSH 中开启自动压缩；否则手动使用 `/compact` 也可以。

## 命令

```
/lean-context status
/lean-context expand [n | all | #<seq>]
/lean-context search <关键词>
```

`status` 也可以不带参数。`expand` 不带编号时展开最近一次生效的压缩；`expand <n>` 按 1=最新计数；`expand #<seq>` 按会话日志序号查看一条原始消息（序号来自 `search` 的输出）。命令输出只显示给你，不会进入模型上下文。

## 配置

默认值见 `src/config.js`。高级用户可在插件行配置的 `config` 对象中覆盖：

```yaml
- insert:
    - id: lean-context
      name: dsh-lean-context
      config:
        summaryRatio: 0.12
        maxSummaryTokens: 2000
```

| 配置项 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- |
| `summaryRatio` | `0.12` | 0.03–0.4 | 摘要最多占用被折叠历史 token 的比例 |
| `maxSummaryTokens` | `2000` | 120–8000 | 单次摘要硬上限（估算 token） |
| `minSummaryTokens` | `80` | 40–2000 | 低于此值则回退原生摘要 |
| `minShadowTokens` | `600` | 200–100000 | 被折叠历史低于此值时交给原生模型 |
| `itemChars` | `500` | 80–4000 | 每条内容的字符上限 |
| `recentItems` | `10` | 1–40 | 摘要中最近助手/工具条目的数量 |
| `recentUserMessages` | `3` | 1–10 | 意图部分的用户/上下文条目数量 |
| `maxPaths` | `40` | 0–100 | 最多列出的文件路径数（含已读文件进度） |
| `maxFactKeys` | `24` | 0–64 | 最多保留的 `Key: value` 事实字段数 |
| `maxErrors` | `3` | 0–10 | 最多列出的错误行数 |
| `expandMaxChars` | `60000` | 1000–500000 | `/lean-context expand` 的输出字符上限 |
| `searchMaxHits` | `8` | 1–50 | 搜索最多命中条数 |
| `searchSnippetChars` | `240` | 80–1000 | 每条搜索片段的字符数 |
| `includeReasoning` | `false` | 布尔值 | 展开原文时是否包含助手思考内容 |

非法值会让插件激活失败并给出明确错误；未知键会被忽略。`minSummaryTokens` 不能大于 `maxSummaryTokens`。

## 工作原理

`index.js` 只注册一个 `llm/stream` 监听和一个命令。监听器只在请求用途为 `compaction` 且最后一条消息匹配 DSH 内置压缩指令时生效：它把被折叠的消息渲染成确定性的 Markdown 摘要（任务意图、关键事实、已读文件进度、错误、最近活动、已有检查点、文件路径），再按 DSH 正常的 `StreamChunk` 协议返回。检查点包装、上下文表面替换、加锁、重试和落盘仍由原生 compaction 负责。原始事件始终保留在会话日志中，`expand` 和 `search` 读取的就是这些记录。

设计细节与约束见 `docs/DESIGN.md`。

## 限制

- 抽取式摘要不如模型摘要语义完整。明确请求、`Key: value` 事实、已读进度、路径、错误、检查点和最近条目会被保留，但推论和自由文本细节可能丢失。原文仍可搜索和展开。
- 关键事实按“同一字段在所有来源中的取值列表”压缩，来源顺序在 `Sources:` 行中给出；字段过多或过长时仍可能被预算截断。
- 不改变压缩触发时机、工具结果裁剪方式、压缩模型或阈值，只替换摘要请求。
- 不拦截其他辅助模型调用（例如会话标题生成）。
- 状态计数是进程内的，DSH 重启后清零。
- 无法与 billion-context 等禁用原生压缩的插件同时工作。

## 开发

```sh
npm test        # node --test test/*.test.js
npm run check   # 包、清单与资源一致性检查
```

需要 Node.js 22+。测试覆盖配置校验、token/字符预算、摘要确定性与回退、日志搜索与展开、命令解析，以及插件的 `llm/stream` 与命令注册契约。

## 许可证

MIT © mael1011

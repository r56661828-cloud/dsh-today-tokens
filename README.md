# dsh-today-tokens

在 DeepSeek Harness Web GUI 侧边栏底部「⋯ 更多」（账号菜单）正上方显示今日 tokens 用量与请求次数；点击行弹出今日用量仪表盘（成功率仪表环 + 成功/失败计数）。

## 功能与位置

- 行注册到官方插槽 `sidebar.footer.action`，位于侧栏「更多」菜单正上方；弹窗注册到官方 `shell.overlay` 插槽（在宿主弹窗栈之下，不压宿主 Modal）。
- 行是一个真实 `<button>`：宽侧栏单行 `今日 1.23M tokens · 1,234 次请求`；收起态（56px rail）只显示 token 数值 + 单位 M（如 `1.23M`、`0M`），**不显示请求次数**；悬停 title 显示精确值。
- 弹窗：日期眉标 + 「今日用量仪表」标题；左列今日总消耗大数字（紧凑格式 + 精确千分位），右侧 Canvas 成功率仪表环（中心百分比 DOM 文本，成功/失败语义色随主题 token）；下方总调用/成功/失败三列；底部口径说明与更新时间（刷新失败且已有旧值时提示「数据可能不是最新」）。遮罩点击/关闭按钮/Esc 关闭（仅当本弹窗位于弹窗栈顶），焦点圈定并归还触发行；入场动画只动 opacity/transform，`prefers-reduced-motion` 全关。

## 统计口径

- 成功 = 当天 `assistant/message` 事件条数（usage 缺失也计成功，tokens 按 0）+ `compaction/summary` 中 `llmStreamCall === true` 或带 usage 对象的条数 + `session/title-llm-request` 条数。
- 失败 = 当天 `assistant/attempt` 事件条数 + `compaction/end` 且 `data.error` 非空字符串的条数。
- 请求次数 calls = 成功 + 失败（派生值）；`llm/retry` 等重试事件**不重复计**（重试流已由 assistant/attempt 体现）。
- **tokens** = 事件的 `usageTokens`（input + output + cacheRead + cacheWrite）；`reasoningTokens` 不重复相加；非有限/负值按 0；标题生成不记录 tokens（已知口径限制）。
- 所有 provider/model、所有会话（含子代理）都计入，不做归因。
- 按宿主本地日历日分桶，跨午夜显示为 0。
- **启动/激活时从当天会话日志回填全量**（tokens/success/failure 同时）：只统计 `updatedAt` 落在今天的非 blank 会话（含 `origin: 'subagent'`），跳过会话日志头部 `inheritedEventCount` 个 fork 继承事件，只按 `event.time` 属于今天的事件累加；回填完成后用快照总值**覆盖**当天旧桶（不叠加），再把回填期间到达、未被快照覆盖（`seq > 快照最大 seq` 或会话不在快照内）的实时事件补上（三项同进同退）。之后实时累加，按本地日归零。

## 存储

账本持久化在 `<DSH_HOME>/dsh-today-tokens/ledger.json`（`DSH_HOME` 未设置则为 `~/.dsh`），形状 `{ version: 3, days: { 'YYYY-MM-DD': { tokens, success, failure } } }`；旧版向下兼容：v1 数字天值 → `{tokens, success: 0, failure: 0}`，v2 `{tokens, calls}` → `{tokens, success: calls, failure: 0}`（旧 calls 只统计成功 assistant/message），新写入统一 v3 对象。临时文件 + rename 原子写，防抖约 2 秒（回填完成立即落盘），只保留最近两天，损坏文件按空账本处理。

## HTTP

`GET /api/dsh-today-tokens/today`（owner-only，`cache-control: no-store`）返回 `{ ok, date, tokens, calls, success, failure }`；首次读取会等待启动回填收尾（成功/失败/跳过都会收尾，不产生 500），客户端每 15 秒轮询并在页面重新可见时立即刷新，失败保留上次值并标记 stale。

## 限制

- 不做费用/余额、provider/model 拆分、历史图表或任何设置项。
- 只统计今天：昨天及更早的用量即使留在账本里也不展示；宿主启动时回填的是"当前本地日"的全量。
- 标题生成请求在会话日志中无 usage、无失败结果，按成功 1 次、tokens 0 计，成功率因此略微乐观。
- 成功率 = success / (success + failure)，当天无调用时显示 `—`。

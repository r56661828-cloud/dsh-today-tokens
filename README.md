# dsh-today-tokens

在 DeepSeek Harness Web GUI 侧边栏底部「⋯ 更多」（账号菜单）正上方显示今日 tokens 用量与请求次数；点击行弹出今日用量仪表盘（成功率仪表环 + 成功/失败计数 + 近 7 日柱线双轴图表与明细表）。

## 功能与位置

- 行注册到官方插槽 `sidebar.footer.action`，位于侧栏「更多」菜单正上方；弹窗注册到官方 `shell.overlay` 插槽（在宿主弹窗栈之下，不压宿主 Modal）。
- 行是一个真实 `<button>`：宽侧栏单行 `今日 1.23M tokens · 1,234 次请求`；收起态（56px rail）只显示 token 数值 + 单位 M（如 `1.23M`、`0M`），**不显示请求次数**；悬停 title 显示精确值。
- 弹窗（宽约 `min(600px, calc(100vw - 24px))`）：
  - 日期眉标 + 「今日用量仪表」标题；今日区域左右两栏：左侧主列纵排今日总消耗大数字（紧凑格式 + 精确千分位）与总调用/成功/失败三列，右侧 Canvas 成功率仪表环垂直居中（中心百分比 DOM 文本，成功/失败语义色随主题 token）；窄屏（<560px）纵向堆叠。
  - 分隔线下「近 7 日」区块：合计行（紧凑 tokens + 精确千分位 calls，title 与 aria-label 均含精确值）、右侧「查看明细/收起明细」按钮（`aria-expanded`/`aria-controls`，带旋转 chevron）；DOM 图例（色块 = Tokens（柱），线段 = 请求数（线））。
  - 近 7 日图表：单图双 Y 轴 — 柱状 = tokens（左轴），折线 + 圆点 = 请求数（右轴），横向网格线与左右刻度；窗口为今天在内的最近 7 天（旧 → 新）。X 轴日期标签的最后一天若为今天显示「今天」。悬停高亮当前天（其余柱降透明度、当前点放大、竖向参考带）并显示 tooltip（显示在图表内部顶部、按实测图表宽度钳制不溢出；精确千分位，今天带「今天」标记）；7 天全 0 时显示「近 7 日暂无数据」空态（合计与明细按钮保留）。
  - 明细表默认折叠：点按钮展开 7 行（今天在最上，倒序），列 = 日期 / Tokens / 请求 / 成功 / 失败，数字右对齐 tabular-nums；窄屏横向滚动。Canvas `aria-hidden`，精确数据由明细表提供等价访问。
  - 数据或 7 日数组未就绪时显示 loading 占位（保留头部，居中 spinner + 「正在玩命计算中...」），不渲染今日数字/7 日区块/页脚；旧宿主接口只返回今日值而无 `days` 时同样保持 loading，不会把 7 日窗口误标为全 0。
  - 底部口径说明与更新时间（刷新失败且已有旧值时提示「数据可能不是最新」）。遮罩点击/关闭按钮/Esc 关闭（仅当本弹窗位于弹窗栈顶），焦点圈定并归还触发行；入场动画只动 opacity/transform，`prefers-reduced-motion` 全关（含 spinner 与 chevron 过渡）。

## 统计口径

- 成功 = 当天 `assistant/message` 事件条数（usage 缺失也计成功，tokens 按 0）+ `compaction/summary` 中 `llmStreamCall === true` 或带 usage 对象的条数 + `session/title-llm-request` 条数。
- 失败 = 当天 `assistant/attempt` 事件条数 + `compaction/end` 且 `data.error` 非空字符串的条数。
- 请求次数 calls = 成功 + 失败（派生值）；`llm/retry` 等重试事件**不重复计**（重试流已由 assistant/attempt 体现）。
- **tokens** = 事件的 `usageTokens`（input + output + cacheRead + cacheWrite）；`reasoningTokens` 不重复相加；非有限/负值按 0；标题生成不记录 tokens（已知口径限制）。
- 所有 provider/model、所有会话（含子代理）都计入，不做归因。
- 按宿主本地日历日分桶，跨午夜显示为 0。
- **每次宿主启动都重扫最近 7 天窗口**（tokens/success/failure 同时，自愈）：只统计 `updatedAt` 落在窗口内的非 blank 会话（含 `origin: 'subagent'`），跳过会话日志头部 `inheritedEventCount` 个 fork 继承事件，按 `event.time` 的本地日分桶、只保留窗口内日期；回填完成后按天**覆盖**窗口内全部 7 个桶（无事件的天写 0，清掉旧偏差；失败则保留旧桶），再把回填期间到达、未被快照覆盖（`seq > 快照最大 seq` 或会话不在快照内）的实时事件补上（三项同进同退）。之后实时累加，按本地日归零。「自愈」的含义：账本损坏、漏记或旧版本统计口径残留，都会在下次启动被窗口重扫覆盖修正，不需要手工清理。

## 存储

账本持久化在 `<DSH_HOME>/dsh-today-tokens/ledger.json`（`DSH_HOME` 未设置则为 `~/.dsh`），形状 `{ version: 3, days: { 'YYYY-MM-DD': { tokens, success, failure } } }`；旧版向下兼容：v1 数字天值 → `{tokens, success: 0, failure: 0}`，v2 `{tokens, calls}` → `{tokens, success: calls, failure: 0}`（旧 calls 只统计成功 assistant/message），新写入统一 v3 对象。临时文件 + rename 原子写，防抖约 2 秒（回填完成立即落盘），只保留最近 8 天（覆盖 7 日窗口），损坏文件按空账本处理。

## HTTP

`GET /api/dsh-today-tokens/today`（owner-only，`cache-control: no-store`）返回 `{ ok, date, tokens, calls, success, failure, days }`；`days` 为 7 项旧 → 新数组 `[{ date, tokens, calls, success, failure }, ...]`，最后一项与顶层今日值一致。首次读取会等待启动回填收尾（成功/失败/跳过都会收尾，不产生 500），客户端每 15 秒轮询并在页面重新可见时立即刷新，失败保留上次值并标记 stale。

## 限制

- 不做费用/余额、provider/model 拆分或任何设置项。
- 图表与明细只展示最近 7 天（含今天）；更早的用量即使留在账本里也不展示。
- 标题生成请求在会话日志中无 usage、无失败结果：**算进请求数**（每次成功 1 次），但 tokens 计 0、不计失败，成功率因此略微乐观。
- 成功率 = success / (success + failure)，当天无调用时显示 `—`。
- 回填只覆盖会话日志可追溯的窗口；日志已被宿主清理的旧天按 0 处理。

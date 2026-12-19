# dsh-today-tokens

> 最简的用量统计：只展示 tokens 统计和请求次数，没有额外的功能。

这是一个**最简统计**插件：只做一件事，把本机所有会话的 tokens 用量和请求次数数清楚，常驻在侧栏，随时看一眼。

- **今天用了多少 tokens**：今日 Token 总量，以及较昨日的变化。
- **今天发起了多少次请求**：请求数、成功数、失败数，以及由它们得出的成功率。
- **最近 7 天的走势**：每天一行——tokens、输入（缓存命中 / 未命中）、缓存写入、输出、缓存命中率、请求、成功、失败、成功率，外加 7 日合计。

它刻意不做的事：不做费用或余额估算，不按 provider / model 拆分，也没有任何设置项。没有依赖，没有构建步骤，装上即用。数据全部来自本机的会话记录（启动后在后台对账最近 7 天的会话日志，之后实时累加），除了自己的账本文件不写任何东西；浏览器侧只向 DSH Web 自身请求一个只读接口，不访问任何外部地址。

在 DeepSeek Harness Web GUI 侧边栏底部「⋯ 更多」（账号菜单）正上方显示今日 tokens 用量与请求次数；点击行弹出「用量统计」弹框（今日 Token / 今日请求 / 今日成功率 / 近 7 日 Token 四张摘要卡片 + 近 7 日柱线双轴图表与每日明细表）。

## 安装

需要 DSH `^0.3.0-rc.3`（以 `package.json` 中的 `engines.dsh` 为准）。

```sh
dsh plugin --profile web add github:r56661828-cloud/dsh-today-tokens
```

也可以从 Gitee 安装：

```sh
dsh plugin --profile web add git+https://gitee.com/you-renjun/dsh-today-tokens.git
```

装完重启 `dsh web`，侧栏底部会出现「今日 tokens」一行。本包没有依赖，也没有构建步骤，不需要 `allowBuilds` 授权。

## 功能与位置

- 行注册到官方插槽 `sidebar.footer.action`，位于侧栏「更多」菜单正上方；弹窗注册到官方 `shell.overlay` 插槽（在宿主弹窗栈之下，不压宿主 Modal）。
- 行是一个真实 `<button>`：宽侧栏单行 `今日 1.23M tokens · 1,234 次请求`；收起态（56px rail）只显示 token 数值 + 单位（如 `1.23M`、`0M`），**不显示请求次数**；悬停 title 显示精确值。紧凑 tokens 在严格大于 100M 时换算为「亿」（如 `1.31亿`、`25亿`），100M 本身仍显示 `100M`，≤100M 保持原有 k/M 格式（如 `999`、`12.3k`、`500k`、`1.23M`、`50M`）；宽行与收起态 rail 均适用。
- 弹窗（基准宽 `min(1040px, calc(100vw - 32px))`，基准高按内容自适应；`max-height: calc(100vh - 32px)`，`overflow: auto`）：打开且数据就绪（含 loading→ready、切换图表/明细、数据刷新）及窗口 `resize` 时，在 `.dtt-dialog` 上用未缩放的 `scrollHeight` 与可用高度 `innerHeight - 32px` 计算统一缩放变量 `--dtt-fit`（默认 1，下限 **0.8 / 80%**；保留三位小数，固定 1px 边框造成的残余溢出最多再收紧两轮）。宽度、内边距/间距、字号、卡片、图标、图表/表格高度与 tooltip 均随 `--dtt-fit` 等比缩小（1px 边框、圆角与入场位移动画不缩）；大屏放得下时保持 1:1 不变，缩到 80% 仍超出才由弹窗自身滚动条滚动。宽度断点保留：≤860px 摘要卡片两列、≤520px 单列且窄屏内边距/字号同样乘 `--dtt-fit`。
  - 头部：蓝色小圆点眉标「本机 · 最近 7 天」、「用量统计」标题（26px）与副标题「汇总本机所有会话的模型调用与 Token 消耗，按本地自然日统计。」，右上角关闭按钮。
  - 四张摘要卡片（`repeat(4,minmax(0,1fr))`，≤860px 两列、≤520px 单列）：今日 Token（紧凑值 + 精确 tokens + 较昨日变化）、今日请求（精确值 + 成功/失败 + 较昨日请求变化）、今日成功率（成功百分比 + 成功/失败 + 近 7 日成功率）、近 7 日 Token（紧凑值 + 精确总计 + 日均紧凑值）。「较昨日」按最近 7 日数组最后两天计算，昨日无用量时显示「昨日无用量」；成功率沿用 `client.gauge.js` 的 `successRate` 计算，无请求显示 `—`，弹框不再渲染仪表环画布。卡片图标为 18px 静态内联 SVG（coins / pulse / checkCircle / calendar），分别用 business-primary（蓝）、done-primary（紫）、success-primary（绿）、warn-primary（琥珀）语义色着色，图标底色为对应 token 的 13% color-mix；卡片边框 `border-l1`、背景 `bg-layer-1`，弹框底色 `bg-base`。
  - 「近 7 日」圆角卡片（`border-l1`、16px 圆角、`bg-layer-1`、20px 内边距）：头部左侧标题/副标题随视图切换（图表视图「近 7 日趋势」+ 可按日查看/切到明细看完整数值的说明；明细视图「每日明细」+「今天在最上方 · 按本地自然日统计」），右侧在图表视图放图例（蓝块「Token（柱）」、紫线「请求（线）」）与「查看明细」按钮，明细视图隐藏图例、只保留「返回图表」按钮。视图切换按钮保留 `aria-expanded` 与 `aria-controls="dtt-week-body"`，图标为内联 SVG：图表视图显示表格图标、明细视图显示图表图标。
  - 图表视图（默认）：近 7 日图表（图例已移至卡片头部）。图表为单图双 Y 轴 — 柱状 = tokens（左轴，business-primary 蓝色），折线 + 圆点 = 请求数（右轴，done-primary 紫色），横向网格线与左右刻度；刻度按 7 天数据自适应：两轴共享 3–5 个区间（4–6 条网格线），步长取 1/2/2.5/5/10 × 10^e 且最小为 1 的整数 nice 值（10 以下不取 2.5 以避免非整数刻度），在所有候选中选顶部留白最少（`axisMax / maxValue` 之和最小）的区间数，并列取更少网格线，因此 400M tokens 的刻度值仍是 0/100M/200M/300M/400M（而非固定三分之一），左轴按紧凑格式显示为 `0` / `100M` / `2亿` / `3亿` / `4亿`（严格 >100M 才换算为「亿」）；全 0 时使用确定性的 0/1/2/3 刻度。窗口为今天在内的最近 7 天（旧 → 新）。X 轴日期标签的最后一天若为今天显示「今天」。悬停高亮当前天（其余柱降透明度、当前点放大、竖向参考带）并显示 tooltip（水平方向按实测宽度钳制在图表容器内；垂直方向保持在指针上方、可上移覆盖图表上方区域，但不越过可见弹窗顶部 + 4px 安全边距；今天带「今天」标记）。tooltip 依次显示日期、Tokens、输入·缓存未命中、输入·缓存命中、仅当天 `cacheWriteTokens > 0` 时多一行缓存写入、输出、缓存命中率（上述 token 数值统一用 `formatCompact` 紧凑显示，如 `12.3k` / `500M` / `1.31亿`，命中率格式不变），随后是一条 1px 高的主题边框色水平分隔线 `.dtt-tooltip-divider`（上下间距随 `--dtt-fit` 缩放），再显示请求、成功、失败（次数仍为精确千分位）；精确千分位 token 数值由明细表提供。`tokens > 0` 但四项明细全 0 的历史数据（v4 迁移后等待回填）不显示假 0，保留紧凑 Tokens/精确请求/成功/失败并附弱化提示「细分数据回填中」，分隔线同样位于该提示与请求区块之间；`tokens === 0` 视为真实零用量，显示 0 明细与 `—` 命中率；7 天全 0 时显示「近 7 日暂无数据」空态（图例与切换按钮保留）。每次打开弹框（含打开时仍在 loading、随后数据到达）与每次从明细视图切回图表时，柱状从底部基线向上长出、折线连同圆点从左向右扫出，约 900ms cubic ease-out（柱子与折线共用同一时间轴同时进行；网格线、刻度、日期标签与悬停参考带保持静态完整绘制）；轮询刷新、resize、主题变化沿用当前进度不重播，全 0 空态不调度动画帧。图表画布基准高 272px（CSS 变量 `--dtt-view-height = 272px × --dtt-fit`，大屏 scale=1 时仍为 272px，实际绘制按 canvas 实测尺寸）；明细表为 1 表头 + 7 天 + 1 合计行共 9 行，每行高 `calc((--dtt-view-height - 2px) / 9)`，加 2px 卡片边框后总高恒等于 `--dtt-view-height`（scale=1 时即 9 × 30px + 2px = 272px），全 0 空态也占同高盒模型，因此任意缩放下图表/明细切换（含全 0 空态与窄屏）时弹框高度保持不变。
  - 明细视图（与图表视图互斥）：点「查看明细」后图例与图表（含全 0 空态）隐藏，只显示 11 列明细表（今天在最上，倒序）与底部 `tfoot`「7 日合计」行，按钮变为「返回图表」；再点切回图表视图，表格移除。表格置于细边框圆角卡片内（窄屏保持横向滚动，`min-width: calc(900px × --dtt-fit)`；单元格左右内边距缩至 10px 并随 `--dtt-fit` 缩放，1040px 弹框 fit=1 下尽量不出现横向滚动条）；列顺序 = 日期 / Tokens / 输入·缓存未命中 / 输入·缓存命中 / 缓存写入 / 输出 / 缓存命中率 / 请求 / 成功 / 失败 / 成功率，其中缓存明细表头复用 tooltip 的 `tooltipInputMiss` / `tooltipInputHit` / `tooltipCacheWrite` / `tooltipOutput` / `tooltipCacheHitRate` 文案；表中所有 token 数值与计数均用精确千分位，缓存写入列始终显示（全 0 也显示 `0`），每行缓存命中率由当天明细按 `cacheHitRateOf(day)` 计算（分母 = input + cacheRead + cacheWrite，0 显示 `—`），每行成功率按当天成功/失败计算（无请求显示 `—`）；合计行的四项 token 明细取 7 日合计，合计命中率用合计明细计算，成功率用 7 日合计成功/失败计算。未知规则与 tooltip 一致：`tokens > 0` 且四项明细全 0 的历史行，四个明细单元格与命中率显示 `—`（合计行只要 7 天中存在任一此类未知行，四项明细合计与合计命中率也显示 `—`，避免把未知当 0 求和），`tokens === 0` 视为真实零用量，显示 0 与 `—` 命中率。表头弱化、数据行基准 30px 高（随 `--dtt-view-height` 等比缩放）、数字右对齐 tabular-nums，Tokens 列加粗为视觉锚点；今日行日期显示 `MM-DD` 并在日期后带「今天」小圆角 chip，行底色与首列 2px 内嵌主色竖条做克制强调；失败列 `> 0` 用错误色，`= 0` 弱化为 tertiary。合计行使用 `tfoot` 弱底色与加粗。加减交互不再把表格堆在图表下方。Canvas `aria-hidden`，精确数据由明细表提供等价访问；图表视图仅隐藏而不卸载，返回图表时重新测量并重绘。
  - 表格行不再驱动图表高亮/强调：行悬浮只保留纯 CSS 反馈（背景 + 首列 2px 竖条，非可点击控件、无 pointer 光标）。进入明细视图或关闭弹窗会清除图表 hover 状态、隐藏 tooltip 并停止/清空强调动画，避免返回图表时残留高亮；返回图表后图表正常重绘、尺寸正确且 hover 正常。
  - 数据或 7 日数组未就绪时显示 loading 占位（保留头部标题/副标题，居中 spinner + 「正在玩命计算中...」），不渲染摘要卡片/7 日区块/页脚；旧宿主接口只返回今日值而无 `days` 时同样保持 loading，不会把 7 日窗口误标为全 0。
  - 底部口径说明与更新时间（刷新失败且已有旧值时提示「数据可能不是最新」）。遮罩点击/关闭按钮/Esc 关闭（仅当本弹窗位于弹窗栈顶），焦点圈定并归还触发行；入场动画只动 opacity/transform，`prefers-reduced-motion` 全关（含 spinner 动画、tooltip 与表格行过渡；近 7 日图表绘制动画直接显示最终状态、不调度帧）。

## 统计口径

- 成功 = 当天 `assistant/message` 事件条数（usage 缺失也计成功，tokens 按 0）+ `compaction/summary` 中 `llmStreamCall === true` 或带 usage 对象的条数 + `session/title-llm-request` 条数。
- 失败 = 当天 `assistant/attempt` 事件条数 + `compaction/end` 且 `data.error` 非空字符串的条数。
- 请求次数 calls = 成功 + 失败（派生值）；`llm/retry` 等重试事件**不重复计**（重试流已由 assistant/attempt 体现）。
- **tokens** = 事件的 `usageTokens` = 四项互斥计数之和：`inputTokens`（未缓存输入）+ `cacheReadTokens`（缓存命中输入）+ `cacheWriteTokens`（缓存写入输入）+ `outputTokens`（输出）；`reasoningTokens` 已包含在 output 内，绝不重复相加；非有限/负值按 0；标题生成不记录 tokens（已知口径限制）。
- 账本按日额外保存上述四项明细，`tokens` 为四项之和；历史旧数据可能只有 `tokens`、明细全 0。**缓存命中率** = `cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)`（分母不含 output）；分母为 0 显示 `—`，百分比与成功率一致按一位小数去尾零（如 `95%`、`99.2%`）。
- 回填未知规则：某天 `tokens > 0` 但四项明细全 0 时视为历史旧数据（v4 迁移后等待全量重建），tooltip 不显示假 0，仅提示「细分数据回填中」，明细表对应四个明细列与命中率显示 `—`，且 7 日合计明细/命中率在存在未知天时也显示 `—`；`tokens === 0` 视为真实零用量，显示 0 明细与 `—` 命中率。
- 所有 provider/model、所有会话（含子代理）都计入，不做归因。
- 按宿主本地日历日分桶，跨午夜显示为 0。
- 显示与保留窗口统一为 `RECENT_DAYS = 7`：只保留 `[今天-6, 今天]` 的真实日历日（非法/未来日期键丢弃），事件按 `event.time` 的宿主本地日入桶。
- **按会话分区的持久化增量物化视图 + 后台对账**：账本保存每个会话自己的 day 分区（跳过日志头部 `inheritedEventCount` 个 fork 继承事件，只保留窗口内日期；每天为 `{ tokens, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, success, failure }`），`days` 总汇总不落盘、由所有 session 分区（以及过渡期可选的 `legacyDays`）按字段求和维护；账本只是会话日志的可重建投影。
- 启动后后台**单飞**（不并发）执行对账：
  - 已初始化（有效 v5）时只做**增量对账**：窗口内 `updatedAt` 未变的非 blank 会话直接跳过，不调用 `listEvents`/`readSession`；`updatedAt` 变化时，若可选服务 `sessionQuery.listEvents` 可用且元数据显示没有新的可能计数事件类型（`assistant/message`、`assistant/attempt`、`compaction/summary`、`compaction/end`、`session/title-llm-request` 均保守视为可能计数，compaction 事件不因缺少 data 而忽略），并且没有截断/重写迹象（元数据最大 seq 不小于条目 maxSeq），只更新该会话的 `updatedAt`/`maxSeq`，不改变金额；否则读取完整 `readSession` 快照。`listEvents` 不可用或抛错时退回完整快照；没有可信快照条目的会话（如仅由实时事件创建）不走捷径。
  - 读取成功时按会话原子替换旧分区：日汇总先减旧分区再加新分区，更新 `updatedAt`/`maxSeq`。失败或快照非法时保留该会话旧分区与旧元数据，不影响其它会话，并在当前 pass 结束后按受控指数退避后台重试（可配置短延迟/有限次数，定时器 unref，dispose 清理）。
  - `updatedAt` 在窗口内的候选会话（含子代理）；`concurrency = 3` worker pool，读取间检查 AbortSignal。
- **全量重建**只在这些情况发生：全新安装、v5 文件损坏无法解析、或从 v1/v2/v3/v4 迁移。旧格式 v1/v2/v3 的按天汇总迁移到 `legacyDays`（保留原迁移语义：v1 数字天值按 tokens；v2 `{tokens, calls}` 的 calls 计成功；v3 对象按字段）并立即服务旧数据；v4 文档把会话分区日汇总与 `legacyDays` 折算为按天总量放入 `legacyDays`（明细为 0）并返回 legacy 模式，立即服务旧总量不丢数据，同时后台做一次全量重建从最近 7 天会话日志恢复带明细的分区。全量重建只有**全部候选会话读取成功**才用新 `sessions` 替换并清空 `legacyDays`（期间不会把新 sessions 与 legacy 叠加造成双计），失败则保留 `legacyDays` + 期间实时事件并安排重试。全新安装/损坏文件视为未初始化，后台全量重建，即使部分失败或服务缺失重试耗尽，本次流程结束也会置为已初始化：成功的会话分区先可用，失败会话下次增量/重试补读。
- 实时 `session/event` 仍按上述口径折算；未初始化或对账 pass 进行期间进入 pending 队列，pass 结束后合并：仅当该会话本次采用了快照且事件 `seq <= 快照 maxSeq` 时跳过，否则全部应用（含创建新会话分区、无 sessionId 的 `synthetic:live` 保底分区；`seq` 为 null/无效不丢弃）。非对账期间直接按 `(sessionId, seq)` 幂等更新会话分区与日汇总（重复/旧 seq 跳过），防抖落盘。聚合不变量始终成立：`days = legacyDays + Σ sessions[*].days`。
- 保留期相对今天裁剪：会话条目没有窗口内 days 且 `updatedAt` 不在窗口内会被清理；`updatedAt` 在窗口内但暂无 days 的条目保留，便于下次对账跳过读取。

## 存储

账本持久化在 `<DSH_HOME>/dsh-today-tokens/ledger.json`（`DSH_HOME` 未设置则为 `~/.dsh`），文档版本 **5**：

```json
{
  "version": 5,
  "sessions": {
    "<sessionId>": {
      "updatedAt": 1790000000000,
      "maxSeq": 12,
      "days": { "YYYY-MM-DD": { "tokens": 0, "inputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0, "outputTokens": 0, "success": 0, "failure": 0 } }
    }
  },
  "legacyDays": { "YYYY-MM-DD": { "tokens": 0, "inputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0, "outputTokens": 0, "success": 0, "failure": 0 } }
}
```

- `days` 总汇总不写入文件，加载时校验并重建聚合；`legacyDays` 仅在存在时写入（v1-v4 迁移过渡期，等待全量重建恢复明细）。
- 旧版向下兼容：v1/v2/v3 迁移到 `legacyDays`；v4 的会话日汇总与 `legacyDays` 折算为按天总量放入 `legacyDays`（明细 0），两者都立即服务并后台全量重建；v5 可直接增量对账；v5 损坏无法解析按未初始化处理，后台全量重建。
- 临时文件 + rename 原子写，防抖约 2 秒（对账 pass 完成/初始化完成立即落盘），读写/解析失败只 `warn` 不抛错；dispose 时 abort 在途对账、清理防抖/重试/就绪超时/服务等待定时器、合并 pending 实时事件并落盘，幂等安全。

## HTTP

`GET /api/dsh-today-tokens/today`（owner-only，`cache-control: no-store`）返回 `{ ok, date, tokens, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, calls, success, failure, days }`；`days` 恒为 7 项旧 → 新数组 `[{ date, tokens, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, calls, success, failure }, ...]`，缺失补零，末项与顶层今日值一致。store 的 `snapshotToday()` 每次只读取一次本地日期，从同一内存聚合快照生成 `date`、今日值与 7 日数组。

路由行为：账本已初始化时立即返回内存快照，**绝不等待**已初始化状态下的后台增量对账；仅全新安装/损坏无旧数据（未初始化）时等待初始就绪（保留安全超时），若超时仍未初始化则返回 `503 { ok: false, error: 'initializing' }`（客户端保持 loading）。初始化流程无论成功/失败/服务缺失重试耗尽，完成时都会置为已初始化，避免永久挂起。客户端每 15 秒轮询并在页面重新可见时立即刷新，失败保留上次值并标记 stale。

## 限制

- 不做费用/余额、provider/model 拆分或任何设置项。
- 图表与明细只展示最近 7 天（含今天）；账本按相对今天的 7 天窗口裁剪，更早的用量不保留。
- 标题生成请求在会话日志中无 usage、无失败结果：**算进请求数**（每次成功 1 次），但 tokens 计 0、不计失败，成功率因此略微乐观。
- 成功率 = success / (success + failure)，当天无调用时显示 `—`；缓存命中率 = cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)，分母为 0 显示 `—`。
- 对账只覆盖会话日志可追溯的窗口；日志已被宿主清理的旧天按 0 处理。legacyDays 全量重建必须所有候选读取成功才替换，失败期间旧数据与实时事件并存，待重试成功后收敛。
- 无 sessionId 的实时事件无法从会话日志重建，保存在 `synthetic:live` 分区并在全量重建后继续保留。

## 许可证

[MIT](./LICENSE)

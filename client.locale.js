/**
 * The zh/en dictionaries of the today-tokens bundle: the sidebar row's
 * templates and the dashboard modal's texts live here so the entry stays a
 * thin loader. Every modal string rides the shell's `t` with `{var}` slots.
 *
 * Chunk `client.locale.js`.
 * @module dsh-today-tokens/client.locale
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.locale.js',
  factory() {
    const ZH = Object.freeze({
      // sidebar row
      'label': '今日 tokens',
      'wide': '今日 {v} tokens · {c} 次请求',
      'title': '今日 {e} tokens · {c} 次请求',
      // dashboard modal
      'eyebrow': '本机 · 最近 7 天',
      'modalTitle': '用量统计',
      'modalSubtitle': '汇总本机所有会话的模型调用与 Token 消耗，按本地自然日统计。',
      'close': '关闭',
      'scope': '口径：主对话与 LLM 压缩摘要计 tokens；标题生成计为 1 次成功请求，但不计 tokens、无失败记录；重试尝试计为失败，重试事件不重复计。',
      'updatedAt': '更新于 {time}',
      'stale': '数据可能不是最新',
      // loading placeholder (before the first snapshot lands)
      'loading': '正在玩命计算中...',
      // summary cards
      'cardTodayTokens': '今日 Token',
      'cardTodayCalls': '今日请求',
      'cardSuccessRate': '今日成功率',
      'cardWeekTokens': '近 7 日 Token',
      'cardExactTokens': '{value} tokens',
      'cardOutcome': '成功 {success} · 失败 {failure}',
      'cardWeekRate': '近 7 日 {rate}',
      'cardWeekExact': '共 {value} tokens',
      'cardAvgPerDay': '日均 {value} tokens',
      'vsYesterday': '较昨日 {delta}',
      'noYesterday': '昨日无用量',
      // near-7-days section
      'trendTitle': '近 7 日趋势',
      'trendSubtitle': 'Token 与请求次数按日汇总。悬停图表可查看单日详情，切到明细可看完整数值。',
      'tableTitle': '每日明细',
      'tableSubtitle': '今天在最上方 · 按本地自然日统计',
      'detailsShow': '查看明细',
      'detailsBack': '返回图表',
      'legendTokens': 'Token（柱）',
      'legendCalls': '请求（线）',
      'weekEmpty': '近 7 日暂无数据',
      'colDate': '日期',
      'colTokens': 'Tokens',
      'colCalls': '请求',
      'colSuccess': '成功',
      'colFailure': '失败',
      'colRate': '成功率',
      'tableTotal': '7 日合计',
      'todayDate': '今天 {d}',
      'todayMark': '今天',
      // hover tooltip token breakdown
      'tooltipInputMiss': '输入·缓存未命中',
      'tooltipInputHit': '输入·缓存命中',
      'tooltipCacheWrite': '缓存写入',
      'tooltipOutput': '输出',
      'tooltipCacheHitRate': '缓存命中率',
      'tooltipBackfilling': '细分数据回填中',
    })

    const EN = Object.freeze({
      // sidebar row
      'label': 'Today tokens',
      'wide': 'Today {v} tokens · {c} requests',
      'title': 'Today {e} tokens · {c} requests',
      // dashboard modal
      'eyebrow': 'Local · last 7 days',
      'modalTitle': 'Usage stats',
      'modalSubtitle': 'Model calls and token usage across every local session, grouped by local calendar day.',
      'close': 'Close',
      'scope': 'Counting: main conversation and LLM compaction summaries count tokens; title generation counts as one successful request but adds no tokens and has no failure record; retry attempts count as failures without double counting retry events.',
      'updatedAt': 'Updated {time}',
      'stale': 'Data may be out of date',
      // loading placeholder (before the first snapshot lands)
      'loading': 'Crunching the numbers...',
      // summary cards
      'cardTodayTokens': 'Tokens today',
      'cardTodayCalls': 'Requests today',
      'cardSuccessRate': 'Success rate today',
      'cardWeekTokens': 'Tokens in 7 days',
      'cardExactTokens': '{value} tokens',
      'cardOutcome': 'Succeeded {success} · failed {failure}',
      'cardWeekRate': '7-day rate {rate}',
      'cardWeekExact': '{value} tokens total',
      'cardAvgPerDay': 'Daily average {value} tokens',
      'vsYesterday': '{delta} vs yesterday',
      'noYesterday': 'No usage yesterday',
      // near-7-days section
      'trendTitle': '7-day trend',
      'trendSubtitle': 'Tokens and requests by day. Hover the chart to inspect a day; switch to details for exact values.',
      'tableTitle': 'Daily breakdown',
      'tableSubtitle': 'Today first · grouped by local calendar day',
      'detailsShow': 'View details',
      'detailsBack': 'Back to chart',
      'legendTokens': 'Tokens (bars)',
      'legendCalls': 'Requests (line)',
      'weekEmpty': 'No data in the last 7 days',
      'colDate': 'Date',
      'colTokens': 'Tokens',
      'colCalls': 'Requests',
      'colSuccess': 'Succeeded',
      'colFailure': 'Failed',
      'colRate': 'Success rate',
      'tableTotal': '7-day total',
      'todayDate': 'Today {d}',
      'todayMark': 'Today',
      // hover tooltip token breakdown
      'tooltipInputMiss': 'Input · cache miss',
      'tooltipInputHit': 'Input · cache hit',
      'tooltipCacheWrite': 'Cache write',
      'tooltipOutput': 'Output',
      'tooltipCacheHitRate': 'Cache hit rate',
      'tooltipBackfilling': 'Backfilling breakdown',
    })

    return { ZH, EN }
  },
})

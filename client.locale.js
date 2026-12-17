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
      'eyebrow': '今日 · {d}',
      'modalTitle': '今日用量仪表',
      'close': '关闭',
      'successRate': '成功率',
      'totalCalls': '总调用',
      'successLabel': '成功',
      'failureLabel': '失败',
      'scope': '口径：主对话与 LLM 压缩摘要计 tokens；标题生成计为 1 次成功请求，但不计 tokens、无失败记录；重试尝试计为失败，重试事件不重复计。',
      'sectionTokens': '消耗 tokens 数',
      'sectionCalls': '调用次数',
      'updatedAt': '更新于 {time}',
      'stale': '数据可能不是最新',
      'tokensUnit': 'tokens',
      // loading placeholder (before the first snapshot lands)
      'loading': '正在玩命计算中...',
      // near-7-days section
      'weekTitle': '近 7 日',
      'weekTotal': '合计 {v} tokens · {c} 次请求',
      'weekTotalTitle': '近 7 日合计 {e} tokens · {c} 次请求',
      'detailsShow': '查看明细',
      'detailsBack': '返回图表',
      'legendTokens': 'Tokens（柱）',
      'legendCalls': '请求数（线）',
      'weekEmpty': '近 7 日暂无数据',
      'colDate': '日期',
      'colTokens': 'Tokens',
      'colCalls': '请求',
      'colSuccess': '成功',
      'colFailure': '失败',
      'todayDate': '今天 {d}',
      'todayMark': '今天',
    })

    const EN = Object.freeze({
      // sidebar row
      'label': 'Today tokens',
      'wide': 'Today {v} tokens · {c} requests',
      'title': 'Today {e} tokens · {c} requests',
      // dashboard modal
      'eyebrow': 'TODAY · {d}',
      'modalTitle': 'Today usage dashboard',
      'close': 'Close',
      'successRate': 'Success rate',
      'totalCalls': 'Total calls',
      'successLabel': 'Succeeded',
      'failureLabel': 'Failed',
      'scope': 'Counting: main conversation and LLM compaction summaries count tokens; title generation counts as one successful request but adds no tokens and has no failure record; retry attempts count as failures without double counting retry events.',
      'sectionTokens': 'Tokens consumed',
      'sectionCalls': 'Calls',
      'updatedAt': 'Updated {time}',
      'stale': 'Data may be out of date',
      'tokensUnit': 'tokens',
      // loading placeholder (before the first snapshot lands)
      'loading': 'Crunching the numbers...',
      // near-7-days section
      'weekTitle': 'Last 7 days',
      'weekTotal': 'Total {v} tokens · {c} requests',
      'weekTotalTitle': '7-day total {e} tokens · {c} requests',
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
      'todayDate': 'Today {d}',
      'todayMark': 'Today',
    })

    return { ZH, EN }
  },
})

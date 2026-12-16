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
      'scope': '统计主对话、标题生成、压缩摘要与重试；标题生成不记录 tokens。',
      'sectionTokens': '消耗 tokens 数',
      'sectionCalls': '调用次数',
      'updatedAt': '更新于 {time}',
      'stale': '数据可能不是最新',
      'noData': '暂无数据',
      'tokensUnit': 'tokens',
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
      'scope': 'Counts main conversation, title generation, compaction summaries and retries; title generation records no tokens.',
      'sectionTokens': 'Tokens consumed',
      'sectionCalls': 'Calls',
      'updatedAt': 'Updated {time}',
      'stale': 'Data may be out of date',
      'noData': 'No data yet',
      'tokensUnit': 'tokens',
    })

    return { ZH, EN }
  },
})

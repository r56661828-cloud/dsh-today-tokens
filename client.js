/**
 * Today tokens — client entry.
 *
 * The browser half is split across package-local chunks, all plain
 * JavaScript with no build step. DSH's client module system serves any
 * `client.<name>.js` beside this entry through an on-demand, revisioned
 * route and lets a factory pull it with `require.async('./client.<name>.js')`;
 * each chunk registers itself into the same module table with a `chunk`
 * field and returns its exports from the factory.
 *
 * The entry factory MUST stay synchronous — the module system uses a
 * factory's return value as the module exports with no await, so an async
 * factory would leave a Promise where the plugin surface belongs. The
 * chunks load inside `apply`, which may await.
 *
 * Chunk responsibilities:
 *   client.locale.js  — the zh/en dictionaries (row + modal).
 *   client.format.js  — pure formatting: numbers, clocks (no React, no DOM).
 *   client.store.js   — the polling data store and the modal open store.
 *   client.gauge.js   — the canvas gauge drawing (pure context calls).
 *   client.chart.js   — the near-7-days bar/line chart (pure context calls).
 *   client.css.js     — the stylesheet as one template literal.
 *   client.view.js    — the sidebar row button: wide line, collapsed rail.
 *   client.modal.js   — the dashboard dialog on `shell.overlay`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  factory(require) {
    /** Locale namespace owned by this plugin. */
    const NS = 'dsh-today-tokens'
    /** The official slot right above the sidebar account menu. */
    const SLOT = 'sidebar.footer.action'
    /** The official overlay layer slot, below the host's own modal stack. */
    const OVERLAY_SLOT = 'shell.overlay'
    /** Row order inside the footer action slot. */
    const SLOT_ORDER = 40
    /** Order inside the overlay layer. */
    const OVERLAY_ORDER = 60

    const React = require('react')

    // Shared environment for the chunk factories, published before any
    // chunk materializes and read back by each factory.
    const env = { React }
    window.__DSH_TT_ENV__ = env

    return {
      inject: ['slots', 'locale'],
      async apply(ctx) {
        const t = ctx.locale.bind(NS)

        const [locale, format, storeModule, cssModule, viewModule, modalModule, gaugeModule, chartModule] = await Promise.all([
          require.async('./client.locale.js'),
          require.async('./client.format.js'),
          require.async('./client.store.js'),
          require.async('./client.css.js'),
          require.async('./client.view.js'),
          require.async('./client.modal.js'),
          require.async('./client.gauge.js'),
          require.async('./client.chart.js'),
        ])

        ctx.effect(() => {
          let dispose
          try {
            dispose = ctx.locale.register(NS, { zh: locale.ZH, en: locale.EN })
          } catch (error) {
            console.warn('[dsh-today-tokens] dictionary registration failed', error)
            dispose = () => {}
          }
          return () => {
            try {
              dispose()
            } catch (error) {
              console.warn('[dsh-today-tokens] failed to release the dictionary', error)
            }
          }
        }, 'dsh-today-tokens: dictionaries')

        const store = storeModule.createTodayTokensStore({})
        const openStore = storeModule.createOpenStore()
        ctx.effect(() => {
          store.start()
          return () => store.stop()
        }, 'dsh-today-tokens: polling')

        const viewDeps = { React, store, openStore, format, css: cssModule.CSS, t }

        ctx.effect(() => {
          let dispose
          try {
            dispose = ctx.slots.inject(SLOT, () => ctx.slots.register({
              name: SLOT,
              id: NS,
              order: SLOT_ORDER,
              locale: NS,
              label: () => t('label'),
            }, viewModule.createComponent(viewDeps)))
          } catch (error) {
            console.warn('[dsh-today-tokens] slot registration failed', error)
            dispose = () => {}
          }
          return () => {
            try {
              dispose()
            } catch (error) {
              console.warn('[dsh-today-tokens] failed to release the slot', error)
            }
          }
        }, 'dsh-today-tokens: slot')

        ctx.effect(() => {
          let dispose
          try {
            dispose = ctx.slots.inject(OVERLAY_SLOT, () => ctx.slots.register({
              name: OVERLAY_SLOT,
              id: NS,
              order: OVERLAY_ORDER,
            }, modalModule.createModalComponent({
              React,
              store,
              openStore,
              format,
              css: cssModule.CSS,
              t,
              gauge: gaugeModule,
              chart: chartModule,
            })))
          } catch (error) {
            console.warn('[dsh-today-tokens] overlay slot registration failed', error)
            dispose = () => {}
          }
          return () => {
            try {
              dispose()
            } catch (error) {
              console.warn('[dsh-today-tokens] failed to release the overlay slot', error)
            }
          }
        }, 'dsh-today-tokens: overlay slot')
      },
    }
  },
})

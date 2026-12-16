/**
 * The stylesheet of the today-tokens bundle as one template literal,
 * rendered inside the row and the modal and removed with them. Colors ride
 * the shell's theme tokens (every value carries a fallback), so light/dark
 * follow the app without any plugin-side logic.
 *
 * Chunk `client.css.js`.
 * @module dsh-today-tokens/client.css
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.css.js',
  factory() {
    const CSS = [
      // The geometry of the sidebar's own `.panelRow` menu items: 32px rows,
      // 9px inner padding, a transparent 3px inline border where a selected
      // menu item shows its accent, and the shell's medium radius.
      '.dtt-root{box-sizing:border-box;min-height:32px;width:100%;min-width:0;padding:5px 9px;margin:0 0 2px;',
      'border-inline:3px solid transparent;border-radius:var(--dsw-radius-md,8px);display:flex;align-items:center;gap:6px;',
      'font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      // The row is a real button: reset the UA chrome but keep the menu
      // row's 3px transparent inline border, or the text shifts 3px.
      '.dtt-root{appearance:none;background:none;border:0;border-inline:3px solid transparent;text-align:start;cursor:pointer;}',
      '.dtt-root:focus{outline:none;}',
      '.dtt-root:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary));}',
      '.dtt-root:active{transform:translateY(0.5px);}',
      '.dtt-icon{width:16px;height:16px;flex:none;display:block;}',
      '.dtt-value{font-variant-numeric:tabular-nums;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      // Collapsed rail: the menu-item rail cell, value only, centered.
      '.dtt-rail{box-sizing:border-box;padding:0;margin:0;width:36px;height:36px;justify-content:center;gap:0;',
      'border-radius:var(--dsw-radius-md,8px);font-size:11px;color:var(--dsw-alias-label-primary);overflow:visible;}',
      '.dtt-rail .dtt-value{overflow:visible;text-overflow:clip;}',
      // Hover feedback like the other menu items, only for real pointers.
      // The rail inherits it through `.dtt-root:hover` and only the
      // background changes, so the 36px cell never shifts.
      '@media (hover:hover){.dtt-root:hover{background-color:var(--dsw-alias-interactive-bg-hover);}}',

      // The dashboard modal: the host parks `shell.overlay` children inside
      // the app frame's overlay layer (z-index 20, pointer events on
      // children) — never above the host's own modal stack.
      '.dtt-overlay{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:12px;pointer-events:auto;',
      'background:var(--dsw-alias-bg-mask-1,rgba(15,18,25,0.45));backdrop-filter:var(--dsw-mask-blur,blur(8px));-webkit-backdrop-filter:var(--dsw-mask-blur,blur(8px));}',
      '.dtt-dialog{box-sizing:border-box;width:min(440px,calc(100vw - 24px));max-height:calc(100vh - 48px);overflow:auto;',
      'border-radius:var(--dsw-radius-lg,16px);padding:20px;display:flex;flex-direction:column;gap:16px;',
      'background:var(--dsw-alias-bg-layer-2,#1b1b1c);color:var(--dsw-alias-label-primary);',
      'box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,0.2));}',
      '.dtt-modal-head{display:flex;align-items:flex-start;gap:8px;}',
      '.dtt-modal-heading{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px;}',
      '.dtt-eyebrow{font-size:11px;line-height:16px;letter-spacing:0.08em;text-transform:uppercase;',
      'color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}',
      '.dtt-modal-title{margin:0;font-size:16px;line-height:24px;font-weight:600;',
      'color:var(--dsw-alias-label-primary);}',
      '.dtt-close{flex:none;appearance:none;background:none;border:none;cursor:pointer;width:28px;height:28px;',
      'border-radius:var(--dsw-radius-md,8px);display:flex;align-items:center;justify-content:center;',
      'color:var(--dsw-alias-label-secondary);}',
      '.dtt-close-icon{width:16px;height:16px;flex:none;display:block;}',
      '@media (hover:hover){.dtt-close:hover{background-color:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}}',
      '.dtt-close:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary));}',
      // Asymmetric two-column main area: token hero left, gauge ring right.
      '.dtt-modal-main{display:flex;align-items:center;gap:16px;}',
      '.dtt-hero{flex:1 1 55%;min-width:0;display:flex;flex-direction:column;gap:4px;}',
      '.dtt-hero-num{font-size:56px;line-height:1.05;font-weight:600;font-variant-numeric:tabular-nums;',
      'color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dtt-hero-exact{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}',
      '.dtt-gauge{flex:none;position:relative;width:132px;height:132px;display:flex;align-items:center;justify-content:center;}',
      '.dtt-gauge-canvas{width:132px;height:132px;display:block;}',
      '.dtt-gauge-center{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;',
      'font-size:18px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);pointer-events:none;}',
      '.dtt-gauge-label{position:absolute;left:0;right:0;top:calc(50% + 22px);text-align:center;',
      'font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);pointer-events:none;}',
      // Three call counters under the main area, hairline separated.
      '.dtt-metrics{width:100%;display:flex;align-items:stretch;}',
      '.dtt-metric{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:2px;padding:0 12px;',
      'border-inline-start:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,0.25));}',
      '.dtt-metric:first-child{border-inline-start:none;padding-inline-start:0;}',
      '.dtt-metric-label{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);}',
      '.dtt-metric-value{font-size:20px;line-height:26px;font-weight:600;font-variant-numeric:tabular-nums;',
      'color:var(--dsw-alias-label-primary);}',
      // Failures carry a text marker too, not only color.
      '.dtt-metric-failure .dtt-metric-value{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-primary));}',
      '.dtt-empty{width:100%;text-align:center;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);padding:12px 0;}',
      '.dtt-section-label{font-size:12px;line-height:18px;font-weight:500;letter-spacing:0.02em;',
      'color:var(--dsw-alias-label-secondary);}',
      '.dtt-calls-section{width:100%;display:flex;flex-direction:column;gap:6px;}',
      '.dtt-modal-foot{display:flex;flex-direction:column;gap:4px;}',
      '.dtt-scope{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);}',
      '.dtt-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;',
      'font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}',
      '.dtt-stale{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-label-secondary));}',
      // Entrance: opacity/transform only, five staggered steps, reduced
      // motion switches all of it off.
      '@keyframes dtt-rise-in{from{opacity:0;transform:translateY(6px);}to{opacity:1;transform:translateY(0);}}',
      '.dtt-rise{animation:dtt-rise-in 240ms ease-out both;}',
      '.dtt-d0{animation-delay:0ms;}',
      '.dtt-d1{animation-delay:70ms;}',
      '.dtt-d2{animation-delay:140ms;}',
      '.dtt-d3{animation-delay:210ms;}',
      '.dtt-d5{animation-delay:350ms;}',
      '@media (max-width:767px){.dtt-modal-main{flex-direction:column;align-items:stretch;}.dtt-hero{flex-basis:auto;}}',
      '@media (min-width:768px) and (max-width:1439px){.dtt-dialog{width:min(440px,calc(100vw - 24px));}}',
      '@media (prefers-reduced-motion:reduce){.dtt-rise{animation:none;}}',
    ].join('')
    return { CSS }
  },
})

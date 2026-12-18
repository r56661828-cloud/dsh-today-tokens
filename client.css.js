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
      '.dtt-dialog{box-sizing:border-box;--dtt-fit:1;--dtt-view-height:calc(272px * var(--dtt-fit, 1));',
      'width:calc(min(1040px,calc(100vw - 32px)) * var(--dtt-fit, 1));max-height:calc(100vh - 32px);overflow:auto;',
      'border-radius:var(--dsw-radius-lg,16px);padding:calc(24px * var(--dtt-fit, 1));display:flex;flex-direction:column;gap:calc(16px * var(--dtt-fit, 1));',
      'background:var(--dsw-alias-bg-base,#141416);color:var(--dsw-alias-label-primary);',
      'box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,0.2));}',
      '.dtt-modal-head{display:flex;align-items:flex-start;gap:calc(12px * var(--dtt-fit, 1));}',
      '.dtt-modal-heading{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:calc(4px * var(--dtt-fit, 1));}',
      '.dtt-eyebrow{display:inline-flex;align-items:center;gap:calc(6px * var(--dtt-fit, 1));font-size:calc(11px * var(--dtt-fit, 1));line-height:calc(16px * var(--dtt-fit, 1));letter-spacing:0.08em;text-transform:uppercase;',
      'color:var(--dsw-alias-label-tertiary);font-weight:600;font-variant-numeric:tabular-nums;}',
      '.dtt-eyebrow::before{content:"";width:calc(6px * var(--dtt-fit, 1));height:calc(6px * var(--dtt-fit, 1));flex:none;border-radius:50%;background:var(--dsw-alias-state-business-primary,#3b82f6);}',
      '.dtt-modal-title{margin:0;font-size:calc(26px * var(--dtt-fit, 1));line-height:1.2;font-weight:650;letter-spacing:-0.02em;',
      'color:var(--dsw-alias-label-primary);}',
      '.dtt-modal-subtitle{margin:0;max-width:calc(620px * var(--dtt-fit, 1));font-size:calc(13.5px * var(--dtt-fit, 1));line-height:1.6;color:var(--dsw-alias-label-secondary);}',
      '.dtt-close{flex:none;appearance:none;background:none;border:none;cursor:pointer;width:calc(28px * var(--dtt-fit, 1));height:calc(28px * var(--dtt-fit, 1));',
      'border-radius:var(--dsw-radius-md,8px);display:flex;align-items:center;justify-content:center;',
      'color:var(--dsw-alias-label-secondary);}',
      '.dtt-close-icon{width:calc(16px * var(--dtt-fit, 1));height:calc(16px * var(--dtt-fit, 1));flex:none;display:block;}',
      '@media (hover:hover){.dtt-close:hover{background-color:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}}',
      '.dtt-close:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary));}',
      // Loading placeholder: the header stays, the body becomes one centered
      // spinner + text block; no numbers, no chart, no footer.
      '.dtt-loading{width:100%;min-height:calc(260px * var(--dtt-fit, 1));display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(12px * var(--dtt-fit, 1));}',
      '.dtt-spinner{width:calc(24px * var(--dtt-fit, 1));height:calc(24px * var(--dtt-fit, 1));flex:none;display:block;border-radius:50%;corner-shape:round;',
      'border:2px solid var(--dsw-alias-border-l2,rgba(128,128,128,0.25));border-top-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary));',
      'animation:dtt-spin 900ms linear infinite;}',
      '@keyframes dtt-spin{to{transform:rotate(360deg);}}',
      '.dtt-loading-text{font-size:calc(13px * var(--dtt-fit, 1));line-height:calc(20px * var(--dtt-fit, 1));color:var(--dsw-alias-label-tertiary);}',
      // Summary cards: four equal columns under the header, each card a
      // rounded theme-token surface with a semantic-tinted icon block.
      '.dtt-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:calc(14px * var(--dtt-fit, 1));}',
      '.dtt-stat{position:relative;min-width:0;padding:calc(17px * var(--dtt-fit, 1)) calc(18px * var(--dtt-fit, 1)) calc(16px * var(--dtt-fit, 1));border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,0.25));',
      'border-radius:16px;background:var(--dsw-alias-bg-layer-1,#1b1b1c);}',
      '.dtt-stat-head{display:flex;align-items:center;justify-content:space-between;gap:calc(10px * var(--dtt-fit, 1));margin-bottom:calc(13px * var(--dtt-fit, 1));}',
      '.dtt-stat-label{color:var(--dsw-alias-label-secondary);font-size:calc(12.5px * var(--dtt-fit, 1));font-weight:550;line-height:1.35;}',
      '.dtt-stat-icon{display:inline-flex;align-items:center;justify-content:center;flex:0 0 calc(32px * var(--dtt-fit, 1));width:calc(32px * var(--dtt-fit, 1));height:calc(32px * var(--dtt-fit, 1));border-radius:10px;',
      'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,0.12));color:var(--dsw-alias-label-secondary);}',
      '.dtt-stat-icon svg{width:calc(18px * var(--dtt-fit, 1));height:calc(18px * var(--dtt-fit, 1));}',
      '.dtt-tone-tokens .dtt-stat-icon{color:var(--dsw-alias-state-business-primary,#3b82f6);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 13%,transparent);}',
      '.dtt-tone-calls .dtt-stat-icon{color:var(--dsw-alias-state-done-primary,#7c3aed);background:color-mix(in srgb,var(--dsw-alias-state-done-primary,#7c3aed) 13%,transparent);}',
      '.dtt-tone-success .dtt-stat-icon{color:var(--dsw-alias-state-success-primary,#12c48b);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12c48b) 13%,transparent);}',
      '.dtt-tone-week .dtt-stat-icon{color:var(--dsw-alias-state-warn-primary,#f59e0b);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 13%,transparent);}',
      '.dtt-stat-value{color:var(--dsw-alias-label-primary);font-size:calc(30px * var(--dtt-fit, 1));font-weight:650;line-height:1.15;letter-spacing:-0.025em;',
      'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dtt-stat-detail{margin-top:calc(8px * var(--dtt-fit, 1));color:var(--dsw-alias-label-secondary);font-size:calc(12px * var(--dtt-fit, 1));line-height:1.45;',
      'font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dtt-stat-foot{margin-top:calc(10px * var(--dtt-fit, 1));padding-top:calc(10px * var(--dtt-fit, 1));border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,0.25));',
      'color:var(--dsw-alias-label-secondary);font-size:calc(12px * var(--dtt-fit, 1));line-height:1.35;font-variant-numeric:tabular-nums;',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      // Near-7-days card: the chart and details views live inside one
      // rounded card; the heading copy and the legend/switch swap by view.
      '.dtt-week{box-sizing:border-box;width:100%;display:flex;flex-direction:column;gap:calc(12px * var(--dtt-fit, 1));padding:calc(20px * var(--dtt-fit, 1));',
      'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,0.25));border-radius:16px;background:var(--dsw-alias-bg-layer-1,#1b1b1c);}',
      '.dtt-week-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:calc(12px * var(--dtt-fit, 1)) calc(20px * var(--dtt-fit, 1));}',
      '.dtt-week-heading{min-width:0;flex:1 1 calc(260px * var(--dtt-fit, 1));display:flex;flex-direction:column;gap:calc(4px * var(--dtt-fit, 1));}',
      '.dtt-week-title{margin:0;font-size:calc(15px * var(--dtt-fit, 1));line-height:1.4;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dtt-week-subtitle{margin:0;font-size:calc(12px * var(--dtt-fit, 1));line-height:1.5;color:var(--dsw-alias-label-secondary);}',
      '.dtt-week-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:calc(8px * var(--dtt-fit, 1)) calc(16px * var(--dtt-fit, 1));}',
      // The week body holds two mutually exclusive views: the chart view
      // (chart or empty state) and the details card. The chart view is
      // hidden with [hidden] rather than unmounted so its canvas stays
      // observed by the dialog's ResizeObserver.
      '.dtt-week-body{width:100%;}',
      '.dtt-week-chart{width:100%;display:flex;flex-direction:column;}',
      '.dtt-week-chart[hidden]{display:none;}',
      '.dtt-details-btn{flex:none;appearance:none;background:none;border:none;cursor:pointer;',
      'display:flex;align-items:center;gap:calc(4px * var(--dtt-fit, 1));padding:calc(4px * var(--dtt-fit, 1)) calc(6px * var(--dtt-fit, 1));border-radius:var(--dsw-radius-md,8px);',
      'font:inherit;font-size:calc(12px * var(--dtt-fit, 1));line-height:calc(18px * var(--dtt-fit, 1));color:var(--dsw-alias-label-secondary);}',
      '.dtt-details-btn:hover{color:var(--dsw-alias-label-primary);}',
      '.dtt-details-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary));}',
      '.dtt-details-icon{width:calc(12px * var(--dtt-fit, 1));height:calc(12px * var(--dtt-fit, 1));flex:none;display:block;}',
      // The chart legend: one swatch per series, DOM text only. Bars use
      // the blue business token, the request line the purple done token.
      '.dtt-legend{display:flex;flex-wrap:wrap;align-items:center;gap:calc(8px * var(--dtt-fit, 1)) calc(16px * var(--dtt-fit, 1));}',
      '.dtt-legend-item{display:flex;align-items:center;gap:calc(6px * var(--dtt-fit, 1));font-size:calc(11px * var(--dtt-fit, 1));line-height:calc(16px * var(--dtt-fit, 1));',
      'color:var(--dsw-alias-label-tertiary);}',
      '.dtt-legend-swatch{width:calc(10px * var(--dtt-fit, 1));height:calc(10px * var(--dtt-fit, 1));flex:none;display:block;border-radius:2px;',
      'background:var(--dsw-alias-state-business-primary,#3b82f6);}',
      '.dtt-legend-line{width:calc(14px * var(--dtt-fit, 1));height:0;flex:none;display:block;',
      'border-top:2px solid var(--dsw-alias-state-done-primary,#7c3aed);}',
      // The chart itself: relative container so the tooltip can clamp inside.
      '.dtt-chart{position:relative;width:100%;}',
      // Base 272px canvas (scaled by --dtt-view-height = 272px × --dtt-fit):
      // the details table is 1 header + 7 days + 1 total row, each row
      // (view - 2px) / 9 plus the 2px card border = the view height, so
      // toggling views keeps the dialog height fixed at every scale.
      '.dtt-chart-canvas{display:block;width:100%;height:var(--dtt-view-height);}',
      // The tooltip is placed entirely by the inline left/top style that
      // follows the pointer (at its upper right, flipped to the upper left
      // when crowded). Horizontally it is clamped inside this relative
      // container; vertically it may rise above the chart into the
      // dialog's summary/legend area, floored by the visible dialog top.
      // The card fades in/out: hidden while idle, shown through
      // `.dtt-tooltip-visible` (toggled by the hover state). Only
      // opacity/visibility transition — the inline left/top is instant so
      // following the pointer never lags; visibility delays its hide until
      // the fade-out finished.
      '.dtt-tooltip{position:absolute;z-index:1;opacity:0;visibility:hidden;',
      // ECharts-like timing: a 0.2s cubic-bezier fade; on the way out a
      // 100ms hideDelay runs first and visibility clears once the fade
      // finished (300ms total).
      'transition:opacity 200ms cubic-bezier(0.23,1,0.32,1) 100ms,visibility 0s linear 300ms;',
      'box-sizing:border-box;max-width:calc(100% - 8px * var(--dtt-fit, 1));pointer-events:none;white-space:nowrap;',
      'border-radius:var(--dsw-radius-md,8px);padding:calc(8px * var(--dtt-fit, 1)) calc(10px * var(--dtt-fit, 1));display:flex;flex-direction:column;gap:calc(2px * var(--dtt-fit, 1));',
      'background:var(--dsw-alias-bg-layer-2,#1b1b1c);color:var(--dsw-alias-label-primary);',
      'border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,0.25));',
      'box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,0.2));',
      'font-size:calc(11px * var(--dtt-fit, 1));line-height:calc(16px * var(--dtt-fit, 1));}',
      '.dtt-tooltip-date{font-weight:600;color:var(--dsw-alias-label-secondary);}',
      '.dtt-tooltip-row{display:flex;align-items:center;justify-content:space-between;gap:calc(12px * var(--dtt-fit, 1));',
      'font-variant-numeric:tabular-nums;}',
      '.dtt-tooltip-label{color:var(--dsw-alias-label-tertiary);}',
      '.dtt-tooltip-failure{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-primary));}',
      '.dtt-tooltip-note{color:var(--dsw-alias-label-tertiary);font-style:italic;}',
      '.dtt-tooltip-divider{height:1px;flex:none;margin:calc(4px * var(--dtt-fit, 1)) 0;background:var(--dsw-alias-border-l2,rgba(128,128,128,0.25));}',
      '.dtt-tooltip-visible{opacity:1;visibility:visible;',
      'transition:opacity 200ms cubic-bezier(0.23,1,0.32,1) 0s,visibility 0s linear 0s;}',
      // All-zero empty state: the same scaled view-height box as the chart
      // canvas so a zero week also toggles at the details card height.
      '.dtt-empty-week{box-sizing:border-box;width:100%;min-height:var(--dtt-view-height);display:flex;align-items:center;justify-content:center;',
      'text-align:center;font-size:calc(13px * var(--dtt-fit, 1));line-height:calc(20px * var(--dtt-fit, 1));color:var(--dsw-alias-label-tertiary);}',
      // Details table: a hairline card with a rounded clip around the scroll
      // area, which stays horizontally scrollable on narrow screens. The
      // fixed border-box height equals the scaled canvas; the 1px top/bottom
      // border plus 9 rows × (view - 2px) / 9 fills it exactly (at fit 1:
      // 2px + 9 × 30px = 272px).
      '.dtt-details-card{box-sizing:border-box;height:var(--dtt-view-height);overflow:hidden;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,0.25));',
      'border-radius:12px;}',
      // The narrow-screen horizontal scrollbar is hidden so a layout-taking
      // classic scrollbar can never grow the card (and the dialog) taller
      // than the chart view; wheel/trackpad/touch scrolling still works.
      '.dtt-details-scroll{width:100%;overflow-x:auto;scrollbar-width:none;}',
      '.dtt-details-scroll::-webkit-scrollbar{display:none;}',
      // A min-width keeps the eleven columns readable on narrow screens,
      // where the scroll wrapper takes over instead of squeezing them.
      '.dtt-table{width:100%;min-width:calc(900px * var(--dtt-fit, 1));border-collapse:collapse;font-size:calc(12px * var(--dtt-fit, 1));line-height:calc(18px * var(--dtt-fit, 1));}',
      '.dtt-table th{box-sizing:border-box;height:calc((var(--dtt-view-height) - 2px) / 9);padding:0 calc(10px * var(--dtt-fit, 1));font-size:calc(11px * var(--dtt-fit, 1));line-height:calc(16px * var(--dtt-fit, 1));font-weight:500;letter-spacing:0.02em;',
      'text-align:start;color:var(--dsw-alias-label-tertiary);color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 78%,transparent);',
      'border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,0.25));',
      'background:color-mix(in srgb,var(--dsw-alias-label-primary,#fff) 2%,transparent);}',
      '.dtt-table th.dtt-th-num{text-align:end;}',
      '.dtt-table td{box-sizing:border-box;height:calc((var(--dtt-view-height) - 2px) / 9);padding:0 calc(10px * var(--dtt-fit, 1));border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,0.12));',
      'border-bottom-color:color-mix(in srgb,var(--dsw-alias-border-l2,rgba(128,128,128,0.25)) 55%,transparent);',
      'color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;',
      'transition:background-color 130ms ease,box-shadow 130ms ease;}',
      '.dtt-table td.dtt-td-num{text-align:end;}',
      '.dtt-table td.dtt-td-tokens{font-weight:500;}',
      '.dtt-table td.dtt-td-failure{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-primary));}',
      '.dtt-table td.dtt-td-zero{color:var(--dsw-alias-label-tertiary);}',
      '.dtt-td-date{white-space:nowrap;}',
      '.dtt-td-date-text{font-variant-numeric:tabular-nums;}',
      '.dtt-today-chip{display:inline-flex;align-items:center;height:calc(18px * var(--dtt-fit, 1));padding:0 calc(6px * var(--dtt-fit, 1));margin-inline-start:calc(6px * var(--dtt-fit, 1));',
      'border-radius:999px;font-size:calc(10px * var(--dtt-fit, 1));line-height:calc(18px * var(--dtt-fit, 1));font-weight:500;vertical-align:middle;',
      'color:var(--dsw-alias-state-business-primary,#3b82f6);',
      'background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 10%,transparent);}',
      '.dtt-table tbody tr.dtt-tr-today td{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 6%,transparent);}',
      '.dtt-table tbody tr.dtt-tr-today td:first-child{box-shadow:inset 2px 0 0 var(--dsw-alias-state-business-primary,#3b82f6);}',
      // Row hover is pure CSS feedback for real pointers only, using the same
      // 2px inset bar as the today row; rows are not clickable controls.
      '@media (hover:hover){',
      '.dtt-table tbody tr:hover td{background:var(--dsw-alias-interactive-bg-hover);}',
      '.dtt-table tbody tr:hover td:first-child{box-shadow:inset 2px 0 0 var(--dsw-alias-state-business-primary,#3b82f6);}',
      '}',
      '.dtt-table tbody tr:last-child td{border-bottom:none;}',
      // The 7-day total row closes the table at the same 30px row height.
      '.dtt-table tfoot th,.dtt-table tfoot td{box-sizing:border-box;height:calc((var(--dtt-view-height) - 2px) / 9);padding:0 calc(10px * var(--dtt-fit, 1));',
      'background:color-mix(in srgb,var(--dsw-alias-label-primary,#fff) 3%,transparent);',
      'font-weight:600;color:var(--dsw-alias-label-primary);border-bottom:none;}',
      '.dtt-table tfoot th{text-align:start;}',
      '.dtt-table tfoot td{text-align:end;font-variant-numeric:tabular-nums;}',
      '.dtt-table tfoot td.dtt-td-failure{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-primary));}',
      '.dtt-table tfoot td.dtt-td-zero{color:var(--dsw-alias-label-tertiary);}',
      '.dtt-modal-foot{display:flex;flex-direction:column;gap:calc(4px * var(--dtt-fit, 1));}',
      '.dtt-scope{margin:0;font-size:calc(11px * var(--dtt-fit, 1));line-height:calc(16px * var(--dtt-fit, 1));color:var(--dsw-alias-label-tertiary);}',
      '.dtt-meta{display:flex;align-items:center;justify-content:space-between;gap:calc(8px * var(--dtt-fit, 1));',
      'font-size:calc(11px * var(--dtt-fit, 1));line-height:calc(16px * var(--dtt-fit, 1));color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}',
      '.dtt-stale{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-label-secondary));}',
      // Entrance: opacity/transform only, staggered steps, reduced motion
      // switches all of it off.
      '@keyframes dtt-rise-in{from{opacity:0;transform:translateY(6px);}to{opacity:1;transform:translateY(0);}}',
      '.dtt-rise{animation:dtt-rise-in 240ms ease-out both;}',
      '.dtt-d0{animation-delay:0ms;}',
      '.dtt-d1{animation-delay:70ms;}',
      '.dtt-d2{animation-delay:140ms;}',
      '.dtt-d3{animation-delay:210ms;}',
      '.dtt-d4{animation-delay:280ms;}',
      '.dtt-d5{animation-delay:350ms;}',
      // Responsive summary grid: 2 columns then 1 on narrow screens.
      '@media (max-width:860px){.dtt-stats{grid-template-columns:repeat(2,minmax(0,1fr));}}',
      '@media (max-width:520px){.dtt-stats{grid-template-columns:repeat(1,minmax(0,1fr));}.dtt-dialog{padding:calc(14px * var(--dtt-fit, 1));}.dtt-week{padding:calc(16px * var(--dtt-fit, 1)) calc(14px * var(--dtt-fit, 1));}.dtt-stat{padding:calc(15px * var(--dtt-fit, 1)) calc(15px * var(--dtt-fit, 1)) calc(14px * var(--dtt-fit, 1));}.dtt-stat-value{font-size:calc(26px * var(--dtt-fit, 1));}}',
      // Short viewports shrink the whole dialog through --dtt-fit (down to
      // 80%); only below that floor does the dialog's own overflow scroll.
      '@media (prefers-reduced-motion:reduce){.dtt-rise{animation:none;}.dtt-spinner{animation:none;}.dtt-tooltip{transition:none;}.dtt-table td{transition:none;}}',
    ].join('')
    return { CSS }
  },
})

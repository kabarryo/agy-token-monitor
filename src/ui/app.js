import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Antigravity Token Monitor', version: '0.2.3' }, {});

const state = {
  data: null,
  pendingSnapshot: null,
  activeTab: window.innerWidth >= 720 ? 'overview' : 'live',
  renderedTab: null,
  viewportWidth: window.innerWidth || 360,
  range: '7d',
  selectedSessionId: '', // '' = auto-follow current conversation (fallback: latest active in global view)
  pinnedStepIdx: null,
  pinnedSeriesIdx: null,
  searchQuery: '',
  sortBy: 'recent',
  prefs: {
    refreshIntervalSec: 3,
    lowHitThreshold: 50,
    currency: 'USD',
    cnyRate: 6.7,
    stepWindow: 24,
  },
  isRefreshing: false,
  isRefreshingPricing: false,
  pricingNotice: null, // { kind: 'ok'|'warn'|'err', text: string }
  lastError: '',
  lastFetchedLocal: '',
  timerId: null,
  connected: false,
  sawToolInput: false,
  // Tracks whether user has an open native <select> popup or focused <input>
  selectOpenUntil: 0,
  activeControlTag: '',
};

function isNarrow() {
  return state.viewportWidth < 420;
}

function isCardTableMode() {
  return state.viewportWidth < 540;
}

function isControlBusy() {
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'SELECT' || ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) {
    return true;
  }
  return Date.now() < state.selectOpenUntil;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTokens(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + 'M';
  if (v >= 1_000) return (v / 1_000).toFixed(1) + 'K';
  return String(v);
}

function fmtPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  return '$' + Number(n.toFixed(4)).toString();
}

function fmtCost(usd) {
  const v = Number(usd || 0);
  if (state.prefs.currency === 'CNY') {
    const rate = state.data?.fx?.rate || state.prefs.cnyRate || 6.7;
    const cny = v * rate;
    if (cny > 0 && cny < 0.01) return '<¥0.01';
    return '¥' + cny.toFixed(2);
  }
  if (v > 0 && v < 0.01) return '<$0.01';
  return '$' + v.toFixed(2);
}

function formatFxCaption(fx) {
  const rateNum = Number(fx?.rate || state.prefs.cnyRate || 6.7);
  const rateStr = rateNum.toFixed(4);
  if (!fx) return `按银行当天购汇汇率 ${rateStr} 换算（每日更新）`;
  const shortDate = String(fx.quoteDate || '').replace(/^\d{4}-/, '');
  if (fx.mode === 'live') {
    return `${fx.bank}购汇汇率 ${rateStr}（${shortDate || '今日'} · 每日更新）`;
  }
  return `${fx.bank}购汇基线 ${rateStr}（${shortDate || fx.quoteDate} · 每日更新）`;
}

function fmtTimeShort(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function fmtDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mo}-${dd} ${hh}:${mm}`;
}

function fmtGap(sec) {
  if (!sec || sec < 60) return '';
  if (sec >= 3600) return `${(sec / 3600).toFixed(1)}h`;
  return `${(sec / 60).toFixed(1)}m`;
}

function rateClass(rate) {
  if (rate >= 80) return 'color-good';
  if (rate >= state.prefs.lowHitThreshold) return 'color-warn';
  return 'color-bad';
}

function rateColorCss(rate) {
  if (rate >= 80) return 'var(--color-text-success, #34d399)';
  if (rate >= state.prefs.lowHitThreshold) return 'var(--color-text-warning, #fbbf24)';
  return 'var(--color-text-danger, #f87171)';
}

function formatStepReadout(st) {
  if (!st) return '悬停或点击柱条查看单步详情';
  const extra = st.coldAlert ? ` · ⚠${st.coldReason}` : '';
  return `#${st.stepIndex}: 命中 ${st.hitRate.toFixed(1)}% · 缓 ${fmtTokens(st.cacheReadTokens)} / 新 ${fmtTokens(st.inputTokens)} / 出 ${fmtTokens(st.outputTokens)} (${fmtCost(st.estimatedCostUsd)})${extra}`;
}

function formatSeriesReadout(item) {
  if (!item) return '悬停或点击柱条查看时段详情';
  const tot = item.freshInput + item.cacheRead;
  const rate = tot > 0 ? ((item.cacheRead / tot) * 100).toFixed(1) : '0.0';
  return `${item.label}: 命中 ${rate}% · 缓 ${fmtTokens(item.cacheRead)} / 新 ${fmtTokens(item.freshInput)} / 出 ${fmtTokens(item.output)} (${item.steps}步)`;
}

// ---------- Data & Polling ----------

function applySnapshot(snap, { fromAutoPoll = false } = {}) {
  if (!snap || typeof snap !== 'object') return;

  // Never disrupt an open <select> dropdown or focused <input> during background polling
  if (fromAutoPoll && isControlBusy()) {
    state.pendingSnapshot = snap;
    return;
  }

  state.pendingSnapshot = null;
  state.data = snap;
  if (snap.prefs) {
    state.prefs = { ...state.prefs, ...snap.prefs };
  }
  if (snap.range) {
    state.range = snap.range;
  }
  state.lastError = '';
  state.lastFetchedLocal = fmtTimeShort(new Date().toISOString());
  scheduleAutoRefresh();
  updateShellChrome();
  updateTabView({ isAutoRefresh: fromAutoPoll });
}

function flushPendingSnapshot() {
  if (state.pendingSnapshot && !isControlBusy()) {
    const snap = state.pendingSnapshot;
    state.pendingSnapshot = null;
    applySnapshot(snap, { fromAutoPoll: false });
  }
}

function scheduleAutoRefresh() {
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  const sec = Number(state.prefs.refreshIntervalSec || 0);
  if (sec > 0 && state.connected) {
    state.timerId = setInterval(() => {
      if (!state.isRefreshing && !document.hidden && !isControlBusy()) {
        refreshData({ fromAutoPoll: true });
      }
    }, sec * 1000);
  }
}

async function refreshData({ fromAutoPoll = false } = {}) {
  if (!state.connected || state.isRefreshing) return;
  const caps = app.getHostCapabilities?.();
  if (caps && caps.serverTools === false) return;

  state.isRefreshing = true;
  if (!fromAutoPoll) updateRefreshButton(true);

  try {
    const res = await app.callServerTool({
      name: 'get_dashboard_data',
      arguments: {
        range: state.range,
        sessionId: state.selectedSessionId || undefined,
        lowHitThreshold: state.prefs.lowHitThreshold,
      },
    });
    if (res?.structuredContent) {
      applySnapshot(res.structuredContent, { fromAutoPoll });
    } else if (res?.isError) {
      state.lastError = '刷新失败，请稍后重试';
      updateShellChrome();
    }
  } catch (err) {
    state.lastError = `刷新异常: ${err?.message || err}`;
    updateShellChrome();
  } finally {
    state.isRefreshing = false;
    updateRefreshButton(false);
  }
}

async function updatePreferences(partial) {
  state.prefs = { ...state.prefs, ...partial };
  scheduleAutoRefresh();
  updateShellChrome();
  updateTabView({ forceFullTab: true });
  try {
    await app.callServerTool({
      name: 'save_preferences',
      arguments: partial,
    });
    if (partial.lowHitThreshold !== undefined) {
      await refreshData({ fromAutoPoll: false });
    }
  } catch {
    // Keep local UI state even if persist fails
  }
}

function updateRefreshButton(busy = false) {
  const btn = document.getElementById('btn-refresh');
  const icon = document.getElementById('btn-refresh-icon');
  if (btn) {
    btn.disabled = busy;
  }
  if (icon) {
    icon.classList.toggle('spinning', busy);
  }
}

function updatePricingRefreshButton(busy = false) {
  const btn = document.getElementById('btn-refresh-pricing');
  const icon = document.getElementById('btn-refresh-pricing-icon');
  if (btn) {
    btn.disabled = busy;
  }
  if (icon) {
    icon.classList.toggle('spinning', busy);
  }
}

async function refreshPricingData() {
  if (!state.connected || state.isRefreshingPricing) return;
  const caps = app.getHostCapabilities?.();
  if (caps && caps.serverTools === false) return;

  state.isRefreshingPricing = true;
  state.pricingNotice = null;
  updatePricingRefreshButton(true);

  try {
    const res = await app.callServerTool({
      name: 'refresh_pricing',
      arguments: {
        range: state.range,
        sessionId: state.selectedSessionId || undefined,
        lowHitThreshold: state.prefs.lowHitThreshold,
      },
    });
    const sc = res?.structuredContent;
    if (sc?.pricingRefresh) {
      const pr = sc.pricingRefresh;
      const fxSuffix =
        sc?.fxRefresh?.ok && sc.fxRefresh.fx
          ? ` · ${sc.fxRefresh.fx.bank}汇率 ${Number(sc.fxRefresh.fx.rate).toFixed(4)}`
          : '';
      if (pr.ok) {
        const srcText = (pr.sources || []).join(', ');
        state.pricingNotice = pr.warning
          ? { kind: 'warn', text: `已同步 ${pr.updatedCount} 项（${pr.warning}）${fxSuffix}` }
          : { kind: 'ok', text: `已同步 ${pr.updatedCount} 项单价 (${srcText})${fxSuffix}` };
      } else {
        state.pricingNotice = { kind: 'err', text: `刷新失败：${pr.error || '请检查网络连接'}` };
      }
    } else if (res?.isError) {
      state.pricingNotice = { kind: 'err', text: '刷新失败，请稍后重试' };
    }
    if (sc?.snapshot) {
      applySnapshot(sc.snapshot, { fromAutoPoll: false });
    } else if (state.activeTab === 'settings') {
      const body = document.getElementById('tab-body');
      if (body) renderSettingsTab(body);
    }
  } catch (err) {
    state.pricingNotice = { kind: 'err', text: `刷新异常：${err?.message || err}` };
    if (state.activeTab === 'settings') {
      const body = document.getElementById('tab-body');
      if (body) renderSettingsTab(body);
    }
  } finally {
    state.isRefreshingPricing = false;
    updatePricingRefreshButton(false);
  }
}

// ---------- Responsive SVG Charts ----------

function getShownSteps(steps) {
  const list = steps || [];
  const win = Number(state.prefs.stepWindow ?? 24);
  if (win <= 0) return list;
  return list.slice(-win);
}

function buildStepChartSvg(steps) {
  const shown = getShownSteps(steps);
  if (shown.length === 0) {
    return '<div class="empty-state">暂无步骤数据</div>';
  }

  const narrow = isNarrow();
  const baseW = narrow ? 280 : 440;
  const H = narrow ? 116 : 134;
  const padL = 32;
  const padR = 8;
  const padT = 10;
  const padB = 20;

  const minPitch = shown.length <= 24 ? 9 : shown.length <= 48 ? 5 : 4.5;
  const neededW = Math.ceil(padL + padR + shown.length * minPitch);
  const isScrollable = neededW > baseW;
  const W = isScrollable ? neededW : baseW;

  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const gap = shown.length > 48 ? 1 : shown.length > 24 ? 1.5 : shown.length > 14 ? 2.5 : 4;
  const rawBarW = (plotW - gap * Math.max(0, shown.length - 1)) / shown.length;
  const barW = Math.min(24, Math.max(2.5, rawBarW));
  const usedW = barW * shown.length + gap * Math.max(0, shown.length - 1);
  const startX = padL + Math.max(0, (plotW - usedW) / 2);

  const y80 = padT + plotH * 0.2;
  const thr = state.prefs.lowHitThreshold;
  const yThr = padT + plotH * (1 - thr / 100);
  const stepPitch = barW + gap;
  const labelStep = Math.max(1, Math.ceil(38 / Math.max(1, stepPitch)));

  const bars = shown
    .map((st, idx) => {
      const r = Number(st.hitRate || 0);
      const bh = Math.max(3, (r / 100) * plotH);
      const x = startX + idx * stepPitch;
      const y = padT + (plotH - bh);
      const fill = st.isColdStart
        ? 'var(--color-text-tertiary, #71717a)'
        : rateColorCss(r);
      const isPinned = state.pinnedStepIdx === idx;
      const isLast = idx === shown.length - 1;
      const showLabel =
        idx === 0 ||
        isLast ||
        (idx % labelStep === 0 && (shown.length - 1 - idx) * stepPitch >= 28);
      const hitW = Math.max(barW, stepPitch);
      return `
        <g class="step-bar-group" data-step-idx="${idx}" style="cursor:pointer;">
          <rect x="${x.toFixed(1)}" y="${padT}" width="${hitW.toFixed(1)}" height="${plotH}" rx="2" fill="${isPinned ? 'var(--color-border-primary, rgba(255,255,255,0.14))' : 'transparent'}"></rect>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="${barW >= 5 ? 2.5 : 1}" fill="${fill}" opacity="${isPinned ? '1' : '0.9'}"></rect>
          ${st.coldAlert ? `<circle cx="${(x + barW / 2).toFixed(1)}" cy="${Math.max(padT + 4, y - 4).toFixed(1)}" r="${barW >= 5 ? 2.8 : 2}" fill="var(--color-text-danger, #f87171)"></circle>` : ''}
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="11" fill="var(--color-text-tertiary, #8b909a)">#${st.stepIndex}</text>` : ''}
        </g>
      `;
    })
    .join('');

  const svgAttrs = isScrollable
    ? `width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="display:block;"`
    : `viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;"`;

  const svg = `
    <svg ${svgAttrs}>
      <line x1="${padL}" y1="${y80}" x2="${W - padR}" y2="${y80}" stroke="var(--color-border-primary, rgba(255,255,255,0.12))" stroke-dasharray="3 3" />
      <text x="0" y="${y80 + 4}" font-size="11" fill="var(--color-text-tertiary, #8b909a)">80%</text>
      <line x1="${padL}" y1="${yThr}" x2="${W - padR}" y2="${yThr}" stroke="var(--color-text-warning, #fbbf24)" stroke-opacity="0.45" stroke-dasharray="2 3" />
      <text x="0" y="${yThr + 4}" font-size="11" fill="var(--color-text-warning, #fbbf24)">${thr}%</text>
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--color-border-primary, rgba(255,255,255,0.12))" />
      ${bars}
    </svg>
  `;

  return isScrollable
    ? `<div id="step-chart-scroll" class="chart-scroll-wrap">${svg}</div>`
    : svg;
}

function getShownSeries(series) {
  const maxCols = isNarrow() ? 7 : 14;
  return (series || []).slice(-maxCols);
}

function buildSeriesChartSvg(series) {
  const shown = getShownSeries(series);
  if (shown.length === 0) {
    return '<div class="empty-state">该时间范围内暂无调用记录</div>';
  }
  const narrow = isNarrow();
  const W = narrow ? 280 : 520;
  const H = narrow ? 136 : 172;
  const padL = 6;
  const padR = 6;
  const padT = 12;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...shown.map((x) => x.cacheRead + x.freshInput + x.output));
  const gap = narrow ? 7 : shown.length > 10 ? 8 : 14;
  const bw = Math.min(42, Math.max(12, Math.floor((plotW - gap * (shown.length - 1)) / shown.length)));
  const usedW = bw * shown.length + gap * (shown.length - 1);
  const startX = padL + Math.max(0, Math.floor((plotW - usedW) / 2));

  const cols = shown
    .map((item, idx) => {
      const x = startX + idx * (bw + gap);
      const hCache = (item.cacheRead / maxVal) * plotH;
      const hFresh = (item.freshInput / maxVal) * plotH;
      const hOut = item.output > 0 ? Math.max(2, (item.output / maxVal) * plotH) : 0;
      const yCache = padT + plotH - hCache;
      const yFresh = yCache - hFresh;
      const yOut = Math.max(padT, yFresh - hOut);
      const lbl = narrow ? String(item.label).replace(':00', '时') : item.label;

      return `
        <g class="series-bar-group" data-series-idx="${idx}" style="cursor:pointer;">
          <rect x="${x}" y="${padT}" width="${bw}" height="${plotH}" rx="3" fill="${state.pinnedSeriesIdx === idx ? 'var(--color-border-primary, rgba(255,255,255,0.1))' : 'transparent'}"></rect>
          <rect x="${x}" y="${yCache}" width="${bw}" height="${hCache}" rx="2" fill="var(--color-text-success, #34d399)" opacity="0.88"></rect>
          <rect x="${x}" y="${yFresh}" width="${bw}" height="${hFresh}" rx="2" fill="var(--color-text-info, #60a5fa)" opacity="0.92"></rect>
          <rect x="${x}" y="${yOut}" width="${bw}" height="${hOut}" rx="2" fill="var(--color-text-warning, #fbbf24)" opacity="0.95"></rect>
          <text x="${x + bw / 2}" y="${H - 5}" text-anchor="middle" font-size="11" fill="var(--color-text-tertiary, #8b909a)">${esc(lbl)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--color-border-primary, rgba(255,255,255,0.12))" />
      ${cols}
    </svg>
  `;
}

// ---------- Persistent Shell (Mounted Once — Top Controls Never Destroyed) ----------

function mountShell() {
  const root = document.getElementById('root');
  if (!root) return;

  root.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <span id="shell-live-dot" class="live-dot pulsing"></span>
        <span class="brand-title">
          <span class="label-full">Token &amp; 缓存监控</span>
          <span class="label-short">Token 监控</span>
        </span>
        <span id="shell-updated" class="brand-meta mono"></span>
      </div>
      <div class="controls">
        <select id="top-interval" class="select-ctrl" title="自动刷新间隔">
          <option value="0">刷新: 手动</option>
          <option value="2">刷新: 2s</option>
          <option value="3" selected>刷新: 3s</option>
          <option value="5">刷新: 5s</option>
          <option value="10">刷新: 10s</option>
          <option value="30">刷新: 30s</option>
        </select>
        <button id="btn-refresh" class="btn btn-refresh" title="立即刷新 (R)">
          <svg id="btn-refresh-icon" class="refresh-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>
          </svg>
          <span>刷新</span>
        </button>
      </div>
    </div>

    <div id="shell-error" class="alert-box hidden"></div>

    <div class="tabs">
      <button class="tab-btn" data-tab="live"><span class="label-full">实时监控</span><span class="label-short">实时</span></button>
      <button class="tab-btn" data-tab="overview"><span class="label-full">全局总览</span><span class="label-short">总览</span></button>
      <button class="tab-btn" data-tab="sessions"><span class="label-full">会话列表</span><span class="label-short">会话</span></button>
      <button class="tab-btn" data-tab="settings"><span class="label-full">设置</span><span class="label-short">设置</span></button>
    </div>

    <div id="tab-body">
      <div class="card"><div class="empty-state">正在读取本地日志…</div></div>
    </div>
  `;

  // Bind persistent shell events ONCE
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.activeTab === btn.dataset.tab) return;
      state.activeTab = btn.dataset.tab;
      updateShellChrome();
      updateTabView({ forceFullTab: true });
    });
  });

  const topInterval = document.getElementById('top-interval');
  topInterval.addEventListener('change', (e) => {
    state.selectOpenUntil = 0;
    updatePreferences({ refreshIntervalSec: Number(e.target.value) });
    e.target.blur();
  });

  document.getElementById('btn-refresh').addEventListener('click', () => {
    refreshData({ fromAutoPoll: false });
  });

  updateShellChrome();
}

function updateShellChrome() {
  const isLive = state.prefs.refreshIntervalSec > 0;
  const dot = document.getElementById('shell-live-dot');
  if (dot) {
    dot.classList.toggle('pulsing', isLive);
    dot.classList.toggle('paused', !isLive);
  }
  const upd = document.getElementById('shell-updated');
  if (upd) {
    upd.textContent = state.lastFetchedLocal || '';
  }
  const topSel = document.getElementById('top-interval');
  if (topSel && document.activeElement !== topSel) {
    topSel.value = String(state.prefs.refreshIntervalSec);
  }
  const errEl = document.getElementById('shell-error');
  if (errEl) {
    if (state.lastError) {
      errEl.classList.remove('hidden');
      errEl.innerHTML = `<span class="color-bad">!</span><span>${esc(state.lastError)}</span>`;
    } else {
      errEl.classList.add('hidden');
    }
  }
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
  });
}

// ---------- Tab View Updaters (Preserve <select>/<input> Elements!) ----------

function updateTabView({ isAutoRefresh = false, forceFullTab = false } = {}) {
  const body = document.getElementById('tab-body');
  if (!body) return;

  if (!state.data && state.activeTab !== 'settings') {
    body.innerHTML = '<div class="card"><div class="empty-state">正在读取本地日志…</div></div>';
    state.renderedTab = null;
    return;
  }

  const tabChanged = state.renderedTab !== state.activeTab || forceFullTab;

  if (state.activeTab === 'live') {
    updateLiveTab(body, tabChanged);
  } else if (state.activeTab === 'overview') {
    updateOverviewTab(body);
  } else if (state.activeTab === 'sessions') {
    updateSessionsTab(body, tabChanged);
  } else if (state.activeTab === 'settings') {
    // Settings never destroys dropdowns during auto-poll; only patch FX caption text if background sync updated it
    if (tabChanged || !isAutoRefresh) {
      renderSettingsTab(body);
    } else {
      const fxCap = document.getElementById('fx-rate-caption');
      if (fxCap && state.data?.fx) {
        fxCap.textContent = formatFxCaption(state.data.fx);
      }
    }
  }

  state.renderedTab = state.activeTab;
}

// --- Live Tab (keeps #live-session-select & #live-step-window intact on auto-refresh!) ---

function syncSelectOptions(selectEl, optionsData, selectedVal) {
  if (!selectEl || document.activeElement === selectEl) return;
  const sig = optionsData.map((o) => `${o.value}:${o.label}`).join('|');
  if (selectEl.dataset.sig !== sig) {
    selectEl.innerHTML = optionsData
      .map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`)
      .join('');
    selectEl.dataset.sig = sig;
  }
  if (selectEl.value !== String(selectedVal)) {
    selectEl.value = String(selectedVal);
  }
}

function updateLiveTab(container, mountStructure) {
  const snap = state.data;
  const sel = snap?.selectedSession;
  const options = snap?.sessionOptions || [];
  const narrow = isNarrow();
  const stepWin = Number(state.prefs.stepWindow ?? 24);

  if (mountStructure || !document.getElementById('live-session-select')) {
    container.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:9px;">
        <div class="session-picker-row">
          <select id="live-session-select" class="select-ctrl"></select>
          <button id="btn-back-current" type="button" class="btn btn-back-current hidden" title="切回自动跟随当前会话">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>
            </svg>
            <span>回到当前</span>
          </button>
        </div>
        <div id="live-hero-wrap"></div>
        <div class="card" id="live-chart-card">
          <div class="card-header">
            <span class="card-title">每步缓存命中率 <span id="live-chart-count" class="subtle mono" style="font-weight:400;"></span></span>
            <select id="live-step-window" class="select-ctrl select-compact" title="图表显示步数范围">
              <option value="12">近 12 步</option>
              <option value="24">近 24 步</option>
              <option value="48">近 48 步</option>
              <option value="96">近 96 步</option>
              <option value="0">全部</option>
            </select>
          </div>
          <div id="live-chart-hover" class="chart-readout mono"></div>
          <div id="live-chart-svg"></div>
        </div>
        <div id="live-steps-wrap"></div>
      </div>
    `;

    const liveSel = document.getElementById('live-session-select');
    liveSel.addEventListener('change', (e) => {
      state.selectOpenUntil = 0;
      state.selectedSessionId = e.target.value;
      state.pinnedStepIdx = null;
      e.target.blur();
      refreshData({ fromAutoPoll: false });
    });

    const backBtn = document.getElementById('btn-back-current');
    backBtn.addEventListener('click', () => {
      state.selectedSessionId = '';
      state.pinnedStepIdx = null;
      refreshData({ fromAutoPoll: false });
    });

    const stepSel = document.getElementById('live-step-window');
    stepSel.addEventListener('change', (e) => {
      state.selectOpenUntil = 0;
      state.pinnedStepIdx = null;
      const v = Number(e.target.value);
      e.target.blur();
      updatePreferences({ stepWindow: v });
    });
  }

  // Sync persistent dropdowns safely without destroying them
  const currentCid = snap?.currentConversationId || '';
  const autoFollowLabel = currentCid
    ? '⚡ 自动跟随当前会话'
    : '⚡ 自动跟随当前会话（全局: 最新活跃）';
  const sessionOpts = [
    { value: '', label: autoFollowLabel },
    ...options.map((o) => ({
      value: o.id,
      label: `[${o.shortId}]${currentCid && o.id === currentCid ? ' ★' : ''} ${o.title} (${o.hitRate}%)`,
    })),
  ];
  syncSelectOptions(document.getElementById('live-session-select'), sessionOpts, state.selectedSessionId);

  const isViewingOther = Boolean(
    currentCid &&
      ((sel && sel.id !== currentCid) ||
        (state.selectedSessionId && state.selectedSessionId !== currentCid))
  );
  const backBtnEl = document.getElementById('btn-back-current');
  if (backBtnEl) {
    backBtnEl.classList.toggle('hidden', !isViewingOther);
  }

  const stepSelEl = document.getElementById('live-step-window');
  if (stepSelEl && document.activeElement !== stepSelEl) {
    stepSelEl.value = String(stepWin);
  }

  const heroWrap = document.getElementById('live-hero-wrap');
  const chartCard = document.getElementById('live-chart-card');
  const stepsWrap = document.getElementById('live-steps-wrap');

  if (!sel) {
    if (snap?.currentConversationEmpty && currentCid) {
      heroWrap.innerHTML = `
        <div class="card">
          <div class="empty-state">
            <div style="font-weight:600;margin-bottom:4px;">当前会话 [${esc(currentCid.slice(0, 8))}] 暂无模型调用记录</div>
            <div class="subtle" style="font-size:11px;">发送首条消息后自动显示实时数据；也可在上方下拉框选择其他会话查看。</div>
          </div>
        </div>
      `;
    } else {
      heroWrap.innerHTML = '<div class="card"><div class="empty-state">未在本地检测到 Antigravity 会话日志（transcript.jsonl）</div></div>';
    }
    chartCard.classList.add('hidden');
    stepsWrap.innerHTML = '';
    return;
  }

  chartCard.classList.remove('hidden');

  const badgeText =
    sel.hitRate >= 80 ? '缓存高效' : sel.hitRate >= state.prefs.lowHitThreshold ? '命中一般' : '低命中警告';
  const badgeCls = rateClass(sel.hitRate);
  const freshPct = Math.max(0, 100 - sel.hitRate).toFixed(1);
  const allSteps = sel.steps || [];
  const shownChartSteps = getShownSteps(allSteps);
  const pinnedStep =
    state.pinnedStepIdx !== null && shownChartSteps[state.pinnedStepIdx]
      ? shownChartSteps[state.pinnedStepIdx]
      : null;

  const alertBanner =
    sel.coldAlertCount > 0
      ? `
        <div class="alert-box" style="margin-top:9px;">
          <span class="color-warn" style="font-weight:700;flex-shrink:0;">⚠</span>
          <div style="min-width:0;">
            <div><strong>${sel.coldAlertCount} 次掉缓存告警</strong> <span class="muted">(&lt;${state.prefs.lowHitThreshold}%)</span></div>
            <div class="muted" style="font-size:11px;margin-top:2px;">
              多产生 <strong class="mono">${fmtTokens(sel.coldWastedTokens)}</strong> 未命中新增输入
            </div>
          </div>
        </div>
      `
      : '';

  const heroTitle = isViewingOther ? '所选会话缓存命中率' : '当前会话缓存命中率';

  heroWrap.innerHTML = `
    <div class="card">
      <div class="hero-row">
        <div style="min-width:0;">
          <div class="muted" style="font-size:11px;">${heroTitle}</div>
          <div style="display:flex;align-items:baseline;gap:7px;margin-top:3px;flex-wrap:wrap;">
            <span class="hero-value tabular ${badgeCls}">${sel.hitRate.toFixed(1)}%</span>
            <span class="muted tabular" style="font-size:11px;">最近 ${sel.lastStepHitRate.toFixed(1)}%</span>
          </div>
        </div>
        <span class="badge ${badgeCls}">${badgeText}</span>
      </div>

      <div class="hero-tags">
        <span class="tag" title="${esc(sel.project)}">${esc(sel.project)}</span>
        <span class="tag" title="${esc(sel.primaryModel)}">${esc(sel.primaryModel)}</span>
      </div>

      <div style="margin-top:10px;">
        <div class="progress-track">
          <div class="progress-seg-cache" style="width:${sel.hitRate}%"></div>
          <div class="progress-seg-fresh" style="width:${freshPct}%"></div>
        </div>
        <div class="legend-row">
          <span class="legend-item" title="缓存读取 ${sel.cacheRead.toLocaleString()}">
            <span class="dot-swatch" style="background:var(--color-text-success,#34d399);"></span>
            缓存 <strong class="mono">${narrow ? fmtTokens(sel.cacheRead) : sel.cacheRead.toLocaleString()}</strong>
          </span>
          <span class="legend-item" title="新增输入 ${sel.freshInput.toLocaleString()}">
            <span class="dot-swatch" style="background:var(--color-text-info,#60a5fa);"></span>
            新增 <strong class="mono">${narrow ? fmtTokens(sel.freshInput) : sel.freshInput.toLocaleString()}</strong>
          </span>
        </div>
      </div>

      <div class="cost-grid">
        <div class="cost-cell" title="按公开 API 参考单价估算">
          <div class="cost-label">折算参考费</div>
          <div class="cost-val mono">${fmtCost(sel.estimatedCostUsd)}</div>
        </div>
        <div class="cost-cell" title="相比无缓存时节省的参考费用">
          <div class="cost-label">缓存已省</div>
          <div class="cost-val mono color-good">${fmtCost(sel.savedCostUsd)}</div>
        </div>
      </div>
    </div>

    ${alertBanner}

    <div class="grid-4" style="margin-top:9px;">
      <div class="kpi-card">
        <div class="kpi-label">总输入 (含缓存)</div>
        <div class="kpi-num mono">${fmtTokens(sel.totalInput)}</div>
        <div class="kpi-sub mono">新增 ${fmtTokens(sel.freshInput)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">缓存读取</div>
        <div class="kpi-num mono color-good">${fmtTokens(sel.cacheRead)}</div>
        <div class="kpi-sub mono">占比 ${sel.hitRate.toFixed(1)}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">总输出</div>
        <div class="kpi-num mono">${fmtTokens(sel.output)}</div>
        <div class="kpi-sub mono">均步 ${fmtTokens(Math.round(sel.output / Math.max(1, sel.stepCount)))}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">调用步数</div>
        <div class="kpi-num mono">${sel.stepCount} 步</div>
        <div class="kpi-sub ${sel.coldAlertCount > 0 ? 'color-warn' : ''}">告警 ${sel.coldAlertCount} 次</div>
      </div>
    </div>
  `;

  // Update Chart area (without touching #live-step-window <select>!)
  const countEl = document.getElementById('live-chart-count');
  if (countEl) countEl.textContent = `(${shownChartSteps.length}/${allSteps.length})`;
  const hoverEl = document.getElementById('live-chart-hover');
  if (hoverEl) hoverEl.textContent = formatStepReadout(pinnedStep);
  const svgContainer = document.getElementById('live-chart-svg');
  svgContainer.innerHTML = buildStepChartSvg(allSteps);

  const chartScroll = document.getElementById('step-chart-scroll');
  if (chartScroll) {
    chartScroll.scrollLeft = chartScroll.scrollWidth;
  }

  svgContainer.querySelectorAll('.step-bar-group').forEach((g) => {
    const idx = Number(g.dataset.stepIdx);
    g.addEventListener('mouseenter', () => {
      if (hoverEl && shownChartSteps[idx]) hoverEl.textContent = formatStepReadout(shownChartSteps[idx]);
    });
    g.addEventListener('mouseleave', () => {
      const p = state.pinnedStepIdx !== null ? shownChartSteps[state.pinnedStepIdx] : null;
      if (hoverEl) hoverEl.textContent = formatStepReadout(p);
    });
    g.addEventListener('click', () => {
      state.pinnedStepIdx = state.pinnedStepIdx === idx ? null : idx;
      updateLiveTab(container, false);
    });
  });

  // Update step list
  const listLimit = stepWin === 0 ? 100 : Math.min(100, stepWin);
  const stepsHtml = [...allSteps]
    .reverse()
    .slice(0, listLimit)
    .map((st) => {
      const gapText = fmtGap(st.gapSeconds);
      const rCls = st.isColdStart ? 'muted' : rateClass(st.hitRate);
      return `
        <div class="step-row ${st.coldAlert ? 'alert' : ''}">
          <div class="step-top">
            <div class="step-meta">
              <strong class="mono">#${st.stepIndex}</strong>
              <span class="subtle mono">${fmtTimeShort(st.createdAt)}</span>
              ${gapText ? `<span class="tag">间隔 ${gapText}</span>` : ''}
              ${st.isColdStart ? `<span class="tag">冷启动</span>` : ''}
              <span class="tag step-model-tag">${esc(st.model)}</span>
            </div>
            <span class="step-rate mono ${rCls}">${st.hitRate.toFixed(1)}%</span>
          </div>
          <div class="step-bottom mono">
            <span class="step-tokens">新 ${fmtTokens(st.inputTokens)} · 缓 ${fmtTokens(st.cacheReadTokens)} · 出 ${fmtTokens(st.outputTokens)}</span>
            <span style="flex-shrink:0;">${fmtCost(st.estimatedCostUsd)}</span>
          </div>
          ${st.coldAlert ? `<div class="color-bad" style="font-size:11px;">⚠ ${esc(st.coldReason)}</div>` : ''}
        </div>
      `;
    })
    .join('');

  stepsWrap.innerHTML = `
    <div class="card">
      <div class="card-header">
        <span class="card-title">步骤明细（倒序 · 示 ${Math.min(listLimit, allSteps.length)}/${allSteps.length}）</span>
        <span class="subtle mono" style="font-size:11px;">${esc(sel.shortId)}</span>
      </div>
      <div class="step-list">${stepsHtml}</div>
    </div>
  `;
}

// --- Overview Tab ---

function updateOverviewTab(container) {
  const snap = state.data;
  if (!snap) return;
  const s = snap.summary;
  const models = snap.models || [];
  const projects = snap.projects || [];
  const series = snap.series || [];
  const shownSeries = getShownSeries(series);
  const pinnedBucket =
    state.pinnedSeriesIdx !== null && shownSeries[state.pinnedSeriesIdx]
      ? shownSeries[state.pinnedSeriesIdx]
      : null;

  const ranges = [
    { key: 'today', label: '今天' },
    { key: '7d', label: '7天' },
    { key: '30d', label: '30天' },
    { key: 'all', label: '全部' },
  ];

  const modelRows = models.length
    ? models
        .map(
          (m) => `
        <div class="breakdown-item">
          <div class="breakdown-top">
            <span class="breakdown-name" title="${esc(m.model)}">${esc(m.model)}</span>
            <span class="mono muted" style="font-size:11px;">${fmtTokens(m.totalInput)} · <span class="${rateClass(m.hitRate)}" style="font-weight:700;">${m.hitRate.toFixed(1)}%</span> · ${fmtCost(m.estimatedCostUsd)}</span>
          </div>
          <div class="bar-bg"><div class="bar-fill" style="width:${Math.max(2, m.sharePct)}%;"></div></div>
        </div>
      `
        )
        .join('')
    : '<div class="empty-state">暂无模型数据</div>';

  const projectRows = projects.length
    ? projects
        .slice(0, 10)
        .map(
          (p) => `
        <div class="breakdown-item">
          <div class="breakdown-top">
            <span class="breakdown-name" title="${esc(p.project)}">${esc(p.project)} <span class="subtle" style="font-weight:400;">(${p.sessions})</span></span>
            <span class="mono muted" style="font-size:11px;">${fmtTokens(p.totalInput)} · <span class="${rateClass(p.hitRate)}" style="font-weight:700;">${p.hitRate.toFixed(1)}%</span>${p.coldAlerts > 0 ? ` · <span class="color-bad">⚠${p.coldAlerts}</span>` : ''}</span>
          </div>
          <div class="bar-bg"><div class="bar-fill" style="width:${Math.max(2, p.sharePct)}%;background:var(--color-text-success,#34d399);"></div></div>
        </div>
      `
        )
        .join('')
    : '<div class="empty-state">暂无项目分组数据</div>';

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:9px;">
      <div class="range-bar">
        <div class="pill-group">
          ${ranges
            .map((r) => `<button class="pill ${state.range === r.key ? 'active' : ''}" data-range="${r.key}">${r.label}</button>`)
            .join('')}
        </div>
        <span class="subtle" style="font-size:11px;">费用按 API 参考价估算</span>
      </div>

      <div class="grid-4">
        <div class="kpi-card">
          <div class="kpi-label">平均缓存命中率</div>
          <div class="kpi-num mono ${rateClass(s.avgHitRate)}">${s.avgHitRate.toFixed(1)}%</div>
          <div class="kpi-sub mono">复用 ${fmtTokens(s.totalCacheRead)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">总输入 (含缓存)</div>
          <div class="kpi-num mono">${fmtTokens(s.totalInput)}</div>
          <div class="kpi-sub mono">新 ${fmtTokens(s.totalFreshInput)} · 出 ${fmtTokens(s.totalOutput)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">折算参考费</div>
          <div class="kpi-num mono">${fmtCost(s.estimatedCostUsd)}</div>
          <div class="kpi-sub color-good mono">省 ${fmtCost(s.savedCostUsd)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">会话 / 步数</div>
          <div class="kpi-num mono">${s.sessionCount} / ${s.stepCount}</div>
          <div class="kpi-sub ${s.coldAlertCount > 0 ? 'color-warn' : ''}">告警 ${s.coldAlertCount} 次</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span class="card-title">${state.range === 'today' ? '今日分时 Token 消耗' : 'Token 消耗趋势'}</span>
          <span class="subtle mono" style="font-size:11px;">${shownSeries.length} 时段</span>
        </div>
        <div id="overview-chart-hover" class="chart-readout mono">${esc(formatSeriesReadout(pinnedBucket))}</div>
        ${buildSeriesChartSvg(series)}
        <div class="legend-row">
          <span class="legend-item"><span class="dot-swatch" style="background:var(--color-text-success,#34d399);"></span>缓存读取</span>
          <span class="legend-item"><span class="dot-swatch" style="background:var(--color-text-info,#60a5fa);"></span>新增输入</span>
          <span class="legend-item"><span class="dot-swatch" style="background:var(--color-text-warning,#fbbf24);"></span>输出</span>
        </div>
      </div>

      <div class="grid-split">
        <div class="card">
          <div class="card-header">
            <span class="card-title">按模型分组</span>
            <span class="subtle" style="font-size:11px;">${models.length} 个</span>
          </div>
          <div class="breakdown-list">${modelRows}</div>
        </div>
        <div class="card">
          <div class="card-header">
            <span class="card-title">按项目 / 工作区</span>
            <span class="subtle" style="font-size:11px;">${projects.length} 个</span>
          </div>
          <div class="breakdown-list">${projectRows}</div>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('.pill[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.range = btn.dataset.range;
      state.pinnedSeriesIdx = null;
      refreshData({ fromAutoPoll: false });
    });
  });

  const hoverEl = document.getElementById('overview-chart-hover');
  container.querySelectorAll('.series-bar-group').forEach((g) => {
    const idx = Number(g.dataset.seriesIdx);
    g.addEventListener('mouseenter', () => {
      if (hoverEl && shownSeries[idx]) hoverEl.textContent = formatSeriesReadout(shownSeries[idx]);
    });
    g.addEventListener('mouseleave', () => {
      const p = state.pinnedSeriesIdx !== null ? shownSeries[state.pinnedSeriesIdx] : null;
      if (hoverEl) hoverEl.textContent = formatSeriesReadout(p);
    });
    g.addEventListener('click', () => {
      state.pinnedSeriesIdx = state.pinnedSeriesIdx === idx ? null : idx;
      updateOverviewTab(container);
    });
  });
}

// --- Sessions Tab (keeps #sess-search & #sess-sort persistent!) ---

function updateSessionsTab(container, mountStructure) {
  if (mountStructure || !document.getElementById('sess-search')) {
    container.innerHTML = `
      <div class="card" style="display:flex;flex-direction:column;gap:9px;">
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
          <input id="sess-search" type="search" class="input-ctrl" style="flex:1 1 140px;" placeholder="搜索标题 / ID / 项目..." value="${esc(state.searchQuery)}" />
          <select id="sess-sort" class="select-ctrl" style="${isNarrow() ? 'width:100%;' : ''}">
            <option value="recent">按最近活跃</option>
            <option value="tokens">按总输入最多</option>
            <option value="lowHit">按命中率最低</option>
            <option value="cost">按折算费用最高</option>
            <option value="alerts">按掉缓存告警最多</option>
          </select>
        </div>
        <div id="sess-meta-line" class="subtle" style="font-size:11px;"></div>
        <div id="sess-list-wrap"></div>
      </div>
    `;

    document.getElementById('sess-search').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      patchSessionsList();
    });

    const sortSel = document.getElementById('sess-sort');
    sortSel.value = state.sortBy;
    sortSel.addEventListener('change', (e) => {
      state.selectOpenUntil = 0;
      state.sortBy = e.target.value;
      e.target.blur();
      patchSessionsList();
    });
  } else {
    const sortSel = document.getElementById('sess-sort');
    if (sortSel && document.activeElement !== sortSel) {
      sortSel.style.width = isNarrow() ? '100%' : '';
      sortSel.value = state.sortBy;
    }
  }

  patchSessionsList();
}

function patchSessionsList() {
  const snap = state.data;
  const wrap = document.getElementById('sess-list-wrap');
  const metaLine = document.getElementById('sess-meta-line');
  if (!snap || !wrap) return;

  let rows = [...(snap.sessions || [])];
  const q = state.searchQuery.trim().toLowerCase();
  if (q) {
    rows = rows.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.shortId.toLowerCase().includes(q) ||
        r.project.toLowerCase().includes(q) ||
        r.primaryModel.toLowerCase().includes(q)
    );
  }

  if (state.sortBy === 'tokens') rows.sort((a, b) => b.totalInput - a.totalInput);
  else if (state.sortBy === 'lowHit') rows.sort((a, b) => a.hitRate - b.hitRate);
  else if (state.sortBy === 'cost') rows.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd);
  else if (state.sortBy === 'alerts') rows.sort((a, b) => b.coldAlertCount - a.coldAlertCount);

  if (metaLine) {
    metaLine.textContent = `点击任意会话跳转到「实时监控」（范围: ${state.range}，共 ${rows.length} 条）`;
  }

  if (rows.length === 0) {
    wrap.innerHTML = '<div class="empty-state">没有匹配的会话记录</div>';
    return;
  }

  const currentCid = snap.currentConversationId || '';
  if (isCardTableMode()) {
    wrap.innerHTML = `
      <div class="session-card-list">
        ${rows
          .map(
            (r) => `
          <div class="session-card session-row" data-session-id="${esc(r.id)}">
            <div class="session-card-top">
              <span class="session-card-title" title="${esc(r.title)}">${currentCid && r.id === currentCid ? '<span class="tag color-good" style="margin-right:4px;">当前</span>' : ''}${esc(r.title)}</span>
              <span class="mono ${rateClass(r.hitRate)}" style="font-weight:700;flex-shrink:0;">
                ${r.hitRate.toFixed(1)}%${r.coldAlertCount > 0 ? ` <span class="color-bad">⚠${r.coldAlertCount}</span>` : ''}
              </span>
            </div>
            <div class="step-meta">
              <span class="subtle mono">${fmtDateTime(r.updatedAt)}</span>
              <span class="tag">${esc(r.project)}</span>
              <span class="subtle mono">${r.stepCount}步</span>
            </div>
            <div class="step-bottom mono">
              <span class="step-tokens">新 ${fmtTokens(r.freshInput)} · 缓 ${fmtTokens(r.cacheRead)} · 出 ${fmtTokens(r.output)}</span>
              <span style="flex-shrink:0;">${fmtCost(r.estimatedCostUsd)}</span>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  } else {
    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>更新时间</th>
              <th>会话</th>
              <th>项目</th>
              <th>主模型</th>
              <th class="num-col">步数</th>
              <th class="num-col">新增</th>
              <th class="num-col">缓存</th>
              <th class="num-col">输出</th>
              <th class="num-col">估算费</th>
              <th class="num-col">命中率</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r) => `
              <tr class="clickable session-row" data-session-id="${esc(r.id)}">
                <td class="mono subtle">${fmtDateTime(r.updatedAt)}</td>
                <td class="title-cell" title="${esc(r.title)}">
                  ${currentCid && r.id === currentCid ? '<span class="tag color-good" style="margin-right:4px;">当前</span>' : ''}<strong>${esc(r.title)}</strong>
                  <span class="subtle mono" style="margin-left:4px;">${esc(r.shortId)}</span>
                </td>
                <td><span class="tag">${esc(r.project)}</span></td>
                <td class="subtle">${esc(r.primaryModel)}</td>
                <td class="num-col">${r.stepCount}</td>
                <td class="num-col">${fmtTokens(r.freshInput)}</td>
                <td class="num-col color-good">${fmtTokens(r.cacheRead)}</td>
                <td class="num-col">${fmtTokens(r.output)}</td>
                <td class="num-col">${fmtCost(r.estimatedCostUsd)}</td>
                <td class="num-col ${rateClass(r.hitRate)}" style="font-weight:700;">
                  ${r.hitRate.toFixed(1)}%${r.coldAlertCount > 0 ? ` <span class="color-bad">⚠${r.coldAlertCount}</span>` : ''}
                </td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  wrap.querySelectorAll('.session-row').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedSessionId = el.dataset.sessionId;
      state.pinnedStepIdx = null;
      state.activeTab = 'live';
      updateShellChrome();
      refreshData({ fromAutoPoll: false });
    });
  });
}

// --- Settings Tab (never blown away by background refresh!) ---

function buildPricingTableHtml() {
  const pricing = state.data?.pricing;
  const rows = pricing?.rows || [];
  if (rows.length === 0) {
    return '<div class="empty-state" style="padding:12px;">正在加载官方单价表…</div>';
  }
  const bodyHtml = rows
    .map((r) => {
      const tipParts = [`${r.name} · 来源: ${r.source === 'builtin' ? '内置官方基线' : r.source}`];
      if (r.longContext) {
        const k = Math.round(r.longContext.threshold / 1000);
        tipParts.push(`>${k}K 上下文阶梯: 输入 ${fmtPrice(r.longContext.input)} / 缓存 ${fmtPrice(r.longContext.cacheRead)} / 输出 ${fmtPrice(r.longContext.output)}`);
      }
      if (r.usedLocally) tipParts.push('本地日志已使用');
      const usedDot = r.usedLocally
        ? '<span class="pricing-used-dot" title="本地会话日志中已使用"></span>'
        : '';
      const noteTag = r.shortNote
        ? `<span class="pricing-note-tag subtle">${esc(r.shortNote)}</span>`
        : '';
      return `
        <tr title="${esc(tipParts.join(' · '))}">
          <td class="pricing-model-cell">${usedDot}<span>${esc(r.name)}</span>${noteTag}</td>
          <td class="num-col mono">${fmtPrice(r.input)}</td>
          <td class="num-col mono color-good">${fmtPrice(r.cacheRead)}</td>
          <td class="num-col mono">${fmtPrice(r.output)}</td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="table-wrap">
      <table class="pricing-table">
        <thead>
          <tr>
            <th>模型</th>
            <th class="num-col">输入</th>
            <th class="num-col">缓存</th>
            <th class="num-col">输出</th>
          </tr>
        </thead>
        <tbody>${bodyHtml}</tbody>
      </table>
    </div>
  `;
}

function buildPricingMetaHtml() {
  const meta = state.data?.pricing?.meta;
  const parts = [];
  if (meta) {
    const src = (meta.sources || []).join(' / ') || 'ai.google.dev / platform.claude.com';
    if (meta.mode === 'live' && meta.updatedAt) {
      parts.push(`官方实时 (${src}) · 更新于 ${fmtDateTime(meta.updatedAt)}`);
    } else {
      parts.push(`官方基线 (${meta.baselineDate || '2026-12-14'}) · ${src}`);
    }
  }
  const notice = state.pricingNotice;
  const noticeCls =
    notice?.kind === 'ok' ? 'color-good' : notice?.kind === 'warn' ? 'color-warn' : 'color-bad';
  const noticeHtml = notice
    ? `<div class="pricing-notice ${noticeCls}">${esc(notice.text)}</div>`
    : '';

  return `
    ${parts.length ? `<div class="pricing-meta subtle mono">${esc(parts.join(''))}</div>` : ''}
    ${noticeHtml}
  `;
}

function renderSettingsTab(container) {
  const p = state.prefs;
  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:9px;">
      <div class="card">
        <div class="card-header">
          <span class="card-title">监控偏好设置（自动持久化）</span>
        </div>

        <div class="setting-row">
          <div>
            <div style="font-weight:500;">自动刷新间隔</div>
            <div class="muted" style="font-size:11px;">增量轮询本地日志，极低 CPU 占用</div>
          </div>
          <select id="pref-interval" class="select-ctrl">
            ${[
              [0, '关闭自动刷新'],
              [2, '每 2 秒'],
              [3, '每 3 秒（默认）'],
              [5, '每 5 秒'],
              [10, '每 10 秒'],
              [30, '每 30 秒'],
            ]
              .map(([v, label]) => `<option value="${v}" ${p.refreshIntervalSec === v ? 'selected' : ''}>${label}</option>`)
              .join('')}
          </select>
        </div>

        <div class="setting-row">
          <div>
            <div style="font-weight:500;">默认显示步数范围</div>
            <div class="muted" style="font-size:11px;">实时监控图表与步骤明细的默认步数</div>
          </div>
          <select id="pref-step-window" class="select-ctrl">
            ${[
              [12, '最近 12 步'],
              [24, '最近 24 步（默认）'],
              [48, '最近 48 步'],
              [96, '最近 96 步'],
              [0, '全部步骤'],
            ]
              .map(([v, label]) => `<option value="${v}" ${p.stepWindow === v ? 'selected' : ''}>${label}</option>`)
              .join('')}
          </select>
        </div>

        <div class="setting-row">
          <div>
            <div style="font-weight:500;">低命中告警阈值</div>
            <div class="muted" style="font-size:11px;">非首步且上轮 ≥ 5K 时低于此值告警</div>
          </div>
          <select id="pref-threshold" class="select-ctrl">
            ${[30, 40, 50, 60, 70, 80]
              .map((v) => `<option value="${v}" ${p.lowHitThreshold === v ? 'selected' : ''}>&lt; ${v}% 告警</option>`)
              .join('')}
          </select>
        </div>

        <div class="setting-row">
          <div style="min-width:0;">
            <div style="font-weight:500;">费用显示币种</div>
            <div id="fx-rate-caption" class="muted mono" style="font-size:11px;" title="${esc(state.data?.fx ? `${state.data.fx.bank} 信用卡还款购汇价（${state.data.fx.rateType}）· 来源 ${state.data.fx.source} · 牌价 ${state.data.fx.quoteTime}` : '')}">${esc(formatFxCaption(state.data?.fx))}</div>
          </div>
          <select id="pref-currency" class="select-ctrl">
            <option value="USD" ${p.currency === 'USD' ? 'selected' : ''}>美元 (USD $)</option>
            <option value="CNY" ${p.currency === 'CNY' ? 'selected' : ''}>人民币 (CNY ¥)</option>
          </select>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span class="card-title">快捷键提示</span>
        </div>
        <div class="table-wrap">
          <table>
            <tbody>
              <tr><td>显隐右侧边栏（推荐常开本页）</td><td class="num-col mono">⌘ ⇧ B</td></tr>
              <tr><td>最大化 / 恢复右侧边栏</td><td class="num-col mono">⌘ ⇧ M</td></tr>
              <tr><td>面板内立即刷新</td><td class="num-col mono">R</td></tr>
              <tr><td>面板内切换标签页</td><td class="num-col mono">1 / 2 / 3 / 4</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span class="card-title">折算单价参考（$/1M Tokens）</span>
          <button id="btn-refresh-pricing" type="button" class="btn btn-compact btn-refresh-pricing" title="在线拉取 Google / Anthropic 官方最新 API 单价" ${state.isRefreshingPricing ? 'disabled' : ''}>
            <svg id="btn-refresh-pricing-icon" class="refresh-icon ${state.isRefreshingPricing ? 'spinning' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>
            </svg>
            <span>刷新数据</span>
          </button>
        </div>
        ${buildPricingTableHtml()}
        ${buildPricingMetaHtml()}
        <div class="subtle" style="font-size:11px;margin-top:6px;">
          注：Antigravity 订阅按配额计费，以上为官方 API 公开单价，仅用于衡量缓存节省与开销对比；Gemini 4 / Claude 5.5 缓存读取享 95% 折扣。
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-refresh-pricing')?.addEventListener('click', () => {
    refreshPricingData();
  });

  document.getElementById('pref-interval').addEventListener('change', (e) => {
    state.selectOpenUntil = 0;
    updatePreferences({ refreshIntervalSec: Number(e.target.value) });
    e.target.blur();
  });
  document.getElementById('pref-step-window').addEventListener('change', (e) => {
    state.selectOpenUntil = 0;
    updatePreferences({ stepWindow: Number(e.target.value) });
    e.target.blur();
  });
  document.getElementById('pref-threshold').addEventListener('change', (e) => {
    state.selectOpenUntil = 0;
    updatePreferences({ lowHitThreshold: Number(e.target.value) });
    e.target.blur();
  });
  document.getElementById('pref-currency').addEventListener('change', (e) => {
    state.selectOpenUntil = 0;
    updatePreferences({ currency: e.target.value });
    e.target.blur();
  });
}

// ---------- Global Interaction Guards & In-Panel Hotkeys ----------

// Protect native macOS <select> popups from being interrupted by auto-refresh
document.addEventListener(
  'pointerdown',
  (e) => {
    const tag = e.target?.tagName;
    if (tag === 'SELECT') {
      // macOS native select menus can stay open while user browses options
      state.selectOpenUntil = Date.now() + 30_000;
    } else {
      state.selectOpenUntil = 0;
      setTimeout(flushPendingSnapshot, 20);
    }
  },
  true
);

document.addEventListener(
  'focusout',
  (e) => {
    const tag = e.target?.tagName;
    if (tag === 'SELECT' || tag === 'INPUT') {
      state.selectOpenUntil = 0;
      setTimeout(flushPendingSnapshot, 50);
    }
  },
  true
);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    state.selectOpenUntil = 0;
    setTimeout(flushPendingSnapshot, 30);
    return;
  }
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === 'r' || e.key === 'R') {
    refreshData({ fromAutoPoll: false });
  } else if (e.key === '1') {
    state.activeTab = 'live';
    updateShellChrome();
    updateTabView({ forceFullTab: true });
  } else if (e.key === '2') {
    state.activeTab = 'overview';
    updateShellChrome();
    updateTabView({ forceFullTab: true });
  } else if (e.key === '3') {
    state.activeTab = 'sessions';
    updateShellChrome();
    updateTabView({ forceFullTab: true });
  } else if (e.key === '4') {
    state.activeTab = 'settings';
    updateShellChrome();
    updateTabView({ forceFullTab: true });
  }
});

// Re-render smoothly across breakpoints when resizing side pane
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const w = window.innerWidth || 360;
    const prevNarrow = state.viewportWidth < 420;
    const prevCard = state.viewportWidth < 540;
    state.viewportWidth = w;
    if (state.data && !isControlBusy() && (prevNarrow !== (w < 420) || prevCard !== (w < 540))) {
      state.pinnedStepIdx = null;
      state.pinnedSeriesIdx = null;
      updateTabView({ forceFullTab: true });
    }
  }, 120);
});

// ---------- MCP Apps SDK Bootstrap ----------

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

// Paint persistent UI shell immediately at t=0 for instant perceived load
mountShell();

app.ontoolinput = () => {
  state.sawToolInput = true;
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applySnapshot(result.structuredContent, { fromAutoPoll: false });
  }
};

app.onhostcontextchanged = (ctx) => {
  applyThemeContext(ctx);
};

async function init() {
  await app.connect();
  state.connected = true;
  state.viewportWidth = window.innerWidth || 360;
  applyThemeContext(app.getHostContext());

  // Short fallback only if host didn't trigger open_token_monitor automatically
  setTimeout(() => {
    if (!state.data && !state.sawToolInput) {
      refreshData({ fromAutoPoll: false });
    }
  }, 80);

  scheduleAutoRefresh();
}

init().catch((err) => {
  state.lastError = `MCP App 连接失败: ${err?.message || err}`;
  updateShellChrome();
});

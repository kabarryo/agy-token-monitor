import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Antigravity Token Monitor', version: '0.1.0' }, {});

const state = {
  data: null,
  activeTab: window.innerWidth >= 720 ? 'overview' : 'live',
  userPickedTab: false,
  range: '7d',
  selectedSessionId: '', // '' = auto-follow latest active session
  searchQuery: '',
  sortBy: 'recent',
  prefs: {
    refreshIntervalSec: 3,
    lowHitThreshold: 50,
    currency: 'USD',
    cnyRate: 7.2,
  },
  isRefreshing: false,
  lastError: '',
  lastFetchedLocal: '',
  timerId: null,
  connected: false,
};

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

function fmtCost(usd) {
  const v = Number(usd || 0);
  if (state.prefs.currency === 'CNY') {
    const cny = v * (state.prefs.cnyRate || 7.2);
    if (cny > 0 && cny < 0.01) return '<¥0.01';
    return '¥' + cny.toFixed(2);
  }
  if (v > 0 && v < 0.01) return '<$0.01';
  return '$' + v.toFixed(2);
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

function applySnapshot(snap) {
  if (!snap || typeof snap !== 'object') return;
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
  render();
}

function scheduleAutoRefresh() {
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  const sec = Number(state.prefs.refreshIntervalSec || 0);
  if (sec > 0 && state.connected) {
    state.timerId = setInterval(() => {
      if (!state.isRefreshing && !document.hidden) {
        refreshData();
      }
    }, sec * 1000);
  }
}

async function refreshData() {
  if (!state.connected || state.isRefreshing) return;
  const caps = app.getHostCapabilities?.();
  if (caps && caps.serverTools === false) return;

  state.isRefreshing = true;
  updateRefreshButton();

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
      applySnapshot(res.structuredContent);
    } else if (res?.isError) {
      state.lastError = '刷新失败，请稍后重试';
      render();
    }
  } catch (err) {
    state.lastError = `刷新异常: ${err?.message || err}`;
    render();
  } finally {
    state.isRefreshing = false;
    updateRefreshButton();
  }
}

async function updatePreferences(partial) {
  state.prefs = { ...state.prefs, ...partial };
  scheduleAutoRefresh();
  render();
  try {
    await app.callServerTool({
      name: 'save_preferences',
      arguments: partial,
    });
    if (partial.lowHitThreshold !== undefined) {
      await refreshData();
    }
  } catch {
    // Keep local UI state even if persist call fails
  }
}

function updateRefreshButton() {
  const btn = document.getElementById('btn-refresh');
  if (btn) {
    btn.disabled = state.isRefreshing;
    btn.textContent = state.isRefreshing ? '刷新中…' : '刷新';
  }
}

// ---------- SVG Charts ----------

function buildStepChartSvg(steps) {
  if (!steps || steps.length === 0) {
    return '<div class="empty-state">暂无步骤数据</div>';
  }
  const shown = steps.slice(-28);
  const W = 440;
  const H = 136;
  const padL = 34;
  const padR = 8;
  const padT = 12;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const gap = shown.length > 18 ? 3 : 5;
  const barW = Math.max(8, Math.floor((plotW - gap * (shown.length - 1)) / shown.length));
  const usedW = barW * shown.length + gap * (shown.length - 1);
  const startX = padL + Math.max(0, Math.floor((plotW - usedW) / 2));

  const y80 = padT + plotH * 0.2;
  const thr = state.prefs.lowHitThreshold;
  const yThr = padT + plotH * (1 - thr / 100);

  const labelStep = shown.length > 14 ? Math.ceil(shown.length / 8) : 1;

  const bars = shown
    .map((st, idx) => {
      const r = Number(st.hitRate || 0);
      const bh = Math.max(3, (r / 100) * plotH);
      const x = startX + idx * (barW + gap);
      const y = padT + (plotH - bh);
      const fill = st.isColdStart
        ? 'var(--color-text-tertiary, #71717a)'
        : rateColorCss(r);
      const showLabel = idx === 0 || idx === shown.length - 1 || idx % labelStep === 0;
      return `
        <g class="step-bar-group" data-step-idx="${idx}" style="cursor:pointer;">
          <rect x="${x}" y="${padT}" width="${barW}" height="${plotH}" rx="3" fill="transparent"></rect>
          <rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="3" fill="${fill}" opacity="0.92"></rect>
          ${st.coldAlert ? `<circle cx="${x + barW / 2}" cy="${Math.max(padT + 4, y - 5)}" r="3" fill="var(--color-text-danger, #f87171)"></circle>` : ''}
          ${showLabel ? `<text x="${x + barW / 2}" y="${H - 5}" text-anchor="middle" font-size="11" fill="var(--color-text-tertiary, #8b909a)">#${st.stepIndex}</text>` : ''}
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
      <line x1="${padL}" y1="${y80}" x2="${W - padR}" y2="${y80}" stroke="var(--color-border-primary, rgba(255,255,255,0.12))" stroke-dasharray="3 3" />
      <text x="0" y="${y80 + 4}" font-size="11" fill="var(--color-text-tertiary, #8b909a)">80%</text>
      <line x1="${padL}" y1="${yThr}" x2="${W - padR}" y2="${yThr}" stroke="var(--color-text-warning, #fbbf24)" stroke-opacity="0.45" stroke-dasharray="2 3" />
      <text x="0" y="${yThr + 4}" font-size="11" fill="var(--color-text-warning, #fbbf24)">${thr}%</text>
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--color-border-primary, rgba(255,255,255,0.12))" />
      ${bars}
    </svg>
  `;
}

function buildSeriesChartSvg(series) {
  if (!series || series.length === 0) {
    return '<div class="empty-state">该时间范围内暂无调用记录</div>';
  }
  const W = 520;
  const H = 175;
  const padL = 10;
  const padR = 10;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...series.map((x) => x.cacheRead + x.freshInput + x.output));
  const gap = series.length > 10 ? 8 : 14;
  const bw = Math.min(44, Math.max(12, Math.floor((plotW - gap * (series.length - 1)) / series.length)));
  const usedW = bw * series.length + gap * (series.length - 1);
  const startX = padL + Math.max(0, Math.floor((plotW - usedW) / 2));

  const cols = series
    .map((item, idx) => {
      const x = startX + idx * (bw + gap);
      const hCache = (item.cacheRead / maxVal) * plotH;
      const hFresh = (item.freshInput / maxVal) * plotH;
      const hOut = item.output > 0 ? Math.max(2, (item.output / maxVal) * plotH) : 0;
      const yCache = padT + plotH - hCache;
      const yFresh = yCache - hFresh;
      const yOut = Math.max(padT, yFresh - hOut);

      return `
        <g class="series-bar-group" data-series-idx="${idx}" style="cursor:pointer;">
          <rect x="${x}" y="${padT}" width="${bw}" height="${plotH}" rx="3" fill="transparent"></rect>
          <rect x="${x}" y="${yCache}" width="${bw}" height="${hCache}" rx="2" fill="var(--color-text-success, #34d399)" opacity="0.88"></rect>
          <rect x="${x}" y="${yFresh}" width="${bw}" height="${hFresh}" rx="2" fill="var(--color-text-info, #60a5fa)" opacity="0.92"></rect>
          <rect x="${x}" y="${yOut}" width="${bw}" height="${hOut}" rx="2" fill="var(--color-text-warning, #fbbf24)" opacity="0.95"></rect>
          <text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle" font-size="11" fill="var(--color-text-tertiary, #8b909a)">${esc(item.label)}</text>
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

// ---------- Tab Renderers ----------

function renderLiveTab() {
  const snap = state.data;
  const sel = snap?.selectedSession;
  const options = snap?.sessionOptions || [];

  const optionHtml = [
    `<option value="" ${state.selectedSessionId === '' ? 'selected' : ''}>⚡ 自动跟随最新活跃会话</option>`,
    ...options.map((o) => {
      const label = `[${o.shortId}] ${o.title} (${o.hitRate}% · ${o.stepCount}步)`;
      return `<option value="${esc(o.id)}" ${state.selectedSessionId === o.id ? 'selected' : ''}>${esc(label)}</option>`;
    }),
  ].join('');

  if (!sel) {
    return `
      <div class="card">
        <div class="empty-state">未在本地检测到 Antigravity 会话日志（transcript.jsonl）</div>
      </div>
    `;
  }

  const badgeText =
    sel.hitRate >= 80 ? '缓存高效' : sel.hitRate >= state.prefs.lowHitThreshold ? '命中一般' : '低命中警告';
  const badgeCls = rateClass(sel.hitRate);
  const freshPct = Math.max(0, 100 - sel.hitRate).toFixed(1);
  const shownSteps = sel.steps || [];

  const alertBanner =
    sel.coldAlertCount > 0
      ? `
        <div class="alert-box">
          <span class="color-warn" style="font-weight:700;">⚠</span>
          <div>
            <div><strong>检测到 ${sel.coldAlertCount} 次低命中 / 掉缓存告警</strong>（阈值 &lt; ${state.prefs.lowHitThreshold}%）</div>
            <div class="muted" style="font-size:11px;margin-top:2px;">
              告警步骤累计产生 <strong>${fmtTokens(sel.coldWastedTokens)}</strong> 未命中新增输入；可在下方步骤明细查看具体原因与闲置间隔。
            </div>
          </div>
        </div>
      `
      : '';

  const stepsHtml = [...shownSteps]
    .reverse()
    .slice(0, 25)
    .map((st) => {
      const gapText = fmtGap(st.gapSeconds);
      const rCls = st.isColdStart ? 'muted' : rateClass(st.hitRate);
      return `
        <div class="step-row ${st.coldAlert ? 'alert' : ''}">
          <div class="step-left">
            <div class="step-meta">
              <strong class="mono">#${st.stepIndex}</strong>
              <span class="subtle mono">${fmtTimeShort(st.createdAt)}</span>
              ${gapText ? `<span class="tag">间隔 ${gapText}</span>` : ''}
              <span class="tag">${esc(st.model)}</span>
              ${st.isColdStart ? `<span class="tag">首步冷启动</span>` : ''}
            </div>
            ${st.coldAlert ? `<div class="color-bad" style="font-size:11px;">⚠ ${esc(st.coldReason)}</div>` : ''}
          </div>
          <div class="step-right">
            <div class="mono" style="font-size:13px;font-weight:700;"><span class="${rCls}">${st.hitRate.toFixed(1)}%</span></div>
            <div class="mono subtle" style="font-size:11px;">新 ${fmtTokens(st.inputTokens)} · 缓 ${fmtTokens(st.cacheReadTokens)} · 出 ${fmtTokens(st.outputTokens)} · ${fmtCost(st.estimatedCostUsd)}</div>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <!-- Session Picker -->
      <div style="display:flex;gap:6px;align-items:center;">
        <select id="live-session-select" class="select-ctrl" style="flex:1;min-width:0;">
          ${optionHtml}
        </select>
      </div>

      <!-- Active Session Info + Hero Cache Card -->
      <div class="card">
        <div class="hero-row">
          <div style="min-width:0;">
            <div class="muted" style="font-size:11px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span>当前会话缓存命中率</span>
              <span class="tag">${esc(sel.project)}</span>
              <span class="tag">${esc(sel.primaryModel)}</span>
            </div>
            <div style="display:flex;align-items:baseline;gap:8px;margin-top:4px;flex-wrap:wrap;">
              <span class="hero-value tabular ${badgeCls}">${sel.hitRate.toFixed(1)}%</span>
              <span class="muted tabular" style="font-size:12px;">最近一步 ${sel.lastStepHitRate.toFixed(1)}%</span>
            </div>
          </div>
          <span class="badge ${badgeCls}">${badgeText}</span>
        </div>

        <div style="margin-top:10px;">
          <div class="progress-track">
            <div class="progress-seg-cache" style="width:${sel.hitRate}%"></div>
            <div class="progress-seg-fresh" style="width:${freshPct}%"></div>
          </div>
          <div class="legend-row">
            <span class="legend-item">
              <span class="dot-swatch" style="background:var(--color-text-success,#34d399);"></span>
              缓存读取 <strong class="mono">${sel.cacheRead.toLocaleString()}</strong>
            </span>
            <span class="legend-item">
              <span class="dot-swatch" style="background:var(--color-text-info,#60a5fa);"></span>
              新增输入 <strong class="mono">${sel.freshInput.toLocaleString()}</strong>
            </span>
          </div>
        </div>

        <!-- Cost Estimate Bar -->
        <div class="card-subtle" style="margin-top:10px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;font-size:12px;">
          <span>折算参考费用: <strong class="mono">${fmtCost(sel.estimatedCostUsd)}</strong></span>
          <span class="color-good">缓存已省: <strong class="mono">${fmtCost(sel.savedCostUsd)}</strong></span>
          <span class="subtle" style="font-size:11px;">(按公开 API 单价估算)</span>
        </div>
      </div>

      ${alertBanner}

      <!-- 4 KPI Tiles -->
      <div class="grid-4">
        <div class="card">
          <div class="kpi-label">总输入 (含缓存)</div>
          <div class="kpi-num mono">${fmtTokens(sel.totalInput)}</div>
          <div class="kpi-sub mono">新增 ${fmtTokens(sel.freshInput)}</div>
        </div>
        <div class="card">
          <div class="kpi-label">缓存读取</div>
          <div class="kpi-num mono color-good">${fmtTokens(sel.cacheRead)}</div>
          <div class="kpi-sub mono">占比 ${sel.hitRate.toFixed(1)}%</div>
        </div>
        <div class="card">
          <div class="kpi-label">总输出</div>
          <div class="kpi-num mono">${fmtTokens(sel.output)}</div>
          <div class="kpi-sub mono">均步 ${fmtTokens(Math.round(sel.output / Math.max(1, sel.stepCount)))}</div>
        </div>
        <div class="card">
          <div class="kpi-label">调用步数</div>
          <div class="kpi-num mono">${sel.stepCount} 步</div>
          <div class="kpi-sub">告警 ${sel.coldAlertCount} 次</div>
        </div>
      </div>

      <!-- Per-Step Chart -->
      <div class="card">
        <div class="card-header">
          <span class="card-title">每步缓存命中率波动</span>
          <span id="live-chart-hover" class="muted mono" style="font-size:11px;">悬停柱条查看详情</span>
        </div>
        ${buildStepChartSvg(shownSteps)}
      </div>

      <!-- Step List -->
      <div class="card">
        <div class="card-header">
          <span class="card-title">步骤明细（倒序，最近 ${Math.min(25, shownSteps.length)} 步）</span>
          <span class="subtle" style="font-size:11px;">会话: ${esc(sel.shortId)}</span>
        </div>
        <div class="step-list">
          ${stepsHtml}
        </div>
      </div>
    </div>
  `;
}

function renderOverviewTab() {
  const snap = state.data;
  if (!snap) return '';
  const s = snap.summary;
  const models = snap.models || [];
  const projects = snap.projects || [];
  const series = snap.series || [];

  const ranges = [
    { key: 'today', label: '今天' },
    { key: '7d', label: '近 7 天' },
    { key: '30d', label: '近 30 天' },
    { key: 'all', label: '全部' },
  ];

  const modelRows = models.length
    ? models
        .map(
          (m) => `
        <div class="breakdown-item">
          <div class="breakdown-top">
            <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.model)}</strong>
            <span class="mono muted">${fmtTokens(m.totalInput)} · <span class="${rateClass(m.hitRate)}" style="font-weight:700;">${m.hitRate.toFixed(1)}%</span> · ${fmtCost(m.estimatedCostUsd)}</span>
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
            <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.project)} <span class="subtle" style="font-weight:400;">(${p.sessions}会话)</span></strong>
            <span class="mono muted">${fmtTokens(p.totalInput)} · <span class="${rateClass(p.hitRate)}" style="font-weight:700;">${p.hitRate.toFixed(1)}%</span>${p.coldAlerts > 0 ? ` · <span class="color-bad">⚠${p.coldAlerts}</span>` : ''}</span>
          </div>
          <div class="bar-bg"><div class="bar-fill" style="width:${Math.max(2, p.sharePct)}%;background:var(--color-text-success,#34d399);"></div></div>
        </div>
      `
        )
        .join('')
    : '<div class="empty-state">暂无项目分组数据</div>';

  return `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <!-- Range Selector -->
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
        <div class="pill-group">
          ${ranges
            .map(
              (r) =>
                `<button class="pill ${state.range === r.key ? 'active' : ''}" data-range="${r.key}">${r.label}</button>`
            )
            .join('')}
        </div>
        <span class="subtle" style="font-size:11px;">费用为 API 公开参考价估算</span>
      </div>

      <!-- 4 Global KPI Cards -->
      <div class="grid-4">
        <div class="card">
          <div class="kpi-label">平均缓存命中率</div>
          <div class="kpi-num mono ${rateClass(s.avgHitRate)}">${s.avgHitRate.toFixed(1)}%</div>
          <div class="kpi-sub mono">复用 ${fmtTokens(s.totalCacheRead)}</div>
        </div>
        <div class="card">
          <div class="kpi-label">总输入 (含缓存)</div>
          <div class="kpi-num mono">${fmtTokens(s.totalInput)}</div>
          <div class="kpi-sub mono">新增 ${fmtTokens(s.totalFreshInput)} · 出 ${fmtTokens(s.totalOutput)}</div>
        </div>
        <div class="card">
          <div class="kpi-label">折算费用估算</div>
          <div class="kpi-num mono">${fmtCost(s.estimatedCostUsd)}</div>
          <div class="kpi-sub color-good mono">缓存省 ${fmtCost(s.savedCostUsd)}</div>
        </div>
        <div class="card">
          <div class="kpi-label">会话 / 步数</div>
          <div class="kpi-num mono">${s.sessionCount} / ${s.stepCount}</div>
          <div class="kpi-sub ${s.coldAlertCount > 0 ? 'color-warn' : ''}">掉缓存告警 ${s.coldAlertCount} 次</div>
        </div>
      </div>

      <!-- Stacked Time Series -->
      <div class="card">
        <div class="card-header">
          <span class="card-title">${state.range === 'today' ? '今日分时 Token 消耗' : 'Token 消耗趋势'}</span>
          <span id="overview-chart-hover" class="muted mono" style="font-size:11px;">悬停柱条查看详情</span>
        </div>
        ${buildSeriesChartSvg(series)}
        <div class="legend-row">
          <span class="legend-item"><span class="dot-swatch" style="background:var(--color-text-success,#34d399);"></span>缓存读取</span>
          <span class="legend-item"><span class="dot-swatch" style="background:var(--color-text-info,#60a5fa);"></span>新增输入</span>
          <span class="legend-item"><span class="dot-swatch" style="background:var(--color-text-warning,#fbbf24);"></span>输出</span>
        </div>
      </div>

      <!-- Model & Project Breakdown -->
      <div class="grid-split">
        <div class="card">
          <div class="card-header">
            <span class="card-title">按模型分组</span>
            <span class="subtle" style="font-size:11px;">${models.length} 个模型</span>
          </div>
          <div class="breakdown-list">${modelRows}</div>
        </div>

        <div class="card">
          <div class="card-header">
            <span class="card-title">按项目 / 工作区分组</span>
            <span class="subtle" style="font-size:11px;">${projects.length} 个分组</span>
          </div>
          <div class="breakdown-list">${projectRows}</div>
        </div>
      </div>
    </div>
  `;
}

function renderSessionsTab() {
  const snap = state.data;
  if (!snap) return '';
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

  const bodyHtml = rows.length
    ? rows
        .map(
          (r) => `
        <tr class="clickable session-row" data-session-id="${esc(r.id)}">
          <td class="mono subtle">${fmtDateTime(r.updatedAt)}</td>
          <td class="title-cell" title="${esc(r.title)}">
            <strong>${esc(r.title)}</strong>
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
        .join('')
    : `<tr><td colspan="10" class="empty-state">没有匹配的会话记录</td></tr>`;

  return `
    <div class="card" style="display:flex;flex-direction:column;gap:10px;">
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
        <input id="sess-search" type="search" class="input-ctrl" style="flex:1;min-width:160px;" placeholder="搜索会话标题 / ID / 项目 / 模型..." value="${esc(state.searchQuery)}" />
        <select id="sess-sort" class="select-ctrl">
          <option value="recent" ${state.sortBy === 'recent' ? 'selected' : ''}>按最近活跃</option>
          <option value="tokens" ${state.sortBy === 'tokens' ? 'selected' : ''}>按总输入最多</option>
          <option value="lowHit" ${state.sortBy === 'lowHit' ? 'selected' : ''}>按命中率最低</option>
          <option value="cost" ${state.sortBy === 'cost' ? 'selected' : ''}>按折算费用最高</option>
          <option value="alerts" ${state.sortBy === 'alerts' ? 'selected' : ''}>按掉缓存告警最多</option>
        </select>
      </div>
      <div class="subtle" style="font-size:11px;">点击任意会话行可立即跳转到「实时监控」查看每步缓存曲线（当前范围: ${esc(state.range)}，共 ${rows.length} 条）</div>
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
          <tbody>${bodyHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderSettingsTab() {
  const p = state.prefs;
  return `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <div class="card">
        <div class="card-header">
          <span class="card-title">监控偏好设置（自动持久化）</span>
        </div>

        <div class="setting-row">
          <div>
            <div style="font-weight:500;">自动刷新间隔</div>
            <div class="muted" style="font-size:11px;">定时轮询本地日志增量，几乎零 CPU 占用</div>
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
            <div style="font-weight:500;">低缓存命中告警阈值</div>
            <div class="muted" style="font-size:11px;">非首步且上轮上下文 ≥ 5K 时，低于此命中率即触发掉缓存告警</div>
          </div>
          <select id="pref-threshold" class="select-ctrl">
            ${[30, 40, 50, 60, 70, 80]
              .map((v) => `<option value="${v}" ${p.lowHitThreshold === v ? 'selected' : ''}>&lt; ${v}% 告警</option>`)
              .join('')}
          </select>
        </div>

        <div class="setting-row">
          <div>
            <div style="font-weight:500;">折算费用显示币种</div>
            <div class="muted" style="font-size:11px;">按公开 API 参考单价折算，CNY 按汇率 ${p.cnyRate} 换算</div>
          </div>
          <select id="pref-currency" class="select-ctrl">
            <option value="USD" ${p.currency === 'USD' ? 'selected' : ''}>美元 (USD $)</option>
            <option value="CNY" ${p.currency === 'CNY' ? 'selected' : ''}>人民币 (CNY ¥)</option>
          </select>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span class="card-title">折算单价参考说明（USD / 1M Tokens）</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>模型族</th>
                <th class="num-col">新增输入</th>
                <th class="num-col">缓存读取</th>
                <th class="num-col">输出</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Gemini Flagship (Neon / Pro / 4)</td><td class="num-col">$2.50</td><td class="num-col">$0.25</td><td class="num-col">$15.00</td></tr>
              <tr><td>Gemini Flash</td><td class="num-col">$0.50</td><td class="num-col">$0.05</td><td class="num-col">$3.00</td></tr>
              <tr><td>Gemini Flash Lite</td><td class="num-col">$0.15</td><td class="num-col">$0.015</td><td class="num-col">$0.60</td></tr>
              <tr><td>Claude Sonnet / Opus</td><td class="num-col">$3 / $15</td><td class="num-col">$0.3 / $1.5</td><td class="num-col">$15 / $75</td></tr>
            </tbody>
          </table>
        </div>
        <div class="subtle" style="font-size:11px;margin-top:8px;">
          注：Antigravity 订阅计划按配额制计费，以上金额仅基于公开 API 单价折算，用于直观衡量缓存节省比例与模型开销差异。
        </div>
      </div>
    </div>
  `;
}

// ---------- Main Render ----------

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  const isLive = state.prefs.refreshIntervalSec > 0;
  const tabContent =
    state.activeTab === 'live'
      ? renderLiveTab()
      : state.activeTab === 'overview'
        ? renderOverviewTab()
        : state.activeTab === 'sessions'
          ? renderSessionsTab()
          : renderSettingsTab();

  root.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <span class="live-dot ${isLive ? 'pulsing' : 'paused'}"></span>
        <span class="brand-title">Token &amp; 缓存监控</span>
        ${state.lastFetchedLocal ? `<span class="brand-meta mono">更新 ${state.lastFetchedLocal}</span>` : ''}
      </div>
      <div class="controls">
        <select id="top-interval" class="select-ctrl" title="自动刷新间隔">
          ${[
            [0, '手动'],
            [2, '2s'],
            [3, '3s'],
            [5, '5s'],
            [10, '10s'],
            [30, '30s'],
          ]
            .map(([v, label]) => `<option value="${v}" ${state.prefs.refreshIntervalSec === v ? 'selected' : ''}>刷新: ${label}</option>`)
            .join('')}
        </select>
        <button id="btn-refresh" class="btn" ${state.isRefreshing ? 'disabled' : ''}>${state.isRefreshing ? '刷新中…' : '刷新'}</button>
      </div>
    </div>

    ${state.lastError ? `<div class="alert-box"><span class="color-bad">!</span><span>${esc(state.lastError)}</span></div>` : ''}

    <div class="tabs">
      <button class="tab-btn ${state.activeTab === 'live' ? 'active' : ''}" data-tab="live">实时监控</button>
      <button class="tab-btn ${state.activeTab === 'overview' ? 'active' : ''}" data-tab="overview">全局总览</button>
      <button class="tab-btn ${state.activeTab === 'sessions' ? 'active' : ''}" data-tab="sessions">会话列表</button>
      <button class="tab-btn ${state.activeTab === 'settings' ? 'active' : ''}" data-tab="settings">设置</button>
    </div>

    <div id="tab-body">${tabContent}</div>
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      state.userPickedTab = true;
      render();
    });
  });

  const topInterval = document.getElementById('top-interval');
  if (topInterval) {
    topInterval.addEventListener('change', (e) => {
      updatePreferences({ refreshIntervalSec: Number(e.target.value) });
    });
  }

  const btnRefresh = document.getElementById('btn-refresh');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => refreshData());
  }

  // Live tab events
  const liveSelect = document.getElementById('live-session-select');
  if (liveSelect) {
    liveSelect.addEventListener('change', (e) => {
      state.selectedSessionId = e.target.value;
      refreshData();
    });
  }

  const shownSteps = (state.data?.selectedSession?.steps || []).slice(-28);
  document.querySelectorAll('.step-bar-group').forEach((g) => {
    g.addEventListener('mouseenter', () => {
      const idx = Number(g.dataset.stepIdx);
      const st = shownSteps[idx];
      const el = document.getElementById('live-chart-hover');
      if (st && el) {
        const extra = st.coldAlert ? ` · ⚠${st.coldReason}` : '';
        el.textContent = `#${st.stepIndex}: ${st.hitRate.toFixed(1)}% (缓 ${fmtTokens(st.cacheReadTokens)} / 新 ${fmtTokens(st.inputTokens)})${extra}`;
      }
    });
    g.addEventListener('mouseleave', () => {
      const el = document.getElementById('live-chart-hover');
      if (el) el.textContent = '悬停柱条查看详情';
    });
  });

  // Overview tab events
  document.querySelectorAll('.pill[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.range = btn.dataset.range;
      refreshData();
    });
  });

  const series = state.data?.series || [];
  document.querySelectorAll('.series-bar-group').forEach((g) => {
    g.addEventListener('mouseenter', () => {
      const idx = Number(g.dataset.seriesIdx);
      const item = series[idx];
      const el = document.getElementById('overview-chart-hover');
      if (item && el) {
        const tot = item.freshInput + item.cacheRead;
        const rate = tot > 0 ? ((item.cacheRead / tot) * 100).toFixed(1) : '0.0';
        el.textContent = `${item.label}: 命中 ${rate}% · 缓 ${fmtTokens(item.cacheRead)} / 新 ${fmtTokens(item.freshInput)} / 出 ${fmtTokens(item.output)}`;
      }
    });
    g.addEventListener('mouseleave', () => {
      const el = document.getElementById('overview-chart-hover');
      if (el) el.textContent = '悬停柱条查看详情';
    });
  });

  // Sessions tab events
  const searchEl = document.getElementById('sess-search');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      render();
      const ref = document.getElementById('sess-search');
      if (ref) {
        ref.focus();
        ref.setSelectionRange(ref.value.length, ref.value.length);
      }
    });
  }

  const sortEl = document.getElementById('sess-sort');
  if (sortEl) {
    sortEl.addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      render();
    });
  }

  document.querySelectorAll('.session-row').forEach((tr) => {
    tr.addEventListener('click', () => {
      state.selectedSessionId = tr.dataset.sessionId;
      state.activeTab = 'live';
      state.userPickedTab = true;
      refreshData();
    });
  });

  // Settings tab events
  const prefInterval = document.getElementById('pref-interval');
  if (prefInterval) {
    prefInterval.addEventListener('change', (e) => {
      updatePreferences({ refreshIntervalSec: Number(e.target.value) });
    });
  }

  const prefThreshold = document.getElementById('pref-threshold');
  if (prefThreshold) {
    prefThreshold.addEventListener('change', (e) => {
      updatePreferences({ lowHitThreshold: Number(e.target.value) });
    });
  }

  const prefCurrency = document.getElementById('pref-currency');
  if (prefCurrency) {
    prefCurrency.addEventListener('change', (e) => {
      updatePreferences({ currency: e.target.value });
    });
  }
}

// ---------- MCP Apps SDK Bootstrap ----------

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

app.ontoolinput = () => {
  if (!state.data) {
    const root = document.getElementById('root');
    if (root) root.innerHTML = '<div class="empty-state">正在统计本地 Token 与缓存数据...</div>';
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applySnapshot(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyThemeContext(ctx);
};

async function init() {
  await app.connect();
  state.connected = true;
  applyThemeContext(app.getHostContext());

  // Fallback fetch if host opens view without immediately delivering toolresult
  setTimeout(() => {
    if (!state.data) {
      refreshData();
    }
  }, 350);

  scheduleAutoRefresh();
}

init().catch((err) => {
  const root = document.getElementById('root');
  if (root) {
    root.innerHTML = `<div class="empty-state color-bad">MCP App 连接失败: ${esc(err?.message || err)}</div>`;
  }
});

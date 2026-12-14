import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DEFAULT_BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

// Public API reference rates (USD per 1M tokens) — for cost estimation only
const PRICING_RULES = [
  { match: /flash[-_]?lite/i, input: 0.15, cacheRead: 0.015, output: 0.60, label: 'Flash Lite Ref' },
  { match: /flash/i, input: 0.50, cacheRead: 0.05, output: 3.00, label: 'Flash Ref' },
  { match: /neon|argon|carbon|hydrogen|gemini.*pro|gemini-4|gemini-3/i, input: 2.50, cacheRead: 0.25, output: 15.00, label: 'Gemini Flagship Ref' },
  { match: /opus/i, input: 15.00, cacheRead: 1.50, output: 75.00, label: 'Claude Opus Ref' },
  { match: /sonnet/i, input: 3.00, cacheRead: 0.30, output: 15.00, label: 'Claude Sonnet Ref' },
  { match: /haiku/i, input: 0.80, cacheRead: 0.08, output: 4.00, label: 'Claude Haiku Ref' },
  { match: /gpt|o3|o4/i, input: 2.50, cacheRead: 0.625, output: 10.00, label: 'OpenAI Ref' },
];

const DEFAULT_PRICING = { input: 2.00, cacheRead: 0.20, output: 12.00, label: 'Default Ref' };

export function getModelPricing(modelName = '') {
  for (const rule of PRICING_RULES) {
    if (rule.match.test(modelName)) return rule;
  }
  return DEFAULT_PRICING;
}

function calcCostUsd(model, freshInput, cacheRead, output) {
  const p = getModelPricing(model);
  const actual = (freshInput * p.input + cacheRead * p.cacheRead + output * p.output) / 1_000_000;
  const withoutCache = ((freshInput + cacheRead) * p.input + output * p.output) / 1_000_000;
  return {
    actual,
    withoutCache,
    saved: Math.max(0, withoutCache - actual),
  };
}

function formatGap(sec) {
  if (sec >= 3600) return `${(sec / 3600).toFixed(1)}h`;
  if (sec >= 60) return `${(sec / 60).toFixed(1)}m`;
  return `${Math.round(sec)}s`;
}

function extractTitleFromUserContent(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw;
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (match) text = match[1];
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > 56 ? text.slice(0, 56) + '…' : text;
}

function inferProjectFromLine(d) {
  const candidates = [];
  if (Array.isArray(d.tool_calls)) {
    for (const tc of d.tool_calls) {
      if (tc?.args && typeof tc.args === 'object') {
        for (const v of Object.values(tc.args)) {
          if (typeof v === 'string') candidates.push(v);
        }
      }
    }
  }
  if (typeof d.content === 'string' && d.content.length < 4000) {
    const m = d.content.match(/Workspace(?:\s+Root)?:\s*([^\n<]+)/i);
    if (m) candidates.push(m[1].trim());
  }

  const containerNames = new Set([
    'Projects', 'projects', 'code', 'Code', 'dev', 'Dev',
    'workspace', 'Workspace', 'repos', 'Repos', 'work', 'Work',
    'src', 'Documents', 'Desktop',
  ]);

  for (const raw of candidates) {
    const clean = raw.replace(/^["']|["']$/g, '');
    if (!clean.startsWith('/') || clean.includes('/.gemini/') || clean.startsWith('/tmp/')) continue;
    const parts = clean.split('/').filter(Boolean);
    if (parts.length >= 3 && (parts[0] === 'Users' || parts[0] === 'home')) {
      if (parts.length >= 4 && containerNames.has(parts[2])) {
        return parts[3];
      }
      return parts[2];
    }
  }
  return null;
}

// Per-file parse cache: filepath -> { key: `${mtimeMs}:${size}`, parsed }
const fileCache = new Map();
let indexDirty = false;
let indexFlushTimer = null;
let indexFilePath = '';

export function initDiskIndex(dataDir) {
  if (!dataDir) return;
  indexFilePath = path.join(dataDir, 'session-index-v1.json');
  try {
    if (!fs.existsSync(indexFilePath)) return;
    const raw = JSON.parse(fs.readFileSync(indexFilePath, 'utf-8'));
    if (raw && typeof raw === 'object' && raw.entries) {
      for (const [fp, entry] of Object.entries(raw.entries)) {
        if (entry && entry.key && entry.parsed) {
          fileCache.set(fp, entry);
        }
      }
    }
  } catch {
    // Ignore corrupt cache file; will rebuild cleanly
  }
}

function scheduleIndexFlush() {
  if (!indexFilePath) return;
  indexDirty = true;
  if (indexFlushTimer) return;
  indexFlushTimer = setTimeout(() => {
    indexFlushTimer = null;
    if (!indexDirty) return;
    indexDirty = false;
    try {
      const entries = {};
      for (const [k, v] of fileCache.entries()) {
        entries[k] = v;
      }
      fs.mkdirSync(path.dirname(indexFilePath), { recursive: true });
      fs.writeFileSync(indexFilePath, JSON.stringify({ entries }), 'utf-8');
    } catch {
      // Non-fatal
    }
  }, 1500);
  indexFlushTimer.unref?.();
}

// Non-blocking ConversationService metadata cache (title / projectId / runState)
let convMetaCache = { fetchedAt: 0, inFlight: false, byId: new Map() };

export function refreshConversationMetaInBackground() {
  const now = Date.now();
  if (convMetaCache.inFlight || now - convMetaCache.fetchedAt < 20_000) {
    return;
  }
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) return;

  convMetaCache.inFlight = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  timer.unref?.();

  fetch(`http://${addr}/product.v1.ConversationService/ListConversations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify({ pageSize: 100, includeArchived: true }),
    signal: controller.signal,
  })
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((data) => {
      if (!data) return;
      const map = new Map();
      for (const c of data.conversations || []) {
        if (!c?.id) continue;
        map.set(c.id, {
          title: c.annotations?.title || c.state?.summary || '',
          projectId: c.metadata?.projectId || '',
          runState: c.state?.runState || '',
        });
      }
      convMetaCache.byId = map;
      convMetaCache.fetchedAt = Date.now();
    })
    .catch(() => {
      convMetaCache.fetchedAt = Date.now();
    })
    .finally(() => {
      clearTimeout(timer);
      convMetaCache.inFlight = false;
    });
}

function parseTranscriptFile(filePath, cid, stat) {
  const cacheKey = `${stat.mtimeMs}:${stat.size}`;
  const cached = fileCache.get(filePath);
  if (cached && cached.key === cacheKey) {
    return cached.parsed;
  }

  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }

  const lines = content.split('\n');
  let titleHint = '';
  let projectHint = null;
  const rawSteps = [];
  const modelCounts = new Map();

  for (const line of lines) {
    if (!line || line[0] !== '{') continue;

    // Fast pre-filter: skip JSON.parse on giant GENERIC/tool output lines (~95% of bytes)
    const isPlanner = line.includes('"PLANNER_RESPONSE"');
    const needUserTitle = !titleHint && line.includes('"USER_INPUT"');
    if (!isPlanner && !needUserTitle) continue;

    let d;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }

    if (!projectHint) {
      projectHint = inferProjectFromLine(d);
    }

    if (d.type === 'USER_INPUT' && !titleHint) {
      titleHint = extractTitleFromUserContent(d.content);
    }

    if (d.type === 'PLANNER_RESPONSE') {
      const inp = Number(d.input_tokens || 0);
      const cache = Number(d.cache_read_tokens || 0);
      const out = Number(d.output_tokens || 0);
      const model = String(d.model || 'unknown');
      const createdAt = d.created_at || new Date(stat.mtimeMs).toISOString();
      const tsMs = Date.parse(createdAt) || stat.mtimeMs;

      modelCounts.set(model, (modelCounts.get(model) || 0) + 1);
      rawSteps.push({
        stepIndex: d.step_index ?? rawSteps.length,
        createdAt,
        tsMs,
        model,
        inputTokens: inp,
        cacheReadTokens: cache,
        outputTokens: out,
      });
    }
  }

  let primaryModel = 'unknown';
  let maxCount = 0;
  for (const [m, c] of modelCounts.entries()) {
    if (c > maxCount) {
      maxCount = c;
      primaryModel = m;
    }
  }

  const parsed = {
    id: cid,
    shortId: cid.slice(0, 8),
    titleHint,
    projectHint,
    primaryModel,
    mtimeMs: stat.mtimeMs,
    updatedAt: new Date(stat.mtimeMs).toISOString(),
    startedAt: rawSteps.length > 0 ? rawSteps[0].createdAt : new Date(stat.birthtimeMs || stat.mtimeMs).toISOString(),
    rawSteps,
  };

  fileCache.set(filePath, { key: cacheKey, parsed });
  scheduleIndexFlush();
  return parsed;
}

function enrichSteps(rawSteps, lowHitThreshold) {
  let prevTsMs = null;
  let prevTotalIn = 0;

  return rawSteps.map((st, idx) => {
    const totalInput = st.inputTokens + st.cacheReadTokens;
    const hitRate = totalInput > 0 ? (st.cacheReadTokens / totalInput) * 100 : 0;
    const gapSeconds = prevTsMs !== null ? Math.max(0, (st.tsMs - prevTsMs) / 1000) : 0;

    const isColdStart = idx === 0;
    let coldAlert = false;
    let coldReason = '';

    if (idx > 0 && prevTotalIn >= 5000 && hitRate < lowHitThreshold) {
      coldAlert = true;
      if (gapSeconds >= 270 && st.cacheReadTokens < prevTotalIn * 0.4) {
        coldReason = `闲置 ${formatGap(gapSeconds)} · 缓存可能已过期`;
      } else if (st.cacheReadTokens === 0) {
        coldReason = '缓存完全失效 · 全量重算';
      } else {
        coldReason = '大块新增输入或前缀变化 · 命中骤降';
      }
    }

    const cost = calcCostUsd(st.model, st.inputTokens, st.cacheReadTokens, st.outputTokens);

    prevTsMs = st.tsMs;
    prevTotalIn = totalInput;

    return {
      ...st,
      totalInput,
      hitRate: Number(hitRate.toFixed(1)),
      gapSeconds: Math.round(gapSeconds),
      isColdStart,
      coldAlert,
      coldReason,
      estimatedCostUsd: cost.actual,
      withoutCacheCostUsd: cost.withoutCache,
      savedCostUsd: cost.saved,
    };
  });
}

function getRangeCutoffMs(range) {
  const now = new Date();
  if (range === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.getTime();
  }
  if (range === '7d') return Date.now() - 7 * 86400_000;
  if (range === '30d') return Date.now() - 30 * 86400_000;
  return 0;
}

function formatLocalDateKey(tsMs) {
  const d = new Date(tsMs);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

function formatLocalHourKey(tsMs) {
  const d = new Date(tsMs);
  return `${String(d.getHours()).padStart(2, '0')}:00`;
}

export function scanAllSessions({ brainDir = process.env.AGY_BRAIN_DIR || DEFAULT_BRAIN_DIR, lowHitThreshold = 50 } = {}) {
  // Never block on HTTP metadata fetch; kick off background refresh if stale
  refreshConversationMetaInBackground();
  const convMeta = convMetaCache.byId;
  const sessions = [];

  if (!fs.existsSync(brainDir)) {
    return sessions;
  }

  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return sessions;
  }

  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const cid = ent.name;
    const transcriptPath = path.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
    let stat;
    try {
      stat = fs.statSync(transcriptPath);
    } catch {
      continue;
    }
    const parsed = parseTranscriptFile(transcriptPath, cid, stat);
    if (!parsed || parsed.rawSteps.length === 0) continue;

    const meta = convMeta.get(cid);
    const title = (meta?.title || parsed.titleHint || `会话 ${parsed.shortId}`).trim();
    const project = (meta?.projectId || parsed.projectHint || '未分组').trim();
    const runState = meta?.runState || '';

    const steps = enrichSteps(parsed.rawSteps, lowHitThreshold);
    let freshInput = 0;
    let cacheRead = 0;
    let output = 0;
    let coldAlertCount = 0;
    let coldWastedTokens = 0;
    let estimatedCostUsd = 0;
    let withoutCacheCostUsd = 0;
    let savedCostUsd = 0;

    for (const s of steps) {
      freshInput += s.inputTokens;
      cacheRead += s.cacheReadTokens;
      output += s.outputTokens;
      estimatedCostUsd += s.estimatedCostUsd;
      withoutCacheCostUsd += s.withoutCacheCostUsd;
      savedCostUsd += s.savedCostUsd;
      if (s.coldAlert) {
        coldAlertCount += 1;
        coldWastedTokens += s.inputTokens;
      }
    }

    const totalInput = freshInput + cacheRead;
    const hitRate = totalInput > 0 ? Number(((cacheRead / totalInput) * 100).toFixed(1)) : 0;
    const lastStep = steps[steps.length - 1];

    sessions.push({
      id: cid,
      shortId: parsed.shortId,
      title,
      project,
      runState,
      primaryModel: parsed.primaryModel,
      mtimeMs: parsed.mtimeMs,
      updatedAt: parsed.updatedAt,
      startedAt: parsed.startedAt,
      stepCount: steps.length,
      freshInput,
      cacheRead,
      totalInput,
      output,
      hitRate,
      lastStepHitRate: lastStep ? lastStep.hitRate : 0,
      lastStepColdAlert: lastStep ? lastStep.coldAlert : false,
      coldAlertCount,
      coldWastedTokens,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(4)),
      withoutCacheCostUsd: Number(withoutCacheCostUsd.toFixed(4)),
      savedCostUsd: Number(savedCostUsd.toFixed(4)),
      steps,
    });
  }

  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return sessions;
}

export function prewarmCache({ dataDir, brainDir } = {}) {
  initDiskIndex(dataDir);
  refreshConversationMetaInBackground();
  try {
    scanAllSessions({ brainDir });
  } catch {
    // Non-fatal
  }
}

export function buildDashboardSnapshot({
  range = '7d',
  sessionId = '',
  currentConversationId = '',
  lowHitThreshold = 50,
  prefs = {},
  brainDir,
} = {}) {
  const allSessions = scanAllSessions({ brainDir, lowHitThreshold });
  const cutoffMs = getRangeCutoffMs(range);

  let totalFreshInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalSteps = 0;
  let coldAlertCount = 0;
  let coldWastedTokens = 0;
  let estimatedCostUsd = 0;
  let withoutCacheCostUsd = 0;
  let savedCostUsd = 0;
  let activeSessionCount = 0;

  const bucketMap = new Map();
  const modelMap = new Map();
  const projectMap = new Map();
  const rangeSessions = [];

  for (const sess of allSessions) {
    const stepsInRange = cutoffMs > 0 ? sess.steps.filter((s) => s.tsMs >= cutoffMs) : sess.steps;
    if (stepsInRange.length === 0) continue;

    activeSessionCount += 1;
    let sFresh = 0, sCache = 0, sOut = 0, sAlerts = 0, sCost = 0, sSaved = 0;

    for (const st of stepsInRange) {
      totalFreshInput += st.inputTokens;
      totalCacheRead += st.cacheReadTokens;
      totalOutput += st.outputTokens;
      totalSteps += 1;
      estimatedCostUsd += st.estimatedCostUsd;
      withoutCacheCostUsd += st.withoutCacheCostUsd;
      savedCostUsd += st.savedCostUsd;

      sFresh += st.inputTokens;
      sCache += st.cacheReadTokens;
      sOut += st.outputTokens;
      sCost += st.estimatedCostUsd;
      sSaved += st.savedCostUsd;

      if (st.coldAlert) {
        coldAlertCount += 1;
        coldWastedTokens += st.inputTokens;
        sAlerts += 1;
      }

      const bKey = range === 'today' ? formatLocalHourKey(st.tsMs) : formatLocalDateKey(st.tsMs);
      const b = bucketMap.get(bKey) || { label: bKey, sortTs: st.tsMs, freshInput: 0, cacheRead: 0, output: 0, steps: 0 };
      b.freshInput += st.inputTokens;
      b.cacheRead += st.cacheReadTokens;
      b.output += st.outputTokens;
      b.steps += 1;
      b.sortTs = Math.min(b.sortTs, st.tsMs);
      bucketMap.set(bKey, b);

      const m = modelMap.get(st.model) || {
        model: st.model,
        freshInput: 0,
        cacheRead: 0,
        output: 0,
        steps: 0,
        estimatedCostUsd: 0,
        savedCostUsd: 0,
      };
      m.freshInput += st.inputTokens;
      m.cacheRead += st.cacheReadTokens;
      m.output += st.outputTokens;
      m.steps += 1;
      m.estimatedCostUsd += st.estimatedCostUsd;
      m.savedCostUsd += st.savedCostUsd;
      modelMap.set(st.model, m);
    }

    const p = projectMap.get(sess.project) || {
      project: sess.project,
      sessions: 0,
      freshInput: 0,
      cacheRead: 0,
      output: 0,
      coldAlerts: 0,
      estimatedCostUsd: 0,
    };
    p.sessions += 1;
    p.freshInput += sFresh;
    p.cacheRead += sCache;
    p.output += sOut;
    p.coldAlerts += sAlerts;
    p.estimatedCostUsd += sCost;
    projectMap.set(sess.project, p);

    const sTotIn = sFresh + sCache;
    rangeSessions.push({
      id: sess.id,
      shortId: sess.shortId,
      title: sess.title,
      project: sess.project,
      runState: sess.runState,
      primaryModel: sess.primaryModel,
      updatedAt: sess.updatedAt,
      stepCount: stepsInRange.length,
      freshInput: sFresh,
      cacheRead: sCache,
      totalInput: sTotIn,
      output: sOut,
      hitRate: sTotIn > 0 ? Number(((sCache / sTotIn) * 100).toFixed(1)) : 0,
      coldAlertCount: sAlerts,
      estimatedCostUsd: Number(sCost.toFixed(4)),
      savedCostUsd: Number(sSaved.toFixed(4)),
    });
  }

  const totalInput = totalFreshInput + totalCacheRead;
  const avgHitRate = totalInput > 0 ? Number(((totalCacheRead / totalInput) * 100).toFixed(1)) : 0;

  const series = Array.from(bucketMap.values())
    .sort((a, b) => a.sortTs - b.sortTs)
    .slice(-14)
    .map(({ label, freshInput, cacheRead, output, steps }) => ({
      label,
      freshInput,
      cacheRead,
      output,
      steps,
    }));

  const models = Array.from(modelMap.values())
    .map((m) => {
      const mTotIn = m.freshInput + m.cacheRead;
      return {
        ...m,
        totalInput: mTotIn,
        hitRate: mTotIn > 0 ? Number(((m.cacheRead / mTotIn) * 100).toFixed(1)) : 0,
        sharePct: totalInput > 0 ? Number(((mTotIn / totalInput) * 100).toFixed(1)) : 0,
        estimatedCostUsd: Number(m.estimatedCostUsd.toFixed(4)),
        savedCostUsd: Number(m.savedCostUsd.toFixed(4)),
      };
    })
    .sort((a, b) => b.totalInput - a.totalInput);

  const projects = Array.from(projectMap.values())
    .map((p) => {
      const pTotIn = p.freshInput + p.cacheRead;
      return {
        ...p,
        totalInput: pTotIn,
        hitRate: pTotIn > 0 ? Number(((p.cacheRead / pTotIn) * 100).toFixed(1)) : 0,
        sharePct: totalInput > 0 ? Number(((pTotIn / totalInput) * 100).toFixed(1)) : 0,
        estimatedCostUsd: Number(p.estimatedCostUsd.toFixed(4)),
      };
    })
    .sort((a, b) => b.totalInput - a.totalInput);

  const explicitId = String(sessionId || '').trim();
  const currentCid = String(currentConversationId || '').trim();

  let activeSess = null;
  let currentConversationEmpty = false;

  if (explicitId) {
    activeSess = allSessions.find((s) => s.id === explicitId) || null;
    if (!activeSess && currentCid) {
      activeSess = allSessions.find((s) => s.id === currentCid) || null;
    }
    if (!activeSess && allSessions.length > 0) {
      activeSess = allSessions[0];
    }
  } else if (currentCid) {
    activeSess = allSessions.find((s) => s.id === currentCid) || null;
    if (!activeSess) {
      currentConversationEmpty = true;
    }
  } else if (allSessions.length > 0) {
    activeSess = allSessions[0];
  }

  const selectedSession = activeSess
    ? {
        id: activeSess.id,
        shortId: activeSess.shortId,
        title: activeSess.title,
        project: activeSess.project,
        runState: activeSess.runState,
        primaryModel: activeSess.primaryModel,
        updatedAt: activeSess.updatedAt,
        stepCount: activeSess.stepCount,
        freshInput: activeSess.freshInput,
        cacheRead: activeSess.cacheRead,
        totalInput: activeSess.totalInput,
        output: activeSess.output,
        hitRate: activeSess.hitRate,
        lastStepHitRate: activeSess.lastStepHitRate,
        coldAlertCount: activeSess.coldAlertCount,
        coldWastedTokens: activeSess.coldWastedTokens,
        estimatedCostUsd: activeSess.estimatedCostUsd,
        withoutCacheCostUsd: activeSess.withoutCacheCostUsd,
        savedCostUsd: activeSess.savedCostUsd,
        steps: activeSess.steps.slice(-500),
      }
    : null;

  const optionBase = allSessions.slice(0, 30);
  if (currentCid && !optionBase.some((s) => s.id === currentCid)) {
    const cur = allSessions.find((s) => s.id === currentCid);
    if (cur) optionBase.unshift(cur);
  }
  const sessionOptions = optionBase.map((s) => ({
    id: s.id,
    shortId: s.shortId,
    title: s.title,
    project: s.project,
    primaryModel: s.primaryModel,
    hitRate: s.hitRate,
    stepCount: s.stepCount,
    updatedAt: s.updatedAt,
    coldAlertCount: s.coldAlertCount,
  }));

  return {
    generatedAt: new Date().toISOString(),
    range,
    lowHitThreshold,
    prefs,
    currentConversationId: currentCid,
    currentConversationEmpty,
    followMode: explicitId ? 'manual' : currentCid ? 'current' : 'latest',
    summary: {
      totalFreshInput,
      totalCacheRead,
      totalInput,
      totalOutput,
      avgHitRate,
      sessionCount: activeSessionCount,
      stepCount: totalSteps,
      coldAlertCount,
      coldWastedTokens,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(4)),
      withoutCacheCostUsd: Number(withoutCacheCostUsd.toFixed(4)),
      savedCostUsd: Number(savedCostUsd.toFixed(4)),
    },
    series,
    models,
    projects,
    sessions: rangeSessions.slice(0, 50),
    sessionOptions,
    selectedSession,
  };
}

import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { buildDashboardSnapshot, prewarmCache } from './dataEngine.mjs';
import { initPricingCache, refreshPricingFromOfficial } from './pricingEngine.mjs';
import { ensureTodayFxRate, getFxSnapshot, initFxCache } from './fxEngine.mjs';

const APP_URI = 'ui://token-monitor/app.html';
const DEFAULT_PREFS = {
  refreshIntervalSec: 3,
  lowHitThreshold: 50,
  currency: 'USD',
  cnyRate: 6.7,
  stepWindow: 24,
};

function parseArgs(argv) {
  const opts = { dataDir: '', htmlPath: '' };
  for (const arg of argv) {
    if (arg.startsWith('--data_dir=')) opts.dataDir = arg.slice('--data_dir='.length);
    if (arg.startsWith('--html_path=')) opts.htmlPath = arg.slice('--html_path='.length);
  }
  return opts;
}

const CLI_OPTS = parseArgs(process.argv.slice(2));
const DATA_DIR = CLI_OPTS.dataDir || process.env.TOKEN_MONITOR_DATA_DIR || path.join(process.cwd(), '.data');
const HTML_PATH =
  CLI_OPTS.htmlPath ||
  process.env.TOKEN_MONITOR_APP_HTML ||
  path.join(__dirname, 'app.html');

function prefsFilePath() {
  return path.join(DATA_DIR, 'prefs.json');
}

function loadPrefs() {
  const liveRate = getFxSnapshot().rate;
  try {
    const raw = fs.readFileSync(prefsFilePath(), 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      refreshIntervalSec: Number.isFinite(parsed.refreshIntervalSec) ? parsed.refreshIntervalSec : DEFAULT_PREFS.refreshIntervalSec,
      lowHitThreshold: Number.isFinite(parsed.lowHitThreshold) ? parsed.lowHitThreshold : DEFAULT_PREFS.lowHitThreshold,
      currency: parsed.currency === 'CNY' ? 'CNY' : 'USD',
      cnyRate: liveRate,
      stepWindow: [0, 12, 24, 48, 96].includes(Number(parsed.stepWindow)) ? Number(parsed.stepWindow) : DEFAULT_PREFS.stepWindow,
    };
  } catch {
    return { ...DEFAULT_PREFS, cnyRate: liveRate };
  }
}

function savePrefs(partial) {
  const current = loadPrefs();
  const next = {
    refreshIntervalSec:
      partial.refreshIntervalSec !== undefined
        ? Math.max(0, Math.min(300, Math.round(Number(partial.refreshIntervalSec))))
        : current.refreshIntervalSec,
    lowHitThreshold:
      partial.lowHitThreshold !== undefined
        ? Math.max(10, Math.min(95, Math.round(Number(partial.lowHitThreshold))))
        : current.lowHitThreshold,
    currency: partial.currency === 'CNY' || partial.currency === 'USD' ? partial.currency : current.currency,
    cnyRate:
      partial.cnyRate !== undefined && Number(partial.cnyRate) > 0
        ? Number(partial.cnyRate)
        : current.cnyRate,
    stepWindow:
      partial.stepWindow !== undefined && [0, 12, 24, 48, 96].includes(Number(partial.stepWindow))
        ? Number(partial.stepWindow)
        : current.stepWindow,
  };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(prefsFilePath(), JSON.stringify(next, null, 2), 'utf-8');
  } catch {
    // Non-fatal if data dir is read-only
  }
  return next;
}

function formatSummaryText(snap) {
  const s = snap.summary;
  const sel = snap.selectedSession;
  const lines = [
    `Antigravity Token & 缓存监控 (${snap.range}):`,
    `- 范围内汇总: 总输入 ${s.totalInput.toLocaleString()} (缓存读取 ${s.totalCacheRead.toLocaleString()}, 新增 ${s.totalFreshInput.toLocaleString()}), 输出 ${s.totalOutput.toLocaleString()}, 平均缓存命中率 ${s.avgHitRate}%, 折算费用约 $${s.estimatedCostUsd.toFixed(2)} (缓存节省约 $${s.savedCostUsd.toFixed(2)}), 掉缓存告警 ${s.coldAlertCount} 次`,
  ];
  if (sel) {
    const sessLabel =
      snap.currentConversationId && sel.id === snap.currentConversationId
        ? '当前会话'
        : snap.followMode === 'manual'
          ? '所选会话'
          : '最新活跃会话';
    lines.push(
      `- ${sessLabel} [${sel.shortId}] (${sel.title}): ${sel.stepCount} 步, 缓存命中率 ${sel.hitRate}%, 最近一步 ${sel.lastStepHitRate}%, 总输入 ${sel.totalInput.toLocaleString()}, 输出 ${sel.output.toLocaleString()}`
    );
  }
  return lines.join('\n');
}

const server = new McpServer({
  name: 'token-monitor',
  version: '0.2.3',
});

let cachedHtml = { mtimeMs: 0, text: '' };

function readAppHtmlCached() {
  try {
    const st = fs.statSync(HTML_PATH);
    if (cachedHtml.text && cachedHtml.mtimeMs === st.mtimeMs) {
      return cachedHtml.text;
    }
    const text = fs.readFileSync(HTML_PATH, 'utf-8');
    cachedHtml = { mtimeMs: st.mtimeMs, text };
    return text;
  } catch {
    return fs.readFileSync(HTML_PATH, 'utf-8');
  }
}

// Load cached official pricing & bank FX rate immediately (fast, small JSON)
initPricingCache(DATA_DIR);
initFxCache(DATA_DIR);

// 1. Register MCP App UI HTML resource
server.registerResource(
  'token-monitor-app',
  APP_URI,
  {
    title: 'Antigravity Token & Cache Monitor UI',
    description: 'Interactive real-time Token usage and prompt cache hit rate dashboard for Antigravity.',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const html = readAppHtmlCached();
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  }
);

function extractCurrentConversationId(extra) {
  const meta = extra?._meta;
  if (!meta || typeof meta !== 'object') return '';
  const cid =
    meta['antigravity.google/conversation_id'] ||
    meta['antigravity.google/root_conversation_id'];
  return typeof cid === 'string' ? cid.trim() : '';
}

// 2. Main entrypoint tool (aux_pane + global + inline)
server.registerTool(
  'open_token_monitor',
  {
    title: 'Token 监控',
    description: '打开 Antigravity Token 消耗与缓存命中率实时监控面板，支持右侧常驻与全页仪表盘。',
    inputSchema: {
      range: z.enum(['today', '7d', '30d', 'all']).optional().describe('统计时间范围，默认 7d'),
      sessionId: z.string().optional().describe('指定要查看的会话 ID，留空则自动跟随当前会话（全局视图下显示最新活跃会话）'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Token 监控' },
          { type: 'global', title: 'Token 监控' },
        ],
      },
    },
  },
  async (args = {}, extra = {}) => {
    const prefs = loadPrefs();
    const range = args?.range || '7d';
    const snapshot = await buildDashboardSnapshot({
      range,
      sessionId: args?.sessionId || '',
      currentConversationId: extractCurrentConversationId(extra),
      lowHitThreshold: prefs.lowHitThreshold,
      prefs,
    });
    return {
      content: [{ type: 'text', text: formatSummaryText(snapshot) }],
      structuredContent: snapshot,
    };
  }
);

// 3. App-only polling & query tool (hidden from model context)
server.registerTool(
  'get_dashboard_data',
  {
    title: 'Refresh Token Monitor Data',
    description: 'App-only tool to fetch live token consumption and cache hit rate metrics.',
    inputSchema: {
      range: z.enum(['today', '7d', '30d', 'all']).optional(),
      sessionId: z.string().optional(),
      lowHitThreshold: z.number().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}, extra = {}) => {
    const prefs = loadPrefs();
    const threshold = args?.lowHitThreshold ?? prefs.lowHitThreshold;
    const snapshot = await buildDashboardSnapshot({
      range: args?.range || '7d',
      sessionId: args?.sessionId || '',
      currentConversationId: extractCurrentConversationId(extra),
      lowHitThreshold: threshold,
      prefs,
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: snapshot,
    };
  }
);

// 4. App-only preference persistence tool
server.registerTool(
  'save_preferences',
  {
    title: 'Save Token Monitor Preferences',
    description: 'App-only tool to persist refresh interval, alert threshold, and currency settings.',
    inputSchema: {
      refreshIntervalSec: z.number().min(0).max(300).optional(),
      lowHitThreshold: z.number().min(10).max(95).optional(),
      currency: z.enum(['USD', 'CNY']).optional(),
      cnyRate: z.number().positive().optional(),
      stepWindow: z.union([z.literal(0), z.literal(12), z.literal(24), z.literal(48), z.literal(96)]).optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const saved = savePrefs(args || {});
    return {
      content: [{ type: 'text', text: JSON.stringify(saved) }],
      structuredContent: { prefs: saved },
    };
  }
);

// 5. App-only live official pricing refresh tool
server.registerTool(
  'refresh_pricing',
  {
    title: 'Refresh Official Model Pricing',
    description: 'App-only tool to fetch latest official API model pricing from Google/Anthropic docs and recompute costs.',
    inputSchema: {
      range: z.enum(['today', '7d', '30d', 'all']).optional(),
      sessionId: z.string().optional(),
      lowHitThreshold: z.number().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}, extra = {}) => {
    const [refreshResult, fxResult] = await Promise.all([
      refreshPricingFromOfficial(),
      ensureTodayFxRate(),
    ]);
    const prefs = loadPrefs();
    const threshold = args?.lowHitThreshold ?? prefs.lowHitThreshold;
    const snapshot = await buildDashboardSnapshot({
      range: args?.range || '7d',
      sessionId: args?.sessionId || '',
      currentConversationId: extractCurrentConversationId(extra),
      lowHitThreshold: threshold,
      prefs,
    });
    return {
      content: [
        {
          type: 'text',
          text: refreshResult.ok
            ? `Refreshed ${refreshResult.updatedCount} models from ${refreshResult.sources.join(', ')}`
            : `Pricing refresh failed: ${refreshResult.error}`,
        },
      ],
      structuredContent: {
        pricingRefresh: refreshResult,
        fxRefresh: fxResult,
        snapshot,
      },
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Pre-warm HTML & session index in background after handshake so first open is instant
  setImmediate(() => {
    try { readAppHtmlCached(); } catch {}
    prewarmCache({ dataDir: DATA_DIR });
  });
}

main().catch((err) => {
  console.error('[token-monitor] fatal error:', err);
  process.exit(1);
});

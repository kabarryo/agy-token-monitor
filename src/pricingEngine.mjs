import fs from 'node:fs';
import path from 'node:path';

export const BASELINE_DATE = '2026-12-14';

const GOOGLE_PRICING_URL = 'https://ai.google.dev/gemini-api/docs/pricing.md.txt';
const ANTHROPIC_PRICING_URL = 'https://platform.claude.com/docs/en/about-claude/pricing.md';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

// Built-in official API pricing baseline (USD per 1M tokens), aligned with Antigravity 2.40.0
// Verified against ai.google.dev/gemini-api/docs/pricing & platform.claude.com/docs/en/about-claude/pricing
const MODEL_DEFINITIONS = [
  // --- Current Antigravity 2.40.0 models (shown in Settings pricing reference table) ---
  {
    id: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    shortNote: '含 Argon',
    provider: 'google',
    inAntigravity: true,
    googleHeadingIds: ['gemini-4-carbon', 'gemini-4-argon'],
    openRouterId: 'google/gemini-4-carbon',
    patterns: [/gemini[-_]?4[-_]?(?:carbon|argon)/i],
    input: 4.0,
    cacheRead: 0.2,
    output: 20.0,
  },
  {
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    shortNote: '',
    provider: 'google',
    inAntigravity: true,
    googleHeadingIds: ['gemini-4-neon'],
    openRouterId: 'google/gemini-4-neon',
    patterns: [/gemini[-_]?4[-_]?neon/i],
    input: 3.0,
    cacheRead: 0.15,
    output: 15.0,
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    shortNote: '',
    provider: 'google',
    inAntigravity: true,
    googleHeadingIds: ['gemini-4-hydrogen'],
    openRouterId: 'google/gemini-4-hydrogen',
    patterns: [/gemini[-_]?4[-_]?hydrogen/i],
    input: 1.5,
    cacheRead: 0.075,
    output: 7.5,
  },
  {
    id: 'gemini-3.8-flash',
    name: 'Gemini 3.8 / 3.6 Flash',
    shortNote: '含 3.7',
    provider: 'google',
    inAntigravity: true,
    googleHeadingIds: ['gemini-3.8-flash', 'gemini-3.6-flash'],
    openRouterId: 'google/gemini-3.7-flash',
    patterns: [/gemini[-_]?3[._-]?[678][-_]?flash(?!.*lite)/i],
    input: 0.75,
    cacheRead: 0.075,
    output: 3.75,
    scheduledChange: {
      effectiveDate: '2027-01-01',
      input: 1.5,
      cacheRead: 0.15,
      output: 7.5,
    },
  },
  {
    id: 'gemini-3.1-pro',
    name: 'Gemini 3.1 Pro',
    shortNote: '≤200K',
    provider: 'google',
    inAntigravity: true,
    googleHeadingIds: ['gemini-3.1-pro-preview', 'gemini-3.1-pro'],
    openRouterId: 'google/gemini-3.1-pro-preview',
    patterns: [/gemini[-_]?3[._-]?1[-_]?pro/i],
    input: 2.0,
    cacheRead: 0.2,
    output: 12.0,
    longContext: {
      threshold: 200_000,
      input: 4.0,
      cacheRead: 0.4,
      output: 18.0,
    },
  },
  {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash-Lite',
    shortNote: '子代理',
    provider: 'google',
    inAntigravity: true,
    googleHeadingIds: ['gemini-3.5-flash-lite'],
    openRouterId: 'google/gemini-3.5-flash-lite',
    patterns: [/gemini[-_]?3[._-]?5[-_]?flash[-_]?lite/i],
    input: 0.3,
    cacheRead: 0.03,
    output: 2.5,
  },
  {
    id: 'claude-opus-5.5',
    name: 'Claude Opus 5.5',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: true,
    anthropicNames: ['Claude Opus 5.5'],
    openRouterId: 'anthropic/claude-opus-5.5',
    patterns: [/claude[-_]?opus[-_]?5[._-]5/i],
    input: 4.0,
    cacheRead: 0.2,
    output: 20.0,
  },
  {
    id: 'claude-sonnet-5.5',
    name: 'Claude Sonnet 5.5',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: true,
    anthropicNames: ['Claude Sonnet 5.5'],
    openRouterId: 'anthropic/claude-sonnet-5.5',
    patterns: [/claude[-_]?sonnet[-_]?5[._-]5/i],
    input: 2.0,
    cacheRead: 0.1,
    output: 10.0,
  },

  // --- Additional / legacy / partner models (accurately priced when seen in logs) ---
  {
    id: 'claude-fable-5.2',
    name: 'Claude Fable 5.2',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: false,
    anthropicNames: ['Claude Fable 5.2'],
    openRouterId: 'anthropic/claude-fable-5.2',
    patterns: [/claude[-_]?fable[-_]?5[._-]2/i],
    input: 8.0,
    cacheRead: 0.2,
    output: 40.0,
  },
  {
    id: 'claude-haiku-5.5',
    name: 'Claude Haiku 5.5',
    shortNote: '≤100K',
    provider: 'anthropic',
    inAntigravity: false,
    anthropicNames: ['Claude Haiku 5.5'],
    openRouterId: 'anthropic/claude-haiku-5.5',
    patterns: [/claude[-_]?haiku[-_]?5[._-]5/i],
    input: 0.1,
    cacheRead: 0.01,
    output: 0.5,
    longContext: {
      threshold: 100_000,
      input: 0.5,
      cacheRead: 0.05,
      output: 2.5,
    },
  },
  {
    id: 'claude-opus-4.6',
    name: 'Claude Opus 4.5–5',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: false,
    anthropicNames: ['Claude Opus 5', 'Claude Opus 4.8', 'Claude Opus 4.7', 'Claude Opus 4.6', 'Claude Opus 4.5'],
    openRouterId: 'anthropic/claude-opus-4.6',
    patterns: [/claude[-_]?opus[-_]?(?:5(?!\d|[._-]5)|4[._-][5678])/i],
    input: 5.0,
    cacheRead: 0.5,
    output: 25.0,
  },
  {
    id: 'claude-sonnet-5',
    name: 'Claude Sonnet 5',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: false,
    anthropicNames: ['Claude Sonnet 5'],
    openRouterId: 'anthropic/claude-sonnet-5',
    patterns: [/claude[-_]?sonnet[-_]?5(?!\d|[._-]5)/i],
    input: 2.0,
    cacheRead: 0.2,
    output: 10.0,
  },
  {
    id: 'claude-sonnet-4.6',
    name: 'Claude Sonnet 4.5 / 4.6',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: false,
    anthropicNames: ['Claude Sonnet 4.6', 'Claude Sonnet 4.5'],
    openRouterId: 'anthropic/claude-sonnet-4.6',
    patterns: [/claude[-_]?sonnet[-_]?4/i],
    input: 3.0,
    cacheRead: 0.3,
    output: 15.0,
  },
  {
    id: 'claude-haiku-4.5',
    name: 'Claude Haiku 4.5',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: false,
    anthropicNames: ['Claude Haiku 4.5'],
    openRouterId: 'anthropic/claude-haiku-4.5',
    patterns: [/claude[-_]?haiku[-_]?4/i],
    input: 1.0,
    cacheRead: 0.1,
    output: 5.0,
  },
  {
    id: 'claude-opus-4.1',
    name: 'Claude Opus 4 / 4.1',
    shortNote: '',
    provider: 'anthropic',
    inAntigravity: false,
    anthropicNames: ['Claude Opus 4.1', 'Claude Opus 4'],
    openRouterId: 'anthropic/claude-opus-4.1',
    patterns: [/claude[-_]?opus[-_]?4(?:[._-][01])?(?!\d)/i],
    input: 15.0,
    cacheRead: 1.5,
    output: 75.0,
  },
  {
    id: 'gemini-3.5-flash',
    name: 'Gemini 3.5 Flash',
    shortNote: '',
    provider: 'google',
    inAntigravity: false,
    googleHeadingIds: ['gemini-3.5-flash'],
    openRouterId: 'google/gemini-3.5-flash',
    patterns: [/gemini[-_]?3[._-]?5[-_]?flash(?!.*lite)/i],
    input: 1.5,
    cacheRead: 0.15,
    output: 9.0,
  },
  {
    id: 'gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash-Lite',
    shortNote: '',
    provider: 'google',
    inAntigravity: false,
    googleHeadingIds: ['gemini-3.1-flash-lite'],
    openRouterId: 'google/gemini-3.1-flash-lite',
    patterns: [/gemini[-_]?3[._-]?1[-_]?flash[-_]?lite/i],
    input: 0.25,
    cacheRead: 0.025,
    output: 1.5,
  },
  {
    id: 'gemini-3-flash',
    name: 'Gemini 3 Flash',
    shortNote: '',
    provider: 'google',
    inAntigravity: false,
    googleHeadingIds: ['gemini-3-flash-preview'],
    openRouterId: 'google/gemini-3-flash-preview',
    patterns: [/gemini[-_]?3[-_]?flash(?!.*lite)/i],
    input: 0.5,
    cacheRead: 0.05,
    output: 3.0,
  },
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    shortNote: '',
    provider: 'google',
    inAntigravity: false,
    googleHeadingIds: ['gemini-2.5-pro'],
    openRouterId: 'google/gemini-2.5-pro',
    patterns: [/gemini[-_]?2[._-]?5[-_]?pro/i],
    input: 1.25,
    cacheRead: 0.125,
    output: 10.0,
    longContext: {
      threshold: 200_000,
      input: 2.5,
      cacheRead: 0.25,
      output: 15.0,
    },
  },
  {
    id: 'gemini-2.5-flash-lite',
    name: 'Gemini 2.5 Flash-Lite',
    shortNote: '',
    provider: 'google',
    inAntigravity: false,
    googleHeadingIds: ['gemini-2.5-flash-lite'],
    openRouterId: 'google/gemini-2.5-flash-lite',
    patterns: [/gemini[-_]?2[._-]?5[-_]?flash[-_]?lite/i],
    input: 0.1,
    cacheRead: 0.01,
    output: 0.4,
  },
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    shortNote: '',
    provider: 'google',
    inAntigravity: false,
    googleHeadingIds: ['gemini-2.5-flash'],
    openRouterId: 'google/gemini-2.5-flash',
    patterns: [/gemini[-_]?2[._-]?5[-_]?flash(?!.*lite)/i],
    input: 0.3,
    cacheRead: 0.03,
    output: 2.5,
  },
  {
    id: 'gpt-5.5',
    name: 'GPT-5.5',
    shortNote: '',
    provider: 'openai',
    inAntigravity: false,
    openRouterId: 'openai/gpt-5.5',
    patterns: [/gpt[-_]?5[._-]5/i],
    input: 5.0,
    cacheRead: 0.5,
    output: 30.0,
  },
  {
    id: 'gpt-5.4',
    name: 'GPT-5.4',
    shortNote: '',
    provider: 'openai',
    inAntigravity: false,
    openRouterId: 'openai/gpt-5.4',
    patterns: [/gpt[-_]?5[._-]4(?!.*(?:mini|nano))/i],
    input: 2.5,
    cacheRead: 0.25,
    output: 15.0,
  },
  {
    id: 'gpt-5.2',
    name: 'GPT-5.2',
    shortNote: '',
    provider: 'openai',
    inAntigravity: false,
    openRouterId: 'openai/gpt-5.2',
    patterns: [/gpt[-_]?5[._-]2/i],
    input: 1.75,
    cacheRead: 0.175,
    output: 14.0,
  },
  {
    id: 'gpt-5',
    name: 'GPT-5 / 5.1',
    shortNote: '',
    provider: 'openai',
    inAntigravity: false,
    openRouterId: 'openai/gpt-5',
    patterns: [/gpt[-_]?5(?:[._-]1)?(?!\d|.*(?:mini|nano))/i],
    input: 1.25,
    cacheRead: 0.125,
    output: 10.0,
  },
  {
    id: 'gpt-4.1',
    name: 'GPT-4.1',
    shortNote: '',
    provider: 'openai',
    inAntigravity: false,
    openRouterId: 'openai/gpt-4.1',
    patterns: [/gpt[-_]?4[._-]1(?!.*(?:mini|nano))/i],
    input: 2.0,
    cacheRead: 0.5,
    output: 8.0,
  },
];

// Generic fallback rules when a model string does not match a specific version above
const FALLBACK_FAMILY_IDS = [
  { match: /flash[-_]?lite/i, targetId: 'gemini-3.5-flash-lite' },
  { match: /flash/i, targetId: 'gemini-3.8-flash' },
  { match: /gemini[-_]?4/i, targetId: 'gemini-4-neon' },
  { match: /gemini.*pro|gemini[-_]?3/i, targetId: 'gemini-3.1-pro' },
  { match: /opus/i, targetId: 'claude-opus-5.5' },
  { match: /sonnet/i, targetId: 'claude-sonnet-5.5' },
  { match: /haiku/i, targetId: 'claude-haiku-5.5' },
  { match: /gpt|o3|o4/i, targetId: 'gpt-5.4' },
];

const DEFAULT_RATE = {
  id: 'default',
  name: '默认参考价',
  input: 2.0,
  cacheRead: 0.2,
  output: 12.0,
  longContext: null,
};

let pricingCacheFile = '';
let liveOverrides = new Map(); // modelId -> { input, cacheRead, output, longContext?, source }
let pricingMeta = {
  mode: 'builtin', // 'builtin' | 'live'
  updatedAt: '',
  baselineDate: BASELINE_DATE,
  sources: ['ai.google.dev', 'platform.claude.com'],
  liveModelCount: 0,
  lastRefreshError: '',
};

function roundRate(n) {
  return Number(Number(n).toFixed(4));
}

function isValidRates(r) {
  if (!r) return false;
  const { input, cacheRead, output } = r;
  return (
    Number.isFinite(input) &&
    Number.isFinite(output) &&
    Number.isFinite(cacheRead) &&
    input > 0 &&
    input <= 200 &&
    output > 0 &&
    output <= 500 &&
    cacheRead >= 0 &&
    cacheRead <= input
  );
}

function resolveBaselineRate(def, now = new Date()) {
  if (def.scheduledChange && def.scheduledChange.effectiveDate) {
    const effMs = Date.parse(def.scheduledChange.effectiveDate + 'T00:00:00Z');
    if (Number.isFinite(effMs) && now.getTime() >= effMs) {
      return {
        input: def.scheduledChange.input,
        cacheRead: def.scheduledChange.cacheRead,
        output: def.scheduledChange.output,
        longContext: def.longContext || null,
        source: 'builtin',
      };
    }
  }
  return {
    input: def.input,
    cacheRead: def.cacheRead,
    output: def.output,
    longContext: def.longContext || null,
    source: 'builtin',
  };
}

function getEffectiveEntry(def, now = new Date()) {
  const override = liveOverrides.get(def.id);
  if (override && isValidRates(override)) {
    return {
      id: def.id,
      name: def.name,
      shortNote: def.shortNote || '',
      provider: def.provider,
      inAntigravity: def.inAntigravity,
      input: roundRate(override.input),
      cacheRead: roundRate(override.cacheRead),
      output: roundRate(override.output),
      longContext: override.longContext || def.longContext || null,
      source: override.source || 'official',
    };
  }
  const base = resolveBaselineRate(def, now);
  return {
    id: def.id,
    name: def.name,
    shortNote: def.shortNote || '',
    provider: def.provider,
    inAntigravity: def.inAntigravity,
    input: roundRate(base.input),
    cacheRead: roundRate(base.cacheRead),
    output: roundRate(base.output),
    longContext: base.longContext,
    source: 'builtin',
  };
}

export function initPricingCache(dataDir) {
  if (!dataDir) return;
  pricingCacheFile = path.join(dataDir, 'pricing-cache-v1.json');
  try {
    if (!fs.existsSync(pricingCacheFile)) return;
    const raw = JSON.parse(fs.readFileSync(pricingCacheFile, 'utf-8'));
    if (!raw || typeof raw !== 'object' || !raw.models) return;
    const next = new Map();
    for (const [id, entry] of Object.entries(raw.models)) {
      if (isValidRates(entry)) {
        next.set(id, {
          input: roundRate(entry.input),
          cacheRead: roundRate(entry.cacheRead),
          output: roundRate(entry.output),
          longContext: entry.longContext && isValidRates(entry.longContext) ? entry.longContext : null,
          source: entry.source || 'official',
        });
      }
    }
    if (next.size > 0) {
      liveOverrides = next;
      pricingMeta = {
        mode: 'live',
        updatedAt: raw.updatedAt || '',
        baselineDate: BASELINE_DATE,
        sources: Array.isArray(raw.sources) && raw.sources.length ? raw.sources : ['ai.google.dev', 'platform.claude.com'],
        liveModelCount: next.size,
        lastRefreshError: '',
      };
    }
  } catch {
    // Ignore corrupt cache; fall back cleanly to built-in baseline
  }
}

function savePricingCache() {
  if (!pricingCacheFile) return;
  try {
    const models = {};
    for (const [id, v] of liveOverrides.entries()) {
      models[id] = v;
    }
    fs.mkdirSync(path.dirname(pricingCacheFile), { recursive: true });
    fs.writeFileSync(
      pricingCacheFile,
      JSON.stringify(
        {
          version: 1,
          updatedAt: pricingMeta.updatedAt,
          sources: pricingMeta.sources,
          models,
        },
        null,
        2
      ),
      'utf-8'
    );
  } catch {
    // Non-fatal
  }
}

export function getModelPricing(modelName = '') {
  const name = String(modelName || '').trim();
  for (const def of MODEL_DEFINITIONS) {
    if (def.patterns.some((re) => re.test(name))) {
      return getEffectiveEntry(def);
    }
  }
  for (const fb of FALLBACK_FAMILY_IDS) {
    if (fb.match.test(name)) {
      const target = MODEL_DEFINITIONS.find((d) => d.id === fb.targetId);
      if (target) return getEffectiveEntry(target);
    }
  }
  return DEFAULT_RATE;
}

export function calcStepCostUsd(modelName, freshInput, cacheRead, output) {
  const entry = getModelPricing(modelName);
  const totalInput = freshInput + cacheRead;
  const tier =
    entry.longContext && totalInput > entry.longContext.threshold ? entry.longContext : entry;
  const actual = (freshInput * tier.input + cacheRead * tier.cacheRead + output * tier.output) / 1_000_000;
  const withoutCache = (totalInput * tier.input + output * tier.output) / 1_000_000;
  return {
    actual,
    withoutCache,
    saved: Math.max(0, withoutCache - actual),
    pricingId: entry.id,
  };
}

export function getPricingCatalogSnapshot(observedModels = []) {
  const now = new Date();
  const observedIds = new Set();
  for (const m of observedModels) {
    const matched = getModelPricing(m);
    if (matched?.id && matched.id !== 'default') {
      observedIds.add(matched.id);
    }
  }

  const rows = [];
  for (const def of MODEL_DEFINITIONS) {
    if (!def.inAntigravity && !observedIds.has(def.id)) continue;
    const eff = getEffectiveEntry(def, now);
    rows.push({
      id: eff.id,
      name: eff.name,
      shortNote: eff.shortNote,
      provider: eff.provider,
      inAntigravity: eff.inAntigravity,
      usedLocally: observedIds.has(eff.id),
      input: eff.input,
      cacheRead: eff.cacheRead,
      output: eff.output,
      longContext: eff.longContext
        ? {
            threshold: eff.longContext.threshold,
            input: roundRate(eff.longContext.input),
            cacheRead: roundRate(eff.longContext.cacheRead),
            output: roundRate(eff.longContext.output),
          }
        : null,
      source: eff.source,
    });
  }

  return {
    meta: { ...pricingMeta },
    rows,
  };
}

// ---------- Official Pricing Markdown Parsers ----------

function parseDollarNumber(text) {
  const m = String(text || '').match(/\$([0-9]+(?:\.[0-9]+)?)/);
  return m ? Number(m[1]) : null;
}

function pickActiveGooglePrice(lines, now = new Date()) {
  // Ignore hourly context cache storage lines
  const relevant = lines.filter((l) => !/storage price|per hour/i.test(l) && /\$\d/.test(l));
  if (relevant.length === 0) return { base: null, longVal: null };

  // Handle tiered prompt length lines ("<= 200k" vs "> 200k")
  const leLine = relevant.find((l) => /<=|up to/i.test(l));
  const gtLine = relevant.find((l) => />|over/i.test(l));
  if (leLine && gtLine) {
    return {
      base: parseDollarNumber(leLine),
      longVal: parseDollarNumber(gtLine),
    };
  }

  // Handle date-scheduled transitions ("$0.75 through Dec 31, 2026" / "$1.50 starting January 1, 2027")
  const startingLine = relevant.find((l) => /starting\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4}/i.test(l));
  const throughLine = relevant.find((l) => /through\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4}/i.test(l));
  if (startingLine) {
    const dm = startingLine.match(/starting\s+([A-Z][a-z]+\s+\d{1,2},\s+\d{4})/i);
    if (dm) {
      const effMs = Date.parse(dm[1]);
      if (Number.isFinite(effMs) && now.getTime() >= effMs) {
        return { base: parseDollarNumber(startingLine), longVal: null };
      }
      if (throughLine) {
        return { base: parseDollarNumber(throughLine), longVal: null };
      }
    }
  }

  // Prefer text/image/video price if audio is listed on a second line
  const textLine = relevant.find((l) => /text/i.test(l)) || relevant[0];
  return { base: parseDollarNumber(textLine), longVal: null };
}

export function parseGoogleOfficialPricingMd(markdown, now = new Date()) {
  const result = new Map();
  if (!markdown || typeof markdown !== 'string') return result;

  const sections = markdown.split(/\n## /);
  const byHeadingId = new Map();
  for (const sec of sections) {
    const firstLine = sec.split('\n')[0] || '';
    const idMatch = firstLine.match(/id="([^"]+)"/);
    if (idMatch) {
      byHeadingId.set(idMatch[1].toLowerCase(), sec);
    }
  }

  for (const def of MODEL_DEFINITIONS) {
    if (def.provider !== 'google' || !def.googleHeadingIds) continue;
    let sec = null;
    for (const hid of def.googleHeadingIds) {
      if (byHeadingId.has(hid.toLowerCase())) {
        sec = byHeadingId.get(hid.toLowerCase());
        break;
      }
    }
    if (!sec) continue;

    // Extract Standard tab only (avoid Batch tab half-price numbers)
    const stdIdx = sec.indexOf('{% tab title="Standard" %}');
    const stdSlice = stdIdx >= 0 ? sec.slice(stdIdx) : sec;
    const endTabIdx = stdSlice.indexOf('{% /tab %}');
    const block = endTabIdx >= 0 ? stdSlice.slice(0, endTabIdx) : stdSlice;

    // Markdoc {% table %} separates each row with a `---` line
    const tableRows = block.split(/\n\s*---\s*\n/);
    const findRowLines = (labelRe) => {
      const row = tableRows.find((r) => labelRe.test(r));
      if (!row) return [];
      return row.split('\n').map((l) => l.trim());
    };

    const inParsed = pickActiveGooglePrice(findRowLines(/^\s*\*\s*Input price/im), now);
    const outParsed = pickActiveGooglePrice(findRowLines(/^\s*\*\s*Output price/im), now);
    const cacheParsed = pickActiveGooglePrice(findRowLines(/^\s*\*\s*Context caching price/im), now);

    if (inParsed.base !== null && outParsed.base !== null) {
      const cacheVal = cacheParsed.base !== null ? cacheParsed.base : roundRate(inParsed.base * 0.1);
      const entry = {
        input: roundRate(inParsed.base),
        cacheRead: roundRate(cacheVal),
        output: roundRate(outParsed.base),
        source: 'ai.google.dev',
      };
      if (inParsed.longVal !== null && outParsed.longVal !== null) {
        entry.longContext = {
          threshold: def.longContext?.threshold || 200_000,
          input: roundRate(inParsed.longVal),
          cacheRead: roundRate(cacheParsed.longVal !== null ? cacheParsed.longVal : inParsed.longVal * 0.1),
          output: roundRate(outParsed.longVal),
        };
      }
      if (isValidRates(entry)) {
        result.set(def.id, entry);
      }
    }
  }

  return result;
}

export function parseAnthropicOfficialPricingMd(markdown) {
  const result = new Map();
  if (!markdown || typeof markdown !== 'string') return result;

  const lines = markdown.split('\n');
  const parsedRows = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('|') || !line.includes('Claude')) continue;
    const cells = line
      .split('|')
      .map((c) => c.replace(/<[^>]+>/g, '').trim())
      .filter((_, i, arr) => i > 0 && i < arr.length - 1);
    if (cells.length < 6) continue;

    // Expected columns: Model | Base Input | 5m Cache Write | 1h Cache Write | Cache Hits & Refreshes | Output
    const modelCell = cells[0];
    const input = parseDollarNumber(cells[1]);
    const cacheRead = parseDollarNumber(cells[4]);
    const output = parseDollarNumber(cells[5]);
    if (input === null || cacheRead === null || output === null) continue;
    parsedRows.push({ modelCell, input, cacheRead, output });
  }

  for (const def of MODEL_DEFINITIONS) {
    if (def.provider !== 'anthropic' || !def.anthropicNames) continue;
    for (const targetName of def.anthropicNames) {
      const re = new RegExp(`^${targetName.replace(/\./g, '\\.')}(?:\\s*\\(|$)`, 'i');
      const matches = parsedRows.filter((r) => re.test(r.modelCell));
      if (matches.length === 0) continue;

      const baseRow = matches.find((r) => !/over\s+[\d,]+/i.test(r.modelCell)) || matches[0];
      const overRow = matches.find((r) => /over\s+[\d,]+/i.test(r.modelCell));

      const entry = {
        input: roundRate(baseRow.input),
        cacheRead: roundRate(baseRow.cacheRead),
        output: roundRate(baseRow.output),
        source: 'platform.claude.com',
      };
      if (overRow) {
        entry.longContext = {
          threshold: def.longContext?.threshold || 100_000,
          input: roundRate(overRow.input),
          cacheRead: roundRate(overRow.cacheRead),
          output: roundRate(overRow.output),
        };
      }
      if (isValidRates(entry)) {
        result.set(def.id, entry);
        break;
      }
    }
  }

  return result;
}

function parseOpenRouterFallback(json, missingIds) {
  const result = new Map();
  if (!json || !Array.isArray(json.data) || missingIds.size === 0) return result;

  const byId = new Map();
  for (const m of json.data) {
    if (m?.id && m.pricing) byId.set(m.id.toLowerCase(), m.pricing);
  }

  for (const def of MODEL_DEFINITIONS) {
    if (!missingIds.has(def.id) || !def.openRouterId) continue;
    const p = byId.get(def.openRouterId.toLowerCase());
    if (!p) continue;
    const input = Number(p.prompt) * 1_000_000;
    const output = Number(p.completion) * 1_000_000;
    const cacheRead = p.input_cache_read !== undefined ? Number(p.input_cache_read) * 1_000_000 : input * 0.1;
    const entry = {
      input: roundRate(input),
      cacheRead: roundRate(cacheRead),
      output: roundRate(output),
      source: 'openrouter.ai',
    };
    if (isValidRates(entry)) {
      result.set(def.id, entry);
    }
  }
  return result;
}

async function fetchTextWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'agy-token-monitor/0.2.3' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshPricingFromOfficial() {
  const now = new Date();
  const merged = new Map();
  const okSources = [];
  const errors = [];

  const [googleRes, anthropicRes] = await Promise.allSettled([
    fetchTextWithTimeout(GOOGLE_PRICING_URL, 8000),
    fetchTextWithTimeout(ANTHROPIC_PRICING_URL, 8000),
  ]);

  if (googleRes.status === 'fulfilled') {
    const parsed = parseGoogleOfficialPricingMd(googleRes.value, now);
    for (const [id, v] of parsed.entries()) merged.set(id, v);
    if (parsed.size > 0) okSources.push('ai.google.dev');
    else errors.push('Google 官方文档解析为空');
  } else {
    errors.push(`Google 官方源失败 (${googleRes.reason?.message || 'network'})`);
  }

  if (anthropicRes.status === 'fulfilled') {
    const parsed = parseAnthropicOfficialPricingMd(anthropicRes.value);
    for (const [id, v] of parsed.entries()) merged.set(id, v);
    if (parsed.size > 0) okSources.push('platform.claude.com');
    else errors.push('Anthropic 官方文档解析为空');
  } else {
    errors.push(`Anthropic 官方源失败 (${anthropicRes.reason?.message || 'network'})`);
  }

  // Fallback to OpenRouter only for Antigravity/OpenAI models missing from official fetches
  const missingIds = new Set(
    MODEL_DEFINITIONS.filter((d) => !merged.has(d.id) && d.openRouterId).map((d) => d.id)
  );
  const needOpenRouter =
    okSources.length < 2 ||
    MODEL_DEFINITIONS.some((d) => d.inAntigravity && !merged.has(d.id));

  if (needOpenRouter && missingIds.size > 0) {
    try {
      const raw = await fetchTextWithTimeout(OPENROUTER_MODELS_URL, 8000);
      const parsed = parseOpenRouterFallback(JSON.parse(raw), missingIds);
      for (const [id, v] of parsed.entries()) merged.set(id, v);
      if (parsed.size > 0) okSources.push('openrouter.ai');
    } catch (err) {
      errors.push(`OpenRouter 备用源失败 (${err?.message || 'network'})`);
    }
  }

  if (merged.size === 0) {
    const errMsg = errors.join('；') || '无法连接到官方价格源';
    pricingMeta = {
      ...pricingMeta,
      lastRefreshError: errMsg,
    };
    return {
      ok: false,
      updatedCount: 0,
      sources: [],
      error: errMsg,
      meta: { ...pricingMeta },
    };
  }

  // Keep any previously cached entries for models not returned in a partial refresh
  for (const [id, v] of merged.entries()) {
    liveOverrides.set(id, v);
  }

  pricingMeta = {
    mode: 'live',
    updatedAt: now.toISOString(),
    baselineDate: BASELINE_DATE,
    sources: okSources,
    liveModelCount: liveOverrides.size,
    lastRefreshError: errors.length > 0 && okSources.length > 0 ? `部分源降级: ${errors.join('；')}` : '',
  };
  savePricingCache();

  return {
    ok: true,
    updatedCount: merged.size,
    sources: okSources,
    warning: pricingMeta.lastRefreshError,
    meta: { ...pricingMeta },
  };
}

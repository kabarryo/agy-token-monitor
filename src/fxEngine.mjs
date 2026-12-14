import fs from 'node:fs';
import path from 'node:path';

const BOC_FX_URL = 'https://www.boc.cn/sourcedb/whpj/index.html';
const CMB_FX_URL = 'https://fx.cmbchina.com/api/v1/fx/rate';
const ERAPI_FX_URL = 'https://open.er-api.com/v6/latest/USD';

// Built-in baseline from Bank of China (2026-12-14 现汇卖出价)
const BASELINE_FX = {
  rate: 6.7,
  bank: '中国银行',
  rateType: '现汇卖出价',
  source: 'boc.cn',
  quoteTime: '2026-12-14',
  quoteDate: '2026-12-14',
  fetchedAt: '',
  mode: 'builtin', // 'builtin' | 'live'
  lastError: '',
};

let fxCacheFile = '';
let currentFx = { ...BASELINE_FX };
let bgInFlight = false;
let lastAttemptMs = 0;

function formatLocalDate(d = new Date()) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isValidRate(v) {
  return Number.isFinite(v) && v >= 4.0 && v <= 12.0;
}

function roundFx(v) {
  return Number(Number(v).toFixed(4));
}

export function getFxSnapshot() {
  return { ...currentFx };
}

export function initFxCache(dataDir) {
  if (!dataDir) return;
  fxCacheFile = path.join(dataDir, 'fx-cache-v1.json');
  try {
    if (!fs.existsSync(fxCacheFile)) return;
    const raw = JSON.parse(fs.readFileSync(fxCacheFile, 'utf-8'));
    if (raw && isValidRate(Number(raw.rate))) {
      currentFx = {
        rate: roundFx(raw.rate),
        bank: String(raw.bank || '中国银行'),
        rateType: String(raw.rateType || '现汇卖出价'),
        source: String(raw.source || 'boc.cn'),
        quoteTime: String(raw.quoteTime || raw.quoteDate || ''),
        quoteDate: String(raw.quoteDate || ''),
        fetchedAt: String(raw.fetchedAt || ''),
        mode: raw.mode === 'live' ? 'live' : 'builtin',
        lastError: '',
      };
    }
  } catch {
    // Ignore corrupt cache file
  }
}

function saveFxCache() {
  if (!fxCacheFile) return;
  try {
    fs.mkdirSync(path.dirname(fxCacheFile), { recursive: true });
    fs.writeFileSync(fxCacheFile, JSON.stringify(currentFx, null, 2), 'utf-8');
  } catch {
    // Non-fatal
  }
}

async function fetchWithTimeout(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export function parseBocUsdSellingRate(html) {
  if (!html || typeof html !== 'string') return null;
  // Match the USD row in BOC's #priceTable
  const rowMatch =
    html.match(/<tr[^>]*data-currency=['"]美元['"][^>]*>([\s\S]*?)<\/tr>/i) ||
    html.match(/<tr[^>]*>\s*<td[^>]*>\s*美元\s*<\/td>([\s\S]*?)<\/tr>/i);
  if (!rowMatch) return null;

  const fullRow = rowMatch[0];
  const cells = [...fullRow.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
    m[1].replace(/<[^>]+>/g, '').trim()
  );
  // Columns: [0] 货币名称, [1] 现汇买入价, [2] 现钞买入价, [3] 现汇卖出价, [4] 现钞卖出价, [5] 中行折算价, [6] 发布日期, [7] 发布时间
  if (cells.length < 7) return null;
  const sellPer100 = Number(cells[3]);
  const rate = roundFx(sellPer100 / 100);
  if (!isValidRate(rate)) return null;

  const rawDateTime = cells[6] || '';
  const normDateTime = rawDateTime.replace(/\//g, '-').trim();
  const dateMatch = normDateTime.match(/(\d{4}-\d{2}-\d{2})/);
  const quoteDate = dateMatch ? dateMatch[1] : formatLocalDate();

  return {
    rate,
    bank: '中国银行',
    rateType: '现汇卖出价',
    source: 'boc.cn',
    quoteTime: normDateTime || quoteDate,
    quoteDate,
  };
}

export function parseCmbUsdSellingRate(json) {
  const rows = json?.body;
  if (!Array.isArray(rows)) return null;
  const usd = rows.find((x) => x?.ccyNbr === '美元' || /USD/i.test(String(x?.ccyNbrEng || '')));
  if (!usd) return null;
  // rthOfr = 现汇卖出价 (per 100 USD)
  const sellPer100 = Number(usd.rthOfr);
  const rate = roundFx(sellPer100 / 100);
  if (!isValidRate(rate)) return null;

  const rawDat = String(usd.ratDat || '');
  const dm = rawDat.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  const quoteDate = dm
    ? `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`
    : formatLocalDate();
  const tim = String(usd.ratTim || '').trim();

  return {
    rate,
    bank: '招商银行',
    rateType: '现汇卖出价',
    source: 'fx.cmbchina.com',
    quoteTime: tim ? `${quoteDate} ${tim}` : quoteDate,
    quoteDate,
  };
}

export async function refreshFxRateFromBank() {
  const errors = [];
  let parsed = null;

  // 1. Primary: Bank of China (中国银行 美元现汇卖出价)
  try {
    const html = await fetchWithTimeout(BOC_FX_URL, 6000);
    parsed = parseBocUsdSellingRate(html);
    if (!parsed) errors.push('中国银行牌价解析失败');
  } catch (err) {
    errors.push(`中国银行连接失败 (${err?.message || 'network'})`);
  }

  // 2. Fallback 1: China Merchants Bank official JSON API (招商银行 美元现汇卖出价)
  if (!parsed) {
    try {
      const txt = await fetchWithTimeout(CMB_FX_URL, 6000);
      parsed = parseCmbUsdSellingRate(JSON.parse(txt));
      if (!parsed) errors.push('招商银行牌价解析失败');
    } catch (err) {
      errors.push(`招商银行连接失败 (${err?.message || 'network'})`);
    }
  }

  // 3. Fallback 2: International market mid-rate (open.er-api.com)
  if (!parsed) {
    try {
      const txt = await fetchWithTimeout(ERAPI_FX_URL, 6000);
      const data = JSON.parse(txt);
      const rate = roundFx(Number(data?.rates?.CNY));
      if (isValidRate(rate)) {
        const quoteDate = formatLocalDate();
        parsed = {
          rate,
          bank: '国际市场',
          rateType: '参考中间价',
          source: 'open.er-api.com',
          quoteTime: quoteDate,
          quoteDate,
        };
      } else {
        errors.push('备用汇率解析失败');
      }
    } catch (err) {
      errors.push(`备用汇率源失败 (${err?.message || 'network'})`);
    }
  }

  const nowIso = new Date().toISOString();
  if (!parsed) {
    const errMsg = errors.join('；') || '无法获取银行实时汇率';
    currentFx = { ...currentFx, lastError: errMsg };
    return {
      ok: false,
      error: errMsg,
      fx: { ...currentFx },
    };
  }

  currentFx = {
    ...parsed,
    fetchedAt: nowIso,
    mode: 'live',
    lastError: '',
  };
  saveFxCache();

  return {
    ok: true,
    fx: { ...currentFx },
  };
}

// Fetch today's rate at most once per local calendar day
export async function ensureTodayFxRate() {
  const today = formatLocalDate();
  if (currentFx.mode === 'live' && currentFx.quoteDate === today) {
    return { ok: true, cached: true, fx: { ...currentFx } };
  }
  return await refreshFxRateFromBank();
}

// Non-blocking background sync: automatically fetches today's real bank selling rate once per day
export function ensureTodayFxRateInBackground() {
  const today = formatLocalDate();
  const now = Date.now();
  const isFreshToday = currentFx.mode === 'live' && currentFx.quoteDate === today;
  if (isFreshToday || bgInFlight) return;
  // Throttle retries to once per 5 minutes if network is offline
  if (now - lastAttemptMs < 5 * 60_000) return;

  bgInFlight = true;
  lastAttemptMs = now;
  refreshFxRateFromBank()
    .catch(() => {})
    .finally(() => {
      bgInFlight = false;
    });
}

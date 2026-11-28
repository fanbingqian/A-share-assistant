'use strict';
/**
 * screener-score.js — 三类/四类选股的横截面标准化评分层
 *
 * 背景：原 screener.js 用 scoreRange(x, bad, good, max) 把绝对数值按固定阈值映射到 0–100，
 * 再由 compose() 按硬编码权重加权。问题：阈值写死、跨日不可比、分数饱和（实测 5 分项全 100）、
 * 权重无依据、无去极值/缺失值/中性化、从未做有效性检验。
 *
 * 本模块把「打分层」换成业内通用的横截面相对评分（对标中证指数编制方案的「百分比排名 +
 * 线性转换」、qlib 的 CSRankNorm / CSZScoreNorm）：
 *   1. 每个分项取出原始指标 raw（不再是打完分的 0–100）
 *   2. 按「同一类、同一交易日、同一因子」收集所有候选的 raw，形成横截面
 *   3. 去极值诊断：MAD 法（中位数 ± k×1.4826×MAD），rank 法本身免疫极值，zscore 法用它截断
 *   4. 标准化：默认秩百分位（0–100，ties 用平均秩）；可选 zscore（MAD 截断后线性映射）
 *   5. 方向：dir=-1 表示该指标越小越好，翻转百分位
 *   6. 缺失值：该分项不参与，按已知项权重折算，coverage 记录覆盖率，不下调总分以外的虚构值
 *   7. 合成：默认等权（业界主流、最稳健）；可配置 weights[kind][k] 自定义
 *   8. 分档：按本类内总分排名分位切 A/B/C/D；小样本标「样本不足」并回退绝对阈值打分
 *
 * 契约（向下兼容，不得破坏）：
 *   item.score       0–100 整数
 *   item.scoreParts  [{ k, label, score, weight, desc }]  —— 前端 / strategy.js / daily.js 依赖
 *   item.reason      保持原样（入选事实描述，不随评分口径改写）
 *   新增 item.scoreMeta / item.legacyScore / item.legacyParts 供对照与核验
 *
 * 纪律：只做同一时点、同一类内的横截面相对排序；不预测涨跌、不给买卖建议、不编造缺失数据；
 *      跨类分数不可比；不含未来函数；样本不足时明确标注。零依赖 Node。
 */

const DEFAULTS = {
  method: 'percentile',      // 'percentile' | 'legacy'（legacy = 原绝对阈值 + 固定权重，用于对照/回滚）
  standardize: 'rank',       // 'rank'（秩百分位）| 'zscore'（MAD 截断 + z-score）
  weighting: 'equal',        // 'equal' | 'custom'
  weights: {},               // custom 权重：{ trend: { rule:0.3, ... }, ... }
  winsorK: 3,                // MAD 去极值倍数
  madScale: 1.4826,          // 正态下 MAD→σ 的换算常数
  minSample: 5,              // 横截面样本下限，低于此值标「样本不足」
  tierCuts: [80, 50, 20],   // 按本类内排名分位（%）切 A/B/C/D
  zSigma: 3                  // zscore 模式下 ±zSigma σ 映射到 0/100
};

const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
const isNum = v => typeof v === 'number' && Number.isFinite(v);

/* ------------------------------ 配置 ------------------------------ */

/** 从项目 config 读取 screener 段，失败时用默认值（不抛错、不阻塞选股主流程） */
function loadOptions() {
  let cfg = null;
  try {
    const config = require('./config');
    cfg = (config.loadConfig() || {}).screener || null;
  } catch (_) { /* 配置不可用时用默认 */ }
  return { ...DEFAULTS, ...(cfg || {}) };
}

/* ------------------------------ 统计基元 ------------------------------ */

/** 线性插值分位数，sorted 为升序数组 */
function quantileSorted(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** MAD 去极值边界：median ± k×1.4826×MAD；MAD=0 时不截断 */
function madBounds(values, k = 3) {
  const sorted = values.slice().sort((a, b) => a - b);
  const median = quantileSorted(sorted, 0.5);
  const dev = sorted.map(v => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = quantileSorted(dev, 0.5);
  if (!mad) return { median, mad: 0, scale: 0, lo: -Infinity, hi: Infinity, applicable: false };
  const scale = 1.4826 * mad;
  return { median, mad, scale, lo: median - k * scale, hi: median + k * scale, applicable: true };
}

/** 把 v 截断到 [lo, hi] */
function winsor(v, b) {
  if (b.lo === -Infinity) return v;
  return Math.max(b.lo, Math.min(b.hi, v));
}

/**
 * 秩百分位（0–100），ties 用平均秩，消除离散取值并列导致的分数坍缩。
 * @param {Array<{i:number,raw:number}>} entries
 * @param {number} dir 1 越大越好，-1 越小越好
 * @param {object|null} bounds MAD 边界（rank 法仅用于记录被截断数量，不改变秩）
 */
function rankPercentiles(entries, dir, bounds) {
  const m = entries.length;
  const out = new Map();
  if (m === 0) return { out, winsorized: 0, bounds };
  if (m === 1) { out.set(entries[0].i, 50); return { out, winsorized: 0, bounds }; }
  const sorted = entries.slice().sort((a, b) => a.raw - b.raw);
  let winsorized = 0;
  if (bounds && bounds.applicable) {
    for (const e of sorted) if (e.raw < bounds.lo || e.raw > bounds.hi) winsorized++;
  }
  let j = 0;
  while (j < m) {
    let e = j;
    while (e + 1 < m && sorted[e + 1].raw === sorted[j].raw) e++;
    const avgRank = (j + e) / 2;               // 0-based 平均秩
    // 标准 percentile rank：(rank + 0.5) / n。
    // 刻意不使用 (rank)/(n-1)（它会让首尾恰好 0 与 100，暗示「绝对满分」）：
    // 横截面分数只表达相对位置，落在 (0,100) 开区间，n 越大越接近两端但永不触及。
    let pct = ((avgRank + 0.5) / m) * 100;
    if (dir === -1) pct = 100 - pct;
    pct = Math.round(pct * 10) / 10;
    for (let t = j; t <= e; t++) out.set(sorted[t].i, pct);
    j = e + 1;
  }
  return { out, winsorized, bounds };
}

/**
 * z-score 标准化（MAD 去极值后），再线性映射到 0–100：
 *   z = (clip(x) - mean) / std，pct = 50 + z × (50 / zSigma)
 * 用线性映射而非正态 CDF，避免引入 erf 近似；口径在 meta 中写明。
 */
function zscorePercentiles(entries, dir, bounds, zSigma) {
  const m = entries.length;
  const out = new Map();
  if (!m) return { out, winsorized: 0, bounds, mean: null, std: null };
  const clipped = entries.map(e => ({ i: e.i, raw: winsor(e.raw, bounds), raw0: e.raw }));
  const winsorized = clipped.filter((e, idx) => e.raw !== entries[idx].raw).length;
  if (m === 1 || !bounds.applicable) {
    out.set(entries[0].i, 50);
    return { out, winsorized, bounds, mean: null, std: null };
  }
  const mean = clipped.reduce((s, e) => s + e.raw, 0) / m;
  const varc = clipped.reduce((s, e) => s + (e.raw - mean) ** 2, 0) / m;
  const std = Math.sqrt(varc);
  if (!std) { for (const e of clipped) out.set(e.i, 50); return { out, winsorized, bounds, mean, std }; }
  for (const e of clipped) {
    let pct = clamp(50 + ((e.raw - mean) / std) * (50 / zSigma));
    if (dir === -1) pct = 100 - pct;
    out.set(e.i, Math.round(pct * 10) / 10);
  }
  return { out, winsorized, bounds, mean: Math.round(mean * 1000) / 1000, std: Math.round(std * 1000) / 1000 };
}

/* ------------------------------ 核心：一组候选打分 ------------------------------ */

/**
 * 对「同一类」的候选批量打分，就地写回 item.score / item.scoreParts，并返回组级 meta。
 * @param {Array<object>} items   每项须含 rawParts: [{k,label,raw,dir,desc,weight}]；
 *                                并保留 legacyScore / legacyParts（由 compose 产出）
 * @param {string} kind           trend|rebound|hot|dip|board|breakout
 * @param {object} opts           loadOptions() 的结果
 */
function scoreGroup(items, kind, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const n = Array.isArray(items) ? items.length : 0;
  const insufficient = n > 0 && n < o.minSample;   // n=0 不算「样本不足」，只是空组

  // 保留旧分供对照（只写一次，避免重复调用时覆盖）
  for (const it of items) {
    if (it.legacyScore == null && it.score != null) it.legacyScore = it.score;
    if (!it.legacyParts && Array.isArray(it.scoreParts)) it.legacyParts = it.scoreParts.map(p => ({ ...p }));
  }

  // ---- legacy 模式：直接回退原绝对阈值 + 固定权重 ----
  if (o.method === 'legacy') {
    for (const it of items) {
      it.score = it.legacyScore != null ? it.legacyScore : 0;
      it.scoreParts = it.legacyParts ? it.legacyParts.map(p => ({ ...p })) : [];
      it.scoreMeta = {
        method: 'legacy', kind, sampleSize: n, insufficient,
        tier: null, coverage: 1, note: 'legacy 对照模式：绝对阈值分段线性 + 固定权重，非横截面标准化'
      };
    }
    return groupMeta(items, kind, o, { insufficient, factorStats: [], methodUsed: 'legacy' });
  }

  // ---- 小样本：标「样本不足」，回退绝对阈值，不做横截面标准化 ----
  if (insufficient) {
    for (const it of items) {
      it.score = it.legacyScore != null ? it.legacyScore : 0;
      it.scoreParts = it.legacyParts ? it.legacyParts.map(p => ({ ...p })) : [];
      it.scoreMeta = {
        method: 'legacy-fallback', kind, sampleSize: n, insufficient: true,
        tier: null, coverage: 1,
        note: '横截面样本不足（' + n + ' < ' + o.minSample + '），百分位无统计意义；已回退绝对阈值打分并标注「样本不足」，勿用于分档或 IC 检验'
      };
    }
    return groupMeta(items, kind, o, { insufficient: true, factorStats: [], methodUsed: 'legacy-fallback' });
  }

  // ---- 收集每个因子的横截面 ----
  // 以第一项的 rawParts 顺序为准（同类由同一 judge 生成，结构一致）
  const template = (items.find(x => Array.isArray(x.rawParts) && x.rawParts.length) || {}).rawParts || [];
  const factorStats = [];
  const pctByKey = new Map();      // key -> Map(itemIndex -> pct)
  const metaByKey = new Map();     // key -> { dir, label, weight, ... }

  for (const f of template) {
    const key = f.k;
    const entries = [];
    for (let i = 0; i < n; i++) {
      const rp = (items[i].rawParts || []).find(x => x.k === key);
      const raw = rp ? rp.raw : null;
      if (isNum(raw)) entries.push({ i, raw });
    }
    const dir = f.dir === -1 ? -1 : 1;
    const w = (o.weighting === 'custom' && o.weights && o.weights[kind] && isNum(o.weights[kind][key]))
      ? o.weights[kind][key] : null;
    const bounds = entries.length >= 2 ? madBounds(entries.map(e => e.raw), o.winsorK) : null;
    let res;
    if (o.standardize === 'zscore' && bounds) {
      res = zscorePercentiles(entries, dir, bounds, o.zSigma);
    } else {
      res = rankPercentiles(entries, dir, bounds);
    }
    pctByKey.set(key, res.out);
    metaByKey.set(key, { key, label: f.label, dir, weight: w, desc: f.desc || null });
    factorStats.push({
      key, label: f.label, dir, sampleSize: entries.length,
      median: bounds ? Math.round(bounds.median * 1000) / 1000 : null,
      mad: bounds ? Math.round(bounds.mad * 1000) / 1000 : null,
      winsorLo: bounds && bounds.applicable ? Math.round(bounds.lo * 1000) / 1000 : null,
      winsorHi: bounds && bounds.applicable ? Math.round(bounds.hi * 1000) / 1000 : null,
      winsorized: res.winsorized || 0,
      mean: res.mean != null ? res.mean : null, std: res.std != null ? res.std : null
    });
  }

  // ---- 逐项合成 ----
  const numFactors = template.length || 1;
  for (let i = 0; i < n; i++) {
    const it = items[i];
    const parts = [];
    let sum = 0, knownW = 0, allW = 0;
    for (const f of template) {
      const key = f.k;
      const m = metaByKey.get(key);
      const w = m.weight != null ? m.weight : 1;          // 等权 => 每项 1
      allW += w;
      const rp = (it.rawParts || []).find(x => x.k === key);
      const pct = pctByKey.get(key).get(i);
      const sc = pct == null ? null : clamp(pct);
      parts.push({
        k: key, label: m.label, score: sc == null ? null : Math.round(sc),
        weight: w,
        desc: (rp && rp.desc) || m.desc || null
      });
      if (sc != null) { sum += sc * w; knownW += w; }
    }
    // 权重归一化为占比（便于前端/文档展示，合成口径用上面的 sum/knownW，不受影响）
    const denom = allW || 1;
    for (const p of parts) p.weight = Math.round((p.weight / denom) * 1000) / 1000;
    const score = knownW > 0 ? Math.round(clamp(sum / knownW)) : 0;
    const coverage = Math.round((knownW / denom) * 1000) / 1000;
    it.scoreParts = parts;
    it.score = score;
    it.scoreMeta = {
      method: 'percentile-' + o.standardize,
      weighting: o.weighting === 'custom' ? 'custom' : 'equal',
      kind, sampleSize: n, insufficient: false,
      coverage,
      note: coverage < 1
        ? ('有 ' + (numFactors - parts.filter(p => p.score != null).length) + ' 个分项数据缺失，已按已知项权重折算（覆盖率 ' + Math.round(coverage * 100) + '%），未用 0 填充')
        : '全部 ' + numFactors + ' 个分项数据齐全'
    };
  }

  // ---- 分档：按本类内总分排名分位 ----
  const cuts = Array.isArray(o.tierCuts) && o.tierCuts.length === 3 ? o.tierCuts : DEFAULTS.tierCuts;
  const order = items.map((it, i) => ({ i, s: it.score })).sort((a, b) => b.s - a.s || a.i - b.i);
  const rankPct = new Map();
  const denom = Math.max(1, n - 1);
  order.forEach((x, idx) => rankPct.set(x.i, n === 1 ? 50 : Math.round((1 - idx / denom) * 1000) / 10));
  for (let i = 0; i < n; i++) {
    const p = rankPct.get(i);
    const tier = p > cuts[0] ? 'A' : p > cuts[1] ? 'B' : p > cuts[2] ? 'C' : 'D';
    items[i].scoreMeta.tier = tier;
    items[i].scoreMeta.rankPct = p;
    items[i].scoreMeta.rank = order.findIndex(x => x.i === i) + 1;
  }

  return groupMeta(items, kind, o, { insufficient: false, factorStats, methodUsed: 'percentile-' + o.standardize });
}

function groupMeta(items, kind, o, extra) {
  const scores = items.map(x => x.score).filter(isNum);
  const mean = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const std = scores.length > 1
    ? Math.sqrt(scores.reduce((s, v) => s + (v - mean) ** 2, 0) / scores.length) : null;
  const tiers = { A: 0, B: 0, C: 0, D: 0, none: 0 };
  for (const it of items) {
    const t = it.scoreMeta && it.scoreMeta.tier;
    if (t && tiers[t] != null) tiers[t]++; else tiers.none++;
  }
  return {
    kind,
    method: extra.methodUsed,
    standardize: o.standardize,
    weighting: o.weighting === 'custom' ? 'custom' : 'equal',
    sampleSize: items.length,
    minSample: o.minSample,
    insufficient: extra.insufficient,
    winsorK: o.winsorK,
    madScale: o.madScale,
    tierCuts: o.tierCuts,
    tiers,
    scoreMean: mean == null ? null : Math.round(mean * 10) / 10,
    scoreStd: std == null ? null : Math.round(std * 10) / 10,
    distinctScores: new Set(scores).size,
    perfectScores: scores.filter(s => s >= 100).length,
    factorStats: extra.factorStats,
    boundary: '本评分是同一交易日、同一类候选内的横截面相对排序（0–100），跨日、跨类不可比；'
      + '不是涨跌预测、不是买卖建议。仅使用程序可观测的日线量价/热度指标，不含财务因子；'
      + '样本不足或数据缺失已显式标注，未用未来函数。'
  };
}

/** 批量处理 6 类，返回 { <kind>: meta }；就地修改 items */
function scoreAll(groups, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const metas = {};
  for (const [kind, items] of Object.entries(groups || {})) {
    metas[kind] = scoreGroup(Array.isArray(items) ? items : [], kind, o);
  }
  return metas;
}

/** 给输出 JSON 用的口径说明（替代原 SCORING_NOTE） */
function scoringNote(meta) {
  if (!meta) return '';
  const base = '横截面标准化评分 0–100：先在同类同日候选中对每个原始指标做 MAD 去极值诊断，'
    + '再按秩百分位（ties 平均秩，方向按指标含义翻转）映射到 0–100，'
    + '缺失分项不参与、按已知项权重折算，最后' + (meta.weighting === 'custom' ? '按配置权重' : '等权')
    + '合成并按类内排名分位划分 A/B/C/D 档。';
  if (meta.insufficient) return base + ' 本次样本不足（' + meta.sampleSize + ' < ' + meta.minSample + '），已标注「样本不足」并回退绝对阈值打分，不用于分档。';
  return base + ' 仅为同类内相对强弱排序，不是涨跌预测、不是买卖建议；跨类分数不可比。';
}

module.exports = {
  DEFAULTS, loadOptions, scoreGroup, scoreAll, scoringNote,
  // 供验收脚本直接检验的基元
  quantileSorted, madBounds, winsor, rankPercentiles, zscorePercentiles
};

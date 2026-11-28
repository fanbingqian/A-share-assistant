'use strict';
/**
 * verify-screener-score.js — 三类/四类选股横截面标准化评分验收
 *
 * 运行：node scripts/verify-screener-score.js
 * 不联网、不写业务数据；只在内存构造样本，断言评分层的统计性质、契约兼容与边界。
 */
const assert = require('node:assert/strict');
const S = require('../server/screener-score');
const screener = require('../server/screener');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  PASS  ' + name); }
  catch (e) { fail++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}

/** 构造 n 个候选：a 因子递增，b 因子每隔 3 个缺失且递减（dir=-1） */
function mk(n, base = 0, opts = {}) {
  return Array.from({ length: n }, (_, i) => ({
    code: '00000' + i, name: 'N' + i,
    score: 100, scoreParts: [{ k: 'a', label: 'A', score: 100, weight: 1, desc: 'a' }],
    rawParts: [
      { k: 'a', label: 'A', raw: base + i, dir: 1, desc: 'a=' + (base + i), weight: 1 },
      { k: 'b', label: 'B', raw: (opts.missing && i % 3 === 0) ? null : (100 - i * 3), dir: -1, desc: 'b', weight: 1 }
    ]
  }));
}
const O = (extra = {}) => ({ ...S.DEFAULTS, ...extra });

console.log('\n=== 1. 统计基元 ===');
check('quantileSorted 中位数与边界', () => {
  assert.equal(S.quantileSorted([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(S.quantileSorted([5], 0.5), 5);
  assert.equal(S.quantileSorted([], 0.5), null);
});
check('madBounds 中位数/MAD/边界正确', () => {
  const b = S.madBounds([1, 2, 3, 4, 100], 3);
  assert.equal(b.median, 3);
  assert.equal(b.mad, 1);                       // |1-3|,|2-3|,|3-3|,|4-3|,|100-3| => 1,1,0,2,97
  assert.ok(Math.abs(b.scale - 1.4826) < 1e-9);
  assert.ok(b.applicable === true);
  assert.ok(b.lo < b.median && b.hi > b.median);
});
check('madBounds 全同值 MAD=0 不截断', () => {
  const b = S.madBounds([7, 7, 7, 7], 3);
  assert.equal(b.mad, 0); assert.equal(b.applicable, false);
  assert.equal(b.lo, -Infinity); assert.equal(b.hi, Infinity);
});
check('winsor 截断到边界', () => {
  assert.equal(S.winsor(999, { lo: 0, hi: 10 }), 10);
  assert.equal(S.winsor(-999, { lo: 0, hi: 10 }), 0);
  assert.equal(S.winsor(5, { lo: 0, hi: 10 }), 5);
});
check('rankPercentiles 单调递增且落在 (0,100) 开区间（无绝对满分）', () => {
  const e = Array.from({ length: 6 }, (_, i) => ({ i, raw: i * 2 }));
  const r = S.rankPercentiles(e, 1, null);
  assert.ok(r.out.get(0) > 0 && r.out.get(5) < 100);   // 标准 percentile rank
  assert.ok(Math.abs(r.out.get(0) - 100 / 12) < 0.1);  // (0+0.5)/6*100 = 8.33 → 保留 1 位 8.3
  assert.ok(Math.abs(r.out.get(5) - 1100 / 12) < 0.1); // (5+0.5)/6*100 = 91.67 → 91.7
  for (let i = 1; i < 6; i++) assert.ok(r.out.get(i) > r.out.get(i - 1));
});
check('rankPercentiles dir=-1 完全翻转', () => {
  const e = Array.from({ length: 5 }, (_, i) => ({ i, raw: i }));
  const up = S.rankPercentiles(e, 1, null).out;
  const dn = S.rankPercentiles(e, -1, null).out;
  for (let i = 0; i < 5; i++) assert.equal(up.get(i) + dn.get(i), 100);
});
check('rankPercentiles ties 用平均秩（并列同分）', () => {
  const e = [{ i: 0, raw: 1 }, { i: 1, raw: 1 }, { i: 2, raw: 9 }];
  const r = S.rankPercentiles(e, 1, null).out;
  assert.equal(r.get(0), r.get(1));
  assert.ok(r.get(0) > 0 && r.get(0) < 100);
  assert.ok(r.get(2) < 100 && r.get(2) > r.get(0));
});
check('rankPercentiles 单样本给中性 50', () => {
  assert.equal(S.rankPercentiles([{ i: 0, raw: 42 }], 1, null).out.get(0), 50);
});
check('zscorePercentiles MAD 去极值生效且方向翻转', () => {
  const e = Array.from({ length: 20 }, (_, i) => ({ i, raw: i === 19 ? 10000 : i }));
  const b = S.madBounds(e.map(x => x.raw), 3);
  const r = S.zscorePercentiles(e, 1, b, 3);
  assert.ok(r.winsorized >= 1, '极值应被标记为截断');
  assert.ok(r.out.get(19) <= 100 && r.out.get(0) >= 0);
  assert.ok(r.out.get(19) > r.out.get(0));
});

console.log('\n=== 2. 契约与合成 ===');
check('score 是 0–100 整数，scoreParts 结构完整', () => {
  const g = mk(12, 3);
  S.scoreGroup(g, 'trend', O());
  for (const it of g) {
    assert.ok(Number.isInteger(it.score) && it.score >= 0 && it.score <= 100);
    assert.equal(it.scoreParts.length, it.rawParts.length);
    for (const p of it.scoreParts) {
      assert.ok('k' in p && 'label' in p && 'score' in p && 'weight' in p && 'desc' in p);
    }
  }
});
check('等权合成：单因子时总分等于该因子百分位', () => {
  const g = Array.from({ length: 8 }, (_, i) => ({
    code: 'x' + i, score: 0,
    scoreParts: [{ k: 'a', label: 'A', score: 0, weight: 1, desc: '' }],
    rawParts: [{ k: 'a', label: 'A', raw: i, dir: 1, desc: '', weight: 1 }]
  }));
  S.scoreGroup(g, 'trend', O());
  assert.ok(g[0].score > 0 && g[7].score < 100, '不应出现绝对 0/100');
  assert.ok(Math.abs(g[0].score - 6) <= 1);   // (0+0.5)/8*100 = 6.25
  assert.ok(Math.abs(g[7].score - 94) <= 1);  // (7+0.5)/8*100 = 93.75
  assert.ok(g[3].score > g[2].score);
});
check('dir=-1 因子：原始值越小分越高', () => {
  const g = Array.from({ length: 6 }, (_, i) => ({
    code: 'x' + i, score: 0, scoreParts: [{ k: 'v', label: 'V', score: 0, weight: 1, desc: '' }],
    rawParts: [{ k: 'v', label: 'V', raw: i * 10, dir: -1, desc: '', weight: 1 }]
  }));
  S.scoreGroup(g, 'dip', O());
  assert.ok(g[0].score > g[5].score);
  assert.ok(g[0].score < 100 && g[5].score > 0);
});
check('缺失值不按 0 填充：按已知项折算 + coverage 记录', () => {
  const g = mk(9, 0, { missing: true });
  S.scoreGroup(g, 'trend', O());
  const missing = g.filter(x => x.rawParts.some(p => p.raw == null));
  assert.ok(missing.length > 0);
  for (const it of missing) {
    const p = it.scoreParts.find(x => x.k === 'b');
    assert.equal(p.score, null, '缺失分项的 score 应为 null 而非 0');
    assert.ok(it.scoreMeta.coverage < 1);
    assert.match(it.scoreMeta.note, /缺失/);
  }
  const full = g.find(x => x.rawParts.every(p => p.raw != null));
  assert.equal(full.scoreMeta.coverage, 1);
});
check('custom 权重与等权结果不同，且权重归一化为占比', () => {
  // 两个因子刻意不共线：a 单调递增，b 为打乱序列（dir=-1），加权结果才会分化
  const bSeq = [50, 5, 80, 20, 65, 35, 95, 10, 75, 40];
  const build = () => Array.from({ length: 10 }, (_, i) => ({
    code: 'x' + i, score: 0,
    scoreParts: [{ k: 'a', label: 'A', score: 0, weight: 1, desc: '' }],
    rawParts: [
      { k: 'a', label: 'A', raw: i, dir: 1, desc: '', weight: 1 },
      { k: 'b', label: 'B', raw: bSeq[i], dir: -1, desc: '', weight: 1 }
    ]
  }));
  const g1 = build(), g2 = build();
  S.scoreGroup(g1, 'trend', O());
  S.scoreGroup(g2, 'trend', O({ weighting: 'custom', weights: { trend: { a: 6, b: 1 } } }));
  assert.notDeepEqual(g1.map(x => x.score), g2.map(x => x.score));
  const sum = g2[0].scoreParts.reduce((s, p) => s + p.weight, 0);
  assert.ok(Math.abs(sum - 1) < 0.01, '权重合计应为 1，实际 ' + sum);
  assert.ok(Math.abs(g2[0].scoreParts[0].weight - 6 / 7) < 0.01);
});
check('分档 A/B/C/D：按类内排名分位切，最高分必为 A', () => {
  const g = mk(20, 0);
  const meta = S.scoreGroup(g, 'trend', O());
  const tiers = g.map(x => x.scoreMeta.tier);
  assert.ok(tiers.includes('A') && tiers.includes('B') && tiers.includes('C') && tiers.includes('D'));
  const best = g.reduce((a, b) => a.score >= b.score ? a : b);
  assert.equal(best.scoreMeta.tier, 'A');
  assert.equal(best.scoreMeta.rank, 1);
  assert.ok(meta.tiers.A + meta.tiers.B + meta.tiers.C + meta.tiers.D === 20);
});

console.log('\n=== 3. 边界与回滚 ===');
check('样本不足：标 insufficient、tier=null、回退 legacyScore', () => {
  const g = mk(3, 1);
  const m = S.scoreGroup(g, 'rebound', O());
  assert.equal(m.insufficient, true);
  assert.equal(m.method, 'legacy-fallback');
  for (const it of g) {
    assert.equal(it.score, 100, '应回退到原绝对阈值分');
    assert.equal(it.scoreMeta.tier, null);
    assert.match(it.scoreMeta.note, /样本不足/);
  }
  assert.match(S.scoringNote(m), /样本不足/);
});
check('空组不报错、不标样本不足', () => {
  const m = S.scoreGroup([], 'hot', O());
  assert.equal(m.sampleSize, 0); assert.equal(m.insufficient, false);
});
check('legacy 模式：score 等于 legacyScore、scoreParts 等于 legacyParts', () => {
  const g = mk(10, 2);
  const before = g.map(x => x.score);
  const m = S.scoreGroup(g, 'trend', O({ method: 'legacy' }));
  assert.equal(m.method, 'legacy');
  assert.deepEqual(g.map(x => x.score), before);
  assert.deepEqual(g.map(x => x.legacyScore), before);
  assert.equal(g[0].scoreMeta.tier, null);
});
check('legacyScore/legacyParts 不被二次调用覆盖', () => {
  const g = mk(8, 4);
  S.scoreGroup(g, 'trend', O());
  const ls = g.map(x => x.legacyScore), lp = JSON.stringify(g.map(x => x.legacyParts));
  S.scoreGroup(g, 'trend', O({ method: 'legacy' }));
  assert.deepEqual(g.map(x => x.legacyScore), ls);
  assert.equal(JSON.stringify(g.map(x => x.legacyParts)), lp);
});
check('跨类独立：同批数据不同 kind 不互相污染', () => {
  const a = mk(10, 0), b = mk(10, 0);
  const r = S.scoreAll({ trend: a, dip: b }, O());
  assert.equal(r.trend.sampleSize, 10); assert.equal(r.dip.sampleSize, 10);
  assert.deepEqual(a.map(x => x.score), b.map(x => x.score));
  assert.equal(a[0].scoreMeta.kind, 'trend'); assert.equal(b[0].scoreMeta.kind, 'dip');
});
check('scoringNote 含关键口径与免责', () => {
  const g = mk(10, 0); const m = S.scoreGroup(g, 'trend', O());
  const t = S.scoringNote(m);
  assert.match(t, /横截面/); assert.match(t, /百分位|秩/);
  assert.match(t, /不是涨跌预测/); assert.match(t, /不是买卖建议/);
  assert.match(t, /跨类分数不可比|跨日/);
});

console.log('\n=== 4. 与 screener.js 的集成 ===');
check('config 默认值存在且方法为 percentile/equal/rank', () => {
  const o = S.loadOptions();
  assert.equal(o.method, 'percentile');
  assert.equal(o.weighting, 'equal');
  assert.equal(o.standardize, 'rank');
  assert.equal(o.minSample, 5);
  assert.equal(o.winsorK, 3);
});
check('6 个判定器均输出 rawParts（形态 + 原始指标分离）', () => {
  const bars = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
  const up = bars(45, i => { const c = 10 + i * 0.12; return { d: 'd' + i, o: c - 0.05, c, h: c + 0.08, l: c - 0.10, v: 1000 + i * 5 }; });
  const upV = up.slice(); upV[44] = { ...upV[44], v: 1800 };
  const dip = bars(45, i => { const c = 10 + i * 0.10, last = i === 44; return { d: 'd' + i, o: c - 0.05, c, h: c + 0.08, l: last ? c - 0.30 : c - 0.10, v: last ? 900 : 1000 }; });
  const crash = bars(45, i => { const c = i < 30 ? 10 + i * 0.15 : 14.5 - (i - 30) * 0.35, last = i === 44; return { d: 'd' + i, o: c + 0.2, c, h: c + 0.25, l: last ? c - 1.0 : c - 0.05, v: 1000 }; });
  const ctx = {
    ret5ByCode: new Map([['000001', 12], ['000002', 2], ['000003', 1]]), marketRet5: 1,
    attentionByCode: new Map([['000001', { conceptTags: ['AI'], heatScore: 60 }]]),
    tagToCodes: new Map([['AI', ['000001', '000002', '000003']]]),
    limitUpByCode: new Map(), nameOf: () => 'X'
  };
  const bctx = { limitUpList: [{ code: '000001', name: 'A', boards: 2, sealRatio: 3, breakCount: 0, firstSealMin: 10, chaseRisk: 30 }], nameOf: () => 'A' };
  const cases = {
    trend: screener.judgeTrend(up), rebound: screener.judgeRebound(crash),
    hot: screener.judgeHot('000001', ctx), dip: screener.judgeDip(dip),
    breakout: screener.judgeBreakout(upV),
    board: screener.judgeBoardFromCache(bctx)[0]
  };
  for (const [k, it] of Object.entries(cases)) {
    assert.ok(it, k + ' 判定器未返回（合成样本需满足入选条件）');
    assert.ok(Array.isArray(it.rawParts) && it.rawParts.length >= 4, k + ' 缺 rawParts');
    assert.equal(it.scoreParts.length, it.rawParts.length, k + ' parts/rawParts 长度应一致');
    for (const p of it.rawParts) {
      assert.ok('k' in p && 'dir' in p && ('raw' in p), k + ' rawParts 字段不全');
      assert.ok(p.dir === 1 || p.dir === -1);
    }
  }
});
check('端到端：6 类合成候选接入 scoreAll 后区分度提升', () => {
  const groups = {};
  for (const k of ['trend', 'rebound', 'hot', 'dip', 'board', 'breakout']) groups[k] = mk(15, k.length);
  const metas = S.scoreAll(groups, O());
  for (const [k, m] of Object.entries(metas)) {
    assert.equal(m.sampleSize, 15);
    assert.ok(m.distinctScores >= 10, k + ' 区分度不足：' + m.distinctScores);
    assert.equal(m.perfectScores, 0, k + ' 不应出现满分饱和');
  }
});

console.log('\n=== 5. 真实数据新旧分布对比 ===');
const fs = require('node:fs');
const path = require('node:path');
const DATA = path.join(__dirname, '..', 'data');
const FILES = {
  trend: 'trend-screen.json', rebound: 'rebound-screen.json', hot: 'hot-screen.json',
  dip: 'dip-screen.json', board: 'board-screen.json', breakout: 'breakout-screen.json'
};
function dist(arr) {
  const s = arr.map(x => Number(x.score) || 0);
  return {
    n: s.length, perfect: s.filter(v => v >= 100).length,
    distinct: new Set(s).size,
    mean: s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length * 10) / 10 : 0,
    std: s.length > 1 ? Math.round(Math.sqrt(s.reduce((a, v) => a + (v - s.reduce((x, y) => x + y, 0) / s.length) ** 2, 0) / s.length) * 10) / 10 : 0
  };
}
console.log('  注：旧版 screen JSON 未保存 rawParts，此处只能用「已饱和的旧分项分」当输入做形状演示；');
console.log('      并列值多会压低区分度（如 dip 9→5）。真实运行时输入是连续原始指标，区分度更高。');
let compared = 0;
for (const [kind, f] of Object.entries(FILES)) {
  const p = path.join(DATA, f);
  if (!fs.existsSync(p)) { console.log('  SKIP  ' + kind + '（无数据文件）'); continue; }
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const items = j.items || [];
  if (!items.length) { console.log('  SKIP  ' + kind + '（0 只候选）'); continue; }
  const old = dist(items);
  // 用现有 scoreParts 的分项分数作横截面输入，模拟同一批候选在标准化口径下的分布
  // （真实运行时输入是 rawParts 原始指标，此处仅用于演示「消除满分饱和」的分布变化）
  const sim = items.map((it, i) => ({
    code: it.code, score: it.score, scoreParts: it.scoreParts,
    rawParts: (it.scoreParts || []).map(p => ({ k: p.k, label: p.label, raw: Number(p.score) || 0, dir: 1, desc: p.desc, weight: 1 }))
  }));
  // 分项分数完全相同（全 100）时百分位无区分度，属预期的口径限制；仅统计不改文件
  const m = S.scoreGroup(sim, kind, O());
  console.log('  ' + kind.padEnd(9) + '  旧: n=' + String(old.n).padStart(3) + ' 满分=' + String(old.perfect).padStart(3) +
    ' 不同分=' + String(old.distinct).padStart(3) + ' 均值=' + old.mean + ' 标准差=' + old.std);
  console.log('  ' + ''.padEnd(9) + '  新(模拟): n=' + String(m.sampleSize).padStart(3) + ' 满分=' + String(m.perfectScores).padStart(3) +
    ' 不同分=' + String(m.distinctScores).padStart(3) + ' 均值=' + m.scoreMean + ' 标准差=' + m.scoreStd +
    (m.method === 'legacy-fallback' ? '  [样本不足→回退]' : ''));
  compared++;
}
check('至少一类真实数据可对比', () => assert.ok(compared > 0));

console.log('\n=== 结果 ===');
console.log('  PASS ' + pass + ' / FAIL ' + fail);
if (fail) process.exit(1);

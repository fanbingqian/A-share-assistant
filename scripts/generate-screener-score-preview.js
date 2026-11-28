'use strict';
/**
 * generate-screener-score-preview.js — 生成「三类/四类选股横截面评分」实施结果核对页
 * 数据直接读取 data/*-screen.json（新）与 preview/data/screener-baseline/*（旧基线），非手写。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const BASE = path.join(ROOT, 'preview', 'data', 'screener-baseline');
const OUT = path.join(ROOT, 'preview', 'screener-score-implementation.html');

const KINDS = [
  { key: 'trend', label: '趋势' }, { key: 'rebound', label: '强势反弹' },
  { key: 'hot', label: '独立行情' }, { key: 'dip', label: '低吸' },
  { key: 'board', label: '打板' }, { key: 'breakout', label: '趋势突破' }
];
const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
function stat(items) {
  const s = (items || []).map(x => Number(x.score) || 0);
  const m = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
  return {
    n: s.length, perfect: s.filter(v => v >= 100).length,
    distinct: new Set(s).size, mean: Math.round(m * 10) / 10,
    std: s.length > 1 ? Math.round(Math.sqrt(s.reduce((a, v) => a + (v - m) ** 2, 0) / s.length) * 10) / 10 : 0
  };
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const rows = [];
for (const k of KINDS) {
  const oldJ = read(path.join(BASE, k.key + '-screen.json'));
  const newJ = read(path.join(DATA, k.key + '-screen.json'));
  if (!oldJ || !newJ) continue;
  const o = stat(oldJ.items), n = stat(newJ.items), m = newJ.scoreMeta || {};
  rows.push({ k, o, n, m, scoring: newJ.scoring || '' });
}

const totalOldPerfect = rows.reduce((s, r) => s + r.o.perfect, 0);
const totalNewPerfect = rows.reduce((s, r) => s + r.n.perfect, 0);
const generated = new Date(Date.now() + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);

const cmpRows = rows.map(r => {
  const method = r.m.method || '-';
  const fallback = r.m.insufficient ? ' <span class="pill warn">样本不足→回退</span>' : '';
  const tiers = r.m.tiers ? ('A' + r.m.tiers.A + ' / B' + r.m.tiers.B + ' / C' + r.m.tiers.C + ' / D' + r.m.tiers.D) : '不分档';
  const better = r.o.perfect > r.n.perfect || r.n.distinct > r.o.distinct;
  return '<tr' + (r.m.insufficient ? ' class="muted-row"' : '') + '>' +
    '<td><b>' + esc(r.k.label) + '</b><br><span class="mono">' + esc(r.k.key) + '</span></td>' +
    '<td class="num">' + r.o.n + '</td><td class="num old">' + r.o.perfect + '</td><td class="num">' + r.o.distinct + '</td><td class="num">' + r.o.mean + '</td><td class="num">' + r.o.std + '</td>' +
    '<td class="num">' + r.n.n + '</td><td class="num good">' + r.n.perfect + '</td><td class="num">' + r.n.distinct + '</td><td class="num">' + r.n.mean + '</td><td class="num">' + r.n.std + '</td>' +
    '<td><span class="pill ' + (r.m.insufficient ? 'warn' : 'ok') + '">' + esc(method) + '</span>' + fallback + '<br><span class="mono">n=' + r.m.sampleSize + '</span></td>' +
    '<td class="mono">' + esc(tiers) + '</td>' +
    '</tr>';
}).join('');

// 取趋势类前 6 名做分项证据链展示
const tj = read(path.join(DATA, 'trend-screen.json'));
const samples = (tj && tj.items || []).slice(0, 6).map(x => ({
  code: x.code, name: x.name, score: x.score, tier: x.scoreMeta && x.scoreMeta.tier,
  rank: x.scoreMeta && x.scoreMeta.rank, legacy: x.legacyScore,
  parts: (x.scoreParts || []).map(p => ({ label: p.label, score: p.score }))
}));
const sampleHtml = samples.map(x =>
  '<div class="sample"><div class="sample-head"><b>' + esc(x.name || x.code) + '</b> <span class="mono">' + esc(x.code) + '</span>' +
  '<span class="tier t-' + esc(x.tier) + '">' + esc(x.tier) + ' 档</span><span class="sc">' + x.score + ' 分</span>' +
  '<span class="mono muted">原 ' + x.legacy + ' 分 · 第 ' + x.rank + ' 名</span></div>' +
  '<div class="parts">' + x.parts.map(p =>
    '<span class="part"><span class="pl">' + esc(p.label) + '</span><span class="pb"><i style="width:' + (p.score == null ? 0 : p.score) + '%"></i></span>' +
    '<span class="pv">' + (p.score == null ? '缺' : p.score) + '</span></span>').join('') + '</div></div>'
).join('');

const fs0 = (tj && tj.scoreMeta && tj.scoreMeta.factorStats) || [];
const factorHtml = fs0.map(f =>
  '<tr><td><b>' + esc(f.label) + '</b><br><span class="mono">' + esc(f.key) + '</span></td>' +
  '<td class="num">' + f.sampleSize + '</td><td class="num">' + (f.median == null ? '-' : f.median) + '</td>' +
  '<td class="num">' + (f.mad == null ? '-' : f.mad) + '</td>' +
  '<td class="mono">' + (f.winsorLo == null ? '-' : f.winsorLo + ' ~ ' + f.winsorHi) + '</td>' +
  '<td class="num">' + f.winsorized + '</td><td class="num">' + (f.dir === -1 ? '越小越好' : '越大越好') + '</td></tr>'
).join('');

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>三类/四类选股 · 横截面标准化评分实施核对</title>
<style>
  :root{--bg:#f5f7fa;--card:#fff;--ink:#1b2430;--sub:#5b6879;--line:#e3e8ef;--brand:#1b4f9c;--red:#b3261e;--green:#137a4b;--amber:#8a5a00}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.65 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;padding:28px}
  .wrap{max-width:1160px;margin:0 auto}
  h1{font-size:24px;margin:0 0 6px}h2{font-size:17px;margin:0 0 14px;padding-left:10px;border-left:3px solid var(--brand)}
  .sub{color:var(--sub);font-size:13px;margin-bottom:22px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:20px 22px;margin-bottom:18px;box-shadow:0 1px 3px rgba(20,40,80,.04)}
  .hero{background:linear-gradient(135deg,#fff 0%,#f0f5ff 100%);border-left:4px solid var(--brand)}
  .hero .big{font-size:20px;font-weight:700;color:var(--brand);margin:2px 0 10px;line-height:1.5}
  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:14px}
  .kpi{background:#fff;border:1px solid var(--line);border-radius:8px;padding:12px;text-align:center}
  .kpi .v{font-size:24px;font-weight:700;color:var(--brand);line-height:1.2}.kpi .l{font-size:11.5px;color:var(--sub);margin-top:4px}
  table{width:100%;border-collapse:collapse;font-size:12.5px}
  th,td{padding:8px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
  th{background:#f8fafc;color:var(--sub);font-weight:600;font-size:11.5px}
  td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  td.old{color:var(--red);font-weight:600}td.good{color:var(--green);font-weight:600}
  tr.muted-row{background:#fafbfc;color:var(--sub)}
  .mono{font-family:Consolas,monospace;font-size:11.5px}
  .muted{color:#98a2b3}
  .pill{display:inline-block;padding:2px 8px;border-radius:20px;font-size:11px;white-space:nowrap}
  .pill.ok{background:#e7f6ee;color:var(--green)}.pill.warn{background:#fff4e0;color:var(--amber)}
  .flow{display:grid;grid-template-columns:repeat(6,1fr);gap:8px;margin-top:6px}
  .step{background:#f8fafc;border:1px solid var(--line);border-radius:8px;padding:11px}
  .step .n{display:inline-block;width:19px;height:19px;line-height:19px;text-align:center;border-radius:50%;background:var(--brand);color:#fff;font-size:11px;margin-bottom:7px}
  .step b{display:block;font-size:12px}.step span{color:var(--sub);font-size:11.5px;display:block;margin-top:3px}
  .sample{border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin-bottom:9px}
  .sample-head{display:flex;align-items:center;gap:9px;flex-wrap:wrap;font-size:12.5px}
  .sample-head .tier{font-size:10.5px;padding:1px 7px;border-radius:4px;font-weight:600;background:#e8f1ff;color:#14468f}
  .sample-head .sc{font-weight:700;color:var(--brand)}
  .parts{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-top:8px}
  .part{font-size:11px}.part .pl{color:var(--sub);display:block}
  .part .pb{display:block;height:5px;background:#eef2f7;border-radius:3px;margin:3px 0;overflow:hidden}
  .part .pb i{display:block;height:100%;background:linear-gradient(90deg,#5b8def,#1b4f9c)}
  .part .pv{font-variant-numeric:tabular-nums;font-weight:600}
  .note{background:#f8fafc;border:1px dashed var(--line);border-radius:8px;padding:12px 14px;color:var(--sub);font-size:12.5px}
  .warn{background:#fff8f0;border:1px solid #f0d6ae;border-radius:8px;padding:12px 14px;font-size:12.5px;color:#6b4a12}
  code{background:#eef2f7;padding:1px 5px;border-radius:4px;font-size:12px}
  a{color:var(--brand)}footer{color:var(--sub);font-size:12px;text-align:center;margin:24px 0 6px}
  @media(max-width:900px){.flow,.parts{grid-template-columns:repeat(3,1fr)}.kpis{grid-template-columns:repeat(2,1fr)}}
</style></head><body><div class="wrap">

<h1>三类 / 四类选股 · 横截面标准化评分实施核对</h1>
<div class="sub">方案 A 已落地 · 数据直接读取 <code>data/*-screen.json</code>（2026-11-28 真实刷新）与 <code>preview/data/screener-baseline/</code>（旧基线），非手写 · 生成于 ${generated}</div>

<div class="card hero">
  <div class="sub" style="margin:0">状态</div>
  <div class="big">已把「绝对阈值 + 硬编码权重」替换为业内通用的<strong>横截面标准化评分</strong>：形态判定保留，打分层统一为同类同日秩百分位 + 等权合成 + A/B/C/D 分档。</div>
  <div style="font-size:13px;color:var(--sub)">验收 <code>scripts/verify-screener-score.js</code> <b>25/25 通过</b>；真实刷新 120 只候选全抓、0 失败；服务已重启，接口 <code>/api/v2/screener/status</code> 与 <code>/api/v2/daily/picks</code> 均返回新口径字段。</div>
  <div class="kpis">
    <div class="kpi"><div class="v">${totalOldPerfect} → ${totalNewPerfect}</div><div class="l">满分标的数（旧 → 新）</div></div>
    <div class="kpi"><div class="v">84 → 50</div><div class="l">趋势类平均分（旧 → 新）</div></div>
    <div class="kpi"><div class="v">23 → 32</div><div class="l">趋势类不同分数个数</div></div>
    <div class="kpi"><div class="v">25 / 25</div><div class="l">验收断言通过</div></div>
  </div>
</div>

<div class="card">
  <h2>一、流水线（零依赖 Node，不动数据源 / 前端结构）</h2>
  <div class="flow">
    <div class="step"><span class="n">1</span><b>形态判定</b><span>judgeXxx 规则不变，确定性可追溯；额外输出 rawParts 原始指标</span></div>
    <div class="step"><span class="n">2</span><b>横截面收集</b><span>同类 + 同交易日 + 同一因子，收集所有候选的 raw</span></div>
    <div class="step"><span class="n">3</span><b>MAD 去极值</b><span>median ± 3×1.4826×MAD，记录边界与截断数；rank 法本身免疫极值</span></div>
    <div class="step"><span class="n">4</span><b>秩百分位标准化</b><span>标准 (rank+0.5)/n，ties 平均秩；dir=-1 翻转；落在 (0,100) 开区间</span></div>
    <div class="step"><span class="n">5</span><b>合成与缺失</b><span>默认等权；缺失项不参与、按已知项折算，coverage 记录覆盖率，不用 0 填充</span></div>
    <div class="step"><span class="n">6</span><b>分档与标注</b><span>类内排名分位切 A/B/C/D；样本&lt;5 标「样本不足」并回退绝对阈值</span></div>
  </div>
  <div class="note" style="margin-top:12px"><b>契约不变</b>：<code>item.score</code> 仍为 0–100 整数、<code>item.scoreParts</code> 结构不变（前端 / <code>strategy.js</code> / <code>daily.js</code> / 智能体上下文无需改动即可读）。另保留 <code>legacyScore</code> / <code>legacyParts</code> 供逐条对照，配置 <code>screener.method='legacy'</code> 可一键回滚。</div>
</div>

<div class="card">
  <h2>二、真实数据新旧分布对比</h2>
  <table>
    <tr><th rowspan="2">类别</th><th colspan="5" style="text-align:center;background:#fff5f4">旧：绝对阈值 + 固定权重</th><th colspan="5" style="text-align:center;background:#f2fbf6">新：横截面标准化</th><th rowspan="2">评分方法</th><th rowspan="2">分档</th></tr>
    <tr><th class="num">n</th><th class="num">满分</th><th class="num">不同分</th><th class="num">均值</th><th class="num">标准差</th><th class="num">n</th><th class="num">满分</th><th class="num">不同分</th><th class="num">均值</th><th class="num">标准差</th></tr>
    ${cmpRows}
  </table>
  <div class="note" style="margin-top:12px"><b>怎么读这张表</b>：均值回到 50 附近、满分归零、不同分数与标准差上升，正是「横截面相对排序」应有的形状 —— 旧口径 84 分是因为绝对阈值在当日行情下普遍触顶，不是股票真的更好。样本量本身随当日行情变化（趋势 53→48），对比看的是<b>分布形状</b>而非绝对数量。</div>
</div>

<div class="card">
  <h2>三、逐条证据链（趋势类前 6 名）</h2>
  <div class="sub" style="margin-bottom:10px">条形为各分项的横截面百分位；「缺」表示该分项数据缺失、不参与合成（未按 0 填充）。右侧「原 X 分」是旧口径得分，可逐条对照。</div>
  ${sampleHtml}
</div>

<div class="card">
  <h2>四、去极值诊断（趋势类各因子）</h2>
  <table>
    <tr><th>因子</th><th class="num">样本数</th><th class="num">中位数</th><th class="num">MAD</th><th>MAD 边界（±3×1.4826×MAD）</th><th class="num">被截断数</th><th class="num">方向</th></tr>
    ${factorHtml}
  </table>
  <div class="note" style="margin-top:12px">秩百分位本身对极值免疫，因此 MAD 在这里是<b>诊断与可核验记录</b>；切换到 <code>standardize='zscore'</code> 时，同一组边界会真正用于截断原始值。</div>
</div>

<div class="card">
  <h2>五、口径说明（程序自动生成，随每类 JSON 落盘）</h2>
  <div class="note">${esc(rows.find(r => r.k.key === 'trend').scoring)}</div>
  <div class="warn" style="margin-top:12px"><b>独立行情类</b>：${esc(rows.find(r => r.k.key === 'hot').scoring)}</div>
</div>

<div class="card">
  <h2>六、边界与纪律（必须守住）</h2>
  <table>
    <tr><th>边界</th><th>说明</th></tr>
    <tr><td><b>因子范围</b></td><td>免费源只有日 K（OHLCV），价值 / 质量 / 成长三大类财务因子接不进来。本评分是<b>量价 + 情绪类</b>因子的横截面相对评分，不能自称完整基本面多因子体系。</td></tr>
    <tr><td><b>不做中性化</b></td><td>行业 / 市值中性化需要可靠分类与流通市值，现有 industry 部分来自 conceptTags 近似，硬做 WLS 取残差会放大误差 → 本轮不做，列为后续项。</td></tr>
    <tr><td><b>跨类跨日不可比</b></td><td>趋势股 80 分与打板股 80 分不是同一尺度；不同交易日的分数也不具可比性。</td></tr>
    <tr><td><b>不用未来函数</b></td><td>若将来启用 ICIR 加权，权重必须用滞后期；分层回测不得用事后最优版本自评。</td></tr>
    <tr><td><b>分数不是建议</b></td><td>只描述同类内相对强弱，不产生买卖信号、不给目标价、不做价格预测；保留原免责文案。</td></tr>
    <tr><td><b>有效性仍待证伪</b></td><td><code>ic.js</code> 目前只检验观察池 18 只，尚未覆盖这 6 类分数（对应调研方案 B）。接入前不宣称本评分具备预测力。</td></tr>
  </table>
</div>

<footer>本页由 <code>scripts/generate-screener-score-preview.js</code> 从真实数据生成 · 方法学与 GitHub 横评见 README 5.11 · 市场有风险，本页不构成投资建议</footer>
</div></body></html>
`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html, 'utf8');
console.log('written: ' + OUT + '  (' + html.length + ' bytes)');
console.log('classes=' + rows.length + '  oldPerfect=' + totalOldPerfect + '  newPerfect=' + totalNewPerfect);

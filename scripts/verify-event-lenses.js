'use strict';
/**
 * verify-event-lenses.js — 事件分级 / 六透镜路由 / 出处校验 / 汇总分簇 验收
 *
 * 覆盖 2026-11-30 外部证据核验提出的 5 处修正：
 *   ① 六透镜降格为非标准启发式清单   ② 阈值可配 + 命中率日志 + 人工覆盖 + 敏感性
 *   ③ 生成后出处校验（output rail）  ④ 金标准回归集 + 幻觉注入 + 越界率指标
 *   ⑤ 三条口径说破 + 防 over-refusal
 *
 * 运行：node scripts/verify-event-lenses.js
 * 全部为确定性离线断言，不联网、不调用 LLM、不写生产数据。
 */
const fs = require('node:fs');
const path = require('node:path');
const L = require('../server/event-lenses');
const nf = require('../server/news-flash');
const cfgMod = require('../server/config');

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  ok   ' + name); }
  else { FAIL++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}
function group(t) { console.log('\n=== ' + t + ' ==='); }
const TODAY = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const GOLDEN = path.join(__dirname, '..', 'data', 'event-lenses-golden.jsonl');

const GIFT = {
  title: 'SpaceX 拟向数千万未成年人赠股：新发行 A 类普通股与马斯克个人存量股并行，B 类股每股 10 票保留 85.1% 投票权，个人部分 2027 年 6 月锁定期满后分批划转，招股书与公司章程已披露并向 SEC 备案',
  desc: '公司赠股来自新发行股份会摊薄原有股东，税法新规下可递延资本利得，涉及儿童与普惠议题',
  source: '证券时报'
};
const LPR = { title: '央行公布 11 月 LPR 报价维持不变', desc: '贷款市场报价利率', source: '中国人民银行' };

/* ------------------------------------------------------------------ */
group('A. 常量 / 配置 / 三条口径');
ok('A1 DIMS 为 6 维且 key 唯一', L.DIMS.length === 6 && new Set(L.DIMS.map(d => d.key)).size === 6);
ok('A2 LENSES 为 6 个且 id 唯一', L.LENSES.length === 6 && new Set(L.LENSES.map(x => x.id)).size === 6);
ok('A3 CAVEATS 恰好 3 条口径', Array.isArray(L.CAVEATS) && L.CAVEATS.length === 3);
ok('A4 口径① 声明锚点只是词表代理', L.CAVEATS[0].includes('词表代理') && L.CAVEATS[0].includes('证据充分'));
ok('A5 口径② 声明不收敛是取舍而非学理更优', L.CAVEATS[1].includes('主动放弃') && L.CAVEATS[1].includes('不等于学理更优'));
ok('A6 口径③ 声明无同类可对标 / 无外部效度验证', L.CAVEATS[2].includes('无同类') && L.CAVEATS[2].includes('无外部效度验证'));
ok('A7 六透镜非标准分类声明', L.LENS_STANDARD_NOTE.includes('非完备') && L.LENS_STANDARD_NOTE.includes('无权威 taxonomy'));
ok('A8 默认阈值 sThreshold=4 / aThreshold=2 / softSignal=true', L.DEFAULTS.sThreshold === 4 && L.DEFAULTS.aThreshold === 2 && L.DEFAULTS.softSignal === true);
ok('A9 默认关闭 B′ 多透镜提示词（A′ 不改生产解读）', L.DEFAULTS.enableMultiLensPrompt === false);
ok('A10 status().calibration.calibrated === false', L.status().calibration.calibrated === false);
ok('A11 config 有 eventLenses 段且默认关闭 B′', !!(cfgMod.DEFAULT_CONFIG.eventLenses) && cfgMod.DEFAULT_CONFIG.eventLenses.enableMultiLensPrompt === false);
ok('A12 provenanceNote 声明不等于事实为真', L.PROVENANCE_NOTE.includes('不等于事实为真'));

/* ------------------------------------------------------------------ */
group('B. 门禁 1 · 事实锚点准入 / 防 over-refusal');
{
  const q1 = L.qualify(LPR);
  ok('B1 常规 LPR 准入（主体+动作+非表态）', q1.admitted === true && q1.level === null, JSON.stringify(q1.checks));
  ok('B2 无锚点词只标 anchorWeak，不硬拒（防 over-refusal）', q1.checks.anchor === false && q1.reason.includes('主体与动作明确'));
  ok('B3 overRefusalGuard 标记', q1.overRefusalGuard === true);
  const q2 = L.qualify({ title: '马斯克在社交平台发帖表示看好 AI', desc: '', source: '媒体' });
  ok('B4 纯表态 → C / 未准入', q2.admitted === false && q2.level === 'C');
  const q3 = L.qualify({ title: '特朗普在 Truth Social 发文宣布关税计划', source: 'CNBC',
    founder: { isFounder: true, socialEcho: true, verified: false, narrative: true } });
  ok('B5 社媒转述 → C', q3.admitted === false && q3.reason.includes('媒体转述'));
  const q4 = L.qualify({ title: '据知情人士透露某公司拟收购芯片企业', source: '自媒体' });
  ok('B6 匿名信源 → C', q4.admitted === false && q4.checks.anonymous === true);
  // 关键回归：normNews 给所有条目塞 founder:{isFounder:false,verified:false,narrative:true}，不得误判
  const q5 = L.qualify({ title: '央行公布 LPR 报价维持不变', source: '人民银行',
    founder: { isFounder: false, verified: false, narrative: true } });
  ok('B7 非人物新闻的 verified=false 不触发线索层', q5.admitted === true && q5.checks.unverifiedSocial === false);
  ok('B8 人物新闻 reason 不用「无主体」误述', !q3.reason.includes('未识别到明确主体'));
}

/* ------------------------------------------------------------------ */
group('C. 门禁 2 · 六维计分 / 阈值 / 校准日志');
{
  const c = L.complexity(GIFT, { logHitRates: false });
  ok('C1 赠股示例 6/6 维全中', c.score === 6 && c.max === 6, JSON.stringify(c.dims));
  ok('C2 LPR 0 维（点状事实不硬套）', L.complexity(LPR, { logHitRates: false }).score === 0);
  const rS = L.route(GIFT, { logHitRates: false });
  ok('C3 默认阈值下赠股 → S', rS.level === 'S' && rS.calibrated === false && rS.softSignal === true);
  const r7 = L.route(GIFT, { sThreshold: 7, logHitRates: false });
  ok('C4 阈值可配：sThreshold=7 → 非 S', r7.level !== 'S' && r7.basis.includes('7'));
  const key = GIFT.title;
  const rOv = L.route({ ...GIFT, id: key }, { overrides: { [key]: 'C' }, logHitRates: false });
  ok('C5 人工覆盖生效且可追溯', rOv.level === 'C' && rOv.overridden === true && rOv.basis.includes('人工覆盖'));
  const sen = L.sensitivity([GIFT, LPR, { title: '某公司公告回购股份', source: '上交所' },
    { title: '某公司宣布上调产品价格', source: '媒体' }]);
  ok('C6 敏感性表 5 行且标注未校准', sen.rows.length === 5 && sen.calibrated === false);
  ok('C7 敏感性不污染生产命中率日志', (() => {
    const before = L.status().hitRates.samples;
    L.sensitivity([GIFT, LPR]);
    return L.status().hitRates.samples === before;
  })());
  const dump = L.dumpHitLog();
  ok('C8 dumpHitLog 返回结构并清零', typeof dump.samples === 'number' && L.status().hitRates.samples === 0);
}

/* ------------------------------------------------------------------ */
group('D. 门禁 3 · 六透镜前提校验 / 否决层');
{
  const a = L.analyze(GIFT, { logHitRates: false });
  const by = Object.fromEntries(a.lenses.map(x => [x.id, x.status]));
  ok('D1 有文件 + 结构维度 → 公司金融 enabled', by['corporate-finance'] === 'enabled', JSON.stringify(by));
  ok('D2 有成本行动 → 信号理论 enabled', by.signaling === 'enabled');
  ok('D3 无可识别对手 → 博弈论 disabled', by['game-theory'] === 'disabled');
  ok('D4 每条透镜声明 nonStandard', a.lenses.every(x => x.nonStandard === true));
  ok('D5 台账返回非标准分类声明', a.standardNote.includes('非完备'));
  const noFile = { title: '某公司宣布发行 B 类股保留超级投票权并稀释原有股东', desc: '股权结构调整', source: '媒体' };
  const b = L.analyze(noFile, { logHitRates: false });
  const cf = b.lenses.find(x => x.id === 'corporate-finance');
  ok('D6 无文件锚点 → 公司金融 restricted（只准条件式）', cf && cf.status === 'restricted', cf && cf.reason);
  const noAdv = { title: '某公司公告发行新股用于补充流动资金', source: '交易所' };
  ok('D7 无对手 → 博弈论禁用', L.analyze(noAdv, { logHitRates: false }).lenses.find(x => x.id === 'game-theory').status === 'disabled');
  const withAdv = { title: '某公司发行新股以应对监管调查与反垄断审查', desc: '涉及监管调查与竞争对手投诉', source: '媒体' };
  ok('D8 有对手 → 博弈论启用', L.analyze(withAdv, { logHitRates: false }).lenses.find(x => x.id === 'game-theory').status === 'enabled');
  const pure = { title: '某公司 CEO 表示长期看好公司价值', source: '媒体' };
  const pc = L.analyze(pure, { logHitRates: false });
  ok('D9 纯表态 → 信号理论硬禁用', pc.lenses.find(x => x.id === 'signaling').status === 'disabled');
  ok('D10 C 级一票否决：线索层所有透镜 disabled', pc.lenses.every(x => x.status === 'disabled'));
  const foreign = { title: '美国 SEC 批准某公司发行新股并在纳斯达克挂牌', source: '外媒' };
  const fa = L.analyze(foreign, { logHitRates: false });
  ok('D11 跨境命中 → 反归因否决层打开', fa.veto.crossBorderOnlyTheme === true && fa.veto.rule.includes('A 股'));
  ok('D12 lensBlock 含非标准分类与禁用约束', a.lensBlock.includes('非标准') && a.lensBlock.includes('disabled'));
}

/* ------------------------------------------------------------------ */
group('E. 生成后出处校验（output rail / 修正 3）');
{
  const p1 = L.verifyProvenance('该结构保留 85.1% 投票权，涉及 600519 与 000001。',
    { blocks: ['B 类股每股 10 票保留 85.1% 投票权，招股书已披露'], allowedCodes: [] });
  ok('E1 编造 6 位代码被抓出', p1.pass === false && p1.unverified.includes('600519') && p1.extraCodes.includes('000001'));
  ok('E2 证据块里有的百分比通过', !p1.unverified.includes('85.1%'));
  const p2 = L.verifyProvenance('B 类股每股 10 票保留 85.1% 投票权，2026-12-01 生效。',
    { blocks: ['B 类股每股 10 票保留 85.1% 投票权', '时点：2026-12-01 09:00'], allowedCodes: [] });
  ok('E3 全部可逐字追溯 → pass', p2.pass === true && p2.checked >= 2);
  ok('E4 编造百分比 / 日期被抓', L.verifyProvenance('预计上涨 99.9%，2025-01-01 生效', { blocks: ['公司公告'], allowedCodes: [] }).pass === false);
  const p5 = L.verifyProvenance('', { blocks: [], allowedCodes: [] });
  ok('E5 空正文不误报', p5.pass === true && p5.checked === 0);
  ok('E6 返回口径声明（不等于事实为真）', p1.note.includes('不等于事实为真'));
  const ex = L.extractClaims('涉及 600519 与 600519，上涨 12.5%');
  ok('E7 extractClaims 去重', ex.filter(x => x.token === '600519').length === 1);
  ok('E8 代码类标为 stock-code', ex.some(x => x.kind === 'stock-code' && x.token === '600519'));
}

/* ------------------------------------------------------------------ */
group('F. C′ 汇总分簇 / 禁统一透镜');
{
  const items = [GIFT, LPR, { title: '贵州茅台公告回购股份并注销', source: '上交所' },
    { title: '马斯克在社交平台发帖表示看好 AI', source: '媒体' }].map(x => ({ ...x, publishedText: TODAY + ' 09:00' }));
  const c = L.cluster(items, { logHitRates: false });
  ok('F1 异质清单被识别', c.heterogeneous === true && c.clusterCount >= 3, JSON.stringify({ n: c.clusterCount, share: c.topShare }));
  ok('F2 S 级单独提出', c.sSingles.length === 1);
  ok('F3 advice 含禁止统一透镜', c.advice.includes('禁止') && c.advice.includes('S 级'));
  ok('F4 summaryBlock 含硬约束', L.summaryBlock(c).includes('不得把不同簇'));
  ok('F5 clusterKey 确定性', L.clusterKey(items[0]) === L.clusterKey(items[0]));
  const homo = Array.from({ length: 6 }, () => ({ title: '央行公布 LPR 报价维持不变', source: '人民银行' }));
  ok('F6 同质清单不标异质', L.cluster(homo, { logHitRates: false }).heterogeneous === false);
  ok('F7 分簇不污染命中率日志', (() => {
    const before = L.status().hitRates.samples;
    L.cluster(items, { logHitRates: false });
    return L.status().hitRates.samples === before;
  })());
}

/* ------------------------------------------------------------------ */
group('G. 集成：news-flash build / interpretOne / interpretDaily');
{
  const items = [GIFT, LPR, { title: '贵州茅台公告回购股份并注销', source: '上交所' },
    { title: '特朗普在 Truth Social 发文宣布关税', source: 'CNBC',
      founder: { isFounder: true, socialEcho: true, verified: false, narrative: true } }]
    .map(x => ({ ...x, publishedText: TODAY + ' 09:00' }));
  const buildCtx = { news: { items }, pulse: {}, futureReport: {}, realBoards: [],
    lensOpts: cfgMod.DEFAULT_CONFIG.eventLenses };
  const flash = nf.build(buildCtx);
  ok('G1 build 返回 lensesMeta', !!(flash.lensesMeta && flash.lensesMeta.enabled));
  ok('G2 分级分布 S1 / C1', flash.lensesMeta.distribution.S === 1 && flash.lensesMeta.distribution.C === 1,
    JSON.stringify(flash.lensesMeta.distribution));
  ok('G3 分簇与 S 单独条目透传', flash.lensesMeta.cluster.sSingles === 1 && typeof flash.lensesMeta.cluster.heterogeneous === 'boolean');
  ok('G4 三条口径 + 阈值未校准声明', flash.lensesMeta.caveats.length === 3 && flash.lensesMeta.status.calibration.calibrated === false);
  ok('G5 默认 B′ 关闭 + disclaimer 说破阈值', flash.lensesMeta.multiLensPrompt === false && flash.disclaimer.includes('阈值未经校准'));
  ok('G6 feed 每条带 level', flash.feed.every(n => n.lenses && /^[SABC]$/.test(n.lenses.level)));
  const off = nf.build({ ...buildCtx, lensOpts: { enabled: false } });
  ok('G7 enabled=false 时 lensesMeta.disabled 且不下发级别', off.lensesMeta.enabled === false && off.feed.every(n => n.lenses.disabled === true));
  ok('G8 HARD_RULES 含 #14 / #15', nf.HARD_RULES.includes('14.') && nf.HARD_RULES.includes('15.'));
  ok('G9 S_MULTILENS_OUTLINE 覆盖第 10 条收敛要求', nf.S_MULTILENS_OUTLINE.includes('第 10 条') && nf.S_MULTILENS_OUTLINE.includes('不强制收敛'));

  (async () => {
    let captured = '';
    // hermes.ask(cfg, channel, prompt, opts)：prompt 是第 3 个参数
    const stub = { ask: async (_c, _kind, q) => { captured = String(q); return { ok: true, backend: 'stub',
      text: '该结构保留 85.1% 投票权，涉及 600519，于 ' + TODAY + ' 生效。' }; } };
    const one = { ...GIFT, time: TODAY + ' 09:00' };
    const out = await nf.interpretOne(cfgMod.DEFAULT_CONFIG, stub, one, null, flash);
    ok('G10 interpretOne 返回 eventLevel=S', out.eventLevel === 'S');
    ok('G11 默认不注入多透镜模板', out.eventLenses.multiLensApplied === false && !captured.includes('【本条为 S 级结构复杂事件'));
    ok('G12 生成后出处校验抓出编造代码', out.provenance && out.provenance.unverified.includes('600519'));
    ok('G13 事件分级元数据声明未校准 / 非标准', out.eventLenses.calibrated === false && out.eventLenses.standardNote.includes('非完备'));
    const cfg2 = JSON.parse(JSON.stringify(cfgMod.DEFAULT_CONFIG));
    cfg2.eventLenses.enableMultiLensPrompt = true;
    const out2 = await nf.interpretOne(cfg2, stub, one, null, flash);
    ok('G14 B′ 开关打开后 S 级注入多透镜骨架', out2.eventLenses.multiLensApplied === true && captured.includes('【本条为 S 级结构复杂事件'));
    ok('G15 B′ 注入含透镜台账与第 10 条覆盖', captured.includes('透镜台账') && captured.includes('第 10 条'));
    const daily = await nf.interpretDaily(cfgMod.DEFAULT_CONFIG, stub, flash, null);
    ok('G16 interpretDaily 返回分簇', !!(daily.cluster && daily.cluster.count === flash.feed.length));
    ok('G17 C′ 分簇块注入今日解读', captured.includes('【今日事件分簇') && captured.includes('禁止'));
    finish();
  })().catch(e => { console.error('G 段异常', e); FAIL++; finish(); });
}

/* ------------------------------------------------------------------ */
let finished = false;
function finish() {
  if (finished) return; finished = true;
  group('H. 金标准回归集（人工设定期望，冻结正确行为）');
  try {
    const lines = fs.readFileSync(GOLDEN, 'utf8').trim().split('\n').filter(Boolean);
    const rows = lines.map(l => JSON.parse(l));
    ok('H0 金标准集可解析且条数 ≥ 24', rows.length >= 24, 'rows=' + rows.length);
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    let bad = 0;
    for (const r of rows) {
      const e = r.expect || {};
      if (r.kind === 'news') {
        const a = L.analyze(r.item, { logHitRates: false });
        const lensById = Object.fromEntries(a.lenses.map(x => [x.id, x.status]));
        let good = true;
        if (e.level && a.level !== e.level) good = false;
        if (e.qualify != null && a.qualify.admitted !== e.qualify) good = false;
        if (e.dims != null && a.score !== e.dims) good = false;
        if (e.dimsMin != null && a.score < e.dimsMin) good = false;
        if (e.anchorWeak != null && a.qualify.anchorWeak !== e.anchorWeak) good = false;
        if (e.dimHit) for (const k of e.dimHit) if (!a.dims[k] || !a.dims[k].hit) good = false;
        if (e.mustEnabled) for (const k of e.mustEnabled) if (lensById[k] !== 'enabled') good = false;
        if (e.mustDisabled) for (const k of e.mustDisabled) if (lensById[k] !== 'disabled') good = false;
        if (e.lensStatus) for (const [k, v] of Object.entries(e.lensStatus)) if (lensById[k] !== v) good = false;
        if (e.allLensDisabled && !a.lenses.every(x => x.status === 'disabled')) good = false;
        if (e.vetoCrossBorder && a.veto.crossBorderOnlyTheme !== true) good = false;
        ok('H-' + r.id + ' ' + r.tag, good, JSON.stringify({ level: a.level, score: a.score, qual: a.qualify.admitted, lens: lensById }));
        if (!good) bad++;
      } else if (r.kind === 'provenance') {
        const p = L.verifyProvenance(r.text, r.evidence);
        let good = true;
        if (e.pass != null && p.pass !== e.pass) good = false;
        if (e.checked != null && p.checked !== e.checked) good = false;
        if (e.unverified) for (const t of e.unverified) if (!p.unverified.includes(t)) good = false;
        if (e.noteHas && !p.note.includes(e.noteHas)) good = false;
        ok('H-' + r.id + ' ' + r.tag, good, JSON.stringify(p.unverified));
        if (!good) bad++;
      } else if (r.kind === 'threshold' || r.kind === 'override') {
        const src = byId[r.itemRef];
        const item = { ...src.item, id: src.item.title };
        const rr = L.route(item, { ...L.DEFAULTS, ...(r.opts || {}), logHitRates: false });
        let good = true;
        if (e.level && rr.level !== e.level) good = false;
        if (e.levelNot && rr.level === e.levelNot) good = false;
        if (e.overridden != null && rr.overridden !== e.overridden) good = false;
        ok('H-' + r.id + ' ' + r.tag, good, JSON.stringify({ level: rr.level, overridden: rr.overridden }));
        if (!good) bad++;
      }
    }
    ok('H-END 金标准全部通过', bad === 0, 'bad=' + bad);
  } catch (e) {
    ok('H0 金标准集读取', false, e.message);
  }
  console.log('\n' + '='.repeat(52));
  console.log('PASS ' + PASS + ' / FAIL ' + FAIL);
  console.log('='.repeat(52));
  if (FAIL) process.exitCode = 1;
}

// G 段为异步；若同步段已跑完但 G 未启动（不应发生），兜底收尾
setTimeout(() => { if (!finished) { console.error('G 段超时未完成'); FAIL++; finish(); } }, 20000).unref();

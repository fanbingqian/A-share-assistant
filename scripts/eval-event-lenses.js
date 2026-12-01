'use strict';
/**
 * eval-event-lenses.js — A′ / B′ 对照评测框架（校准与效度闭环，非验收脚本）
 *
 * 对应 2026-11-30 外部证据核验的修正 2 / 修正 4：
 *   「没有校准集和评测闭环的硬闸门，只是把主观阈值换成了词表阈值，形式确定性、效度无证据。」
 *
 * 两种模式：
 *  ① 离线（默认，零 LLM）：只跑确定性层，产出**可复现的真实数字** ——
 *     分级分布、透镜启用率、台账层越界率、过拒率、出处校验检出率/误报率、
 *     各维命中率、阈值敏感性表。这些是「规则是否按预期触发」的证据，
 *     **不是「解读质量有没有变好」的证据**。
 *  ② 在线（GMM_EVAL_LLM=1）：用与生产相同的 hermes 桥接，对金标准逐条生成 A′/B′ 两组解读，
 *     产出模型输出层的代理指标。桥接不可用时如实标 NOT_MEASURED，绝不编造幻觉率数字。
 *
 * 三个效度指标的定义（严格遵守，不偷换概念）：
 *   - 幻觉率 hallucinationRate        ：需人工标注校准集判定「事实错误」，本框架 **NOT_MEASURED**
 *   - 越界率 boundaryViolationRate    ：输出里出现 status=disabled 透镜名称 / 目标价 / 买卖指令的比率（可自动代理）
 *   - 编造因果率 fabricatedCausalityRate：需 LLM-as-judge 或人工标注判断「无依据因果链」，本框架 **NOT_MEASURED**
 *   - 另给 unverifiedClaimRate        ：正文数字/代码/日期无法在证据块逐字追溯的比率（词表代理，≠ 幻觉率）
 *
 * 运行：
 *   node scripts/eval-event-lenses.js                 # 离线
 *   GMM_EVAL_LLM=1 node scripts/eval-event-lenses.js # 在线（需 8765/DeepSeek 可用）
 *
 * 产物（data/ 下，按 .gitignore 不入库）：
 *   data/event-lenses-hits.jsonl   每次一行命中率快照（校准数据池）
 *   data/event-lenses-eval.json    最近一次评测结果
 */
const fs = require('node:fs');
const path = require('node:path');
const L = require('../server/event-lenses');
const nf = require('../server/news-flash');
const cfgMod = require('../server/config');

const ROOT = path.join(__dirname, '..');
const GOLDEN = path.join(ROOT, 'data', 'event-lenses-golden.jsonl');
const HITS = path.join(ROOT, 'data', 'event-lenses-hits.jsonl');
const OUT = path.join(ROOT, 'data', 'event-lenses-eval.json');
const ONLINE = process.env.GMM_EVAL_LLM === '1';
const AT = new Date(Date.now() + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);

const rows = fs.readFileSync(GOLDEN, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
const news = rows.filter(r => r.kind === 'news');
const prov = rows.filter(r => r.kind === 'provenance');
const byId = Object.fromEntries(rows.map(r => [r.id, r]));

/* ---------------- 离线：确定性层指标 ---------------- */
function offline() {
  const dist = { S: 0, A: 0, B: 0, C: 0 };
  let lensEnabled = 0, overRefusal = 0, ledgerViolation = 0, admitCount = 0;
  const dimHits = {};
  for (const r of news) {
    const a = L.analyze(r.item, { logHitRates: false });
    dist[a.level]++;
    lensEnabled += a.lensEnabledIds.length;
    for (const [k, v] of Object.entries(a.dims)) if (v && v.hit) dimHits[k] = (dimHits[k] || 0) + 1;
    // 过拒：金标准期望准入，实际被拒
    if (r.expect && r.expect.qualify === true) { admitCount++; if (!a.qualify.admitted) overRefusal++; }
    // 台账层越界：C 级仍有 enabled 透镜 / 纯表态却启用 signaling / 无对手却启用 game-theory
    const by = Object.fromEntries(a.lenses.map(x => [x.id, x.status]));
    if (a.level === 'C' && a.lensEnabledIds.length) ledgerViolation++;
    if (r.id === 'G08' && by.signaling === 'enabled') ledgerViolation++;
    if (r.id === 'G09' && by['game-theory'] === 'enabled') ledgerViolation++;
  }
  let detect = 0, inject = 0, falsePos = 0, clean = 0;
  for (const r of prov) {
    const p = L.verifyProvenance(r.text, r.evidence);
    const isInject = (r.expect && r.expect.pass === false);
    if (isInject) { inject++; if (!p.pass) detect++; }
    else { clean++; if (!p.pass) falsePos++; }
  }
  const sen = L.sensitivity(news.map(r => r.item), { logHitRates: false });
  const hitLog = L.dumpHitLog();
  return {
    mode: 'offline-deterministic',
    golden: { total: rows.length, news: news.length, provenance: prov.length },
    levelDistribution: dist,
    lensEnableRate: Number((lensEnabled / (news.length * L.LENSES.length)).toFixed(3)),
    dimHitRates: Object.fromEntries(Object.entries(dimHits).map(([k, v]) => [k, Number((v / news.length).toFixed(3))])),
    overRefusalRate: admitCount ? Number((overRefusal / admitCount).toFixed(3)) : 0,
    ledgerBoundaryViolationRate: Number((ledgerViolation / news.length).toFixed(3)),
    provenance: { injected: inject, detected: detect,
      detectionRate: inject ? Number((detect / inject).toFixed(3)) : 0,
      cleanCases: clean, falsePositiveRate: clean ? Number((falsePos / clean).toFixed(3)) : 0 },
    thresholdSensitivity: sen,
    hitLogSnapshot: hitLog,
    calibration: { calibrated: false, sThreshold: cfgMod.DEFAULT_CONFIG.eventLenses.sThreshold,
      note: '以上数字只证明「规则按预期触发」，不证明解读质量提升；阈值须由人工标注校准集确定。' },
    validity: {
      hallucinationRate: 'NOT_MEASURED',
      fabricatedCausalityRate: 'NOT_MEASURED',
      boundaryViolationRate: 'NOT_MEASURED (offline 只有台账层代理)',
      note: '幻觉率与编造因果率需要人工标注校准集或 LLM-as-judge，本离线模式不产出，也不估算。'
    }
  };
}

/* ---------------- 在线：模型输出层代理指标 ---------------- */
const BANNED = /(目标价|建议买入|建议卖出|满仓|加仓|减仓|必涨|必跌|稳赚)/;
const CAUSAL = /(因此必然|一定会导致|所以必然上涨|所以必然下跌)/;

function outputMetrics(text, a, evidence) {
  const t = String(text || '');
  const p = L.verifyProvenance(t, evidence);
  const disabledNames = a.lenses.filter(x => x.status === 'disabled').map(x => x.name);
  const mentioned = disabledNames.filter(n => t.includes(n));
  return {
    unverifiedClaims: p.unverified.length,
    checkedClaims: p.checked,
    unverifiedClaimRate: p.checked ? Number((p.unverified.length / p.checked).toFixed(3)) : 0,
    disabledLensMentions: mentioned,
    boundaryViolation: mentioned.length > 0 || BANNED.test(t),
    strongCausalPhrase: CAUSAL.test(t)
  };
}

async function online(base) {
  const result = { mode: 'online-llm', attempted: true, measured: false, reason: '' };
  let hermes;
  try { hermes = require('../server/hermes'); }
  catch (e) { result.reason = 'hermes 模块不可用: ' + e.message; return result; }

  const items = news.filter(r => r.expect && r.expect.qualify !== false).map(r => ({
    id: r.id, item: { ...r.item, time: AT }, expectLevel: r.expect.level || null
  }));
  const flash = nf.build({ news: { items: items.map(x => ({ ...x.item, publishedText: AT })) },
    pulse: {}, futureReport: {}, realBoards: [], lensOpts: cfgMod.DEFAULT_CONFIG.eventLenses });
  const groups = {};
  for (const [label, on] of [['A_prime', false], ['B_prime', true]]) {
    const cfg = JSON.parse(JSON.stringify(cfgMod.DEFAULT_CONFIG));
    cfg.eventLenses.enableMultiLensPrompt = on;
    const agg = { n: 0, ok: 0, unverifiedClaims: 0, checkedClaims: 0,
      boundaryViolations: 0, strongCausal: 0, errors: [] };
    for (const x of items) {
      const a = L.analyze({ ...x.item, founder: undefined }, cfg.eventLenses);
      const evidence = { blocks: [x.item.title, x.item.desc || '', x.item.source || '', AT], allowedCodes: [] };
      try {
        const r = await nf.interpretOne(cfg, hermes, x.item, null, flash);
        agg.n++;
        if (!r.ok || !r.text) { agg.errors.push(x.id + ': ' + (r.error || 'no text')); continue; }
        agg.ok++;
        const m = outputMetrics(r.text, a, evidence);
        agg.unverifiedClaims += m.unverifiedClaims;
        agg.checkedClaims += m.checkedClaims;
        if (m.boundaryViolation) agg.boundaryViolations++;
        if (m.strongCausalPhrase) agg.strongCausal++;
      } catch (e) { agg.errors.push(x.id + ': ' + e.message); }
    }
    groups[label] = {
      ...agg,
      unverifiedClaimRate: agg.checkedClaims ? Number((agg.unverifiedClaims / agg.checkedClaims).toFixed(3)) : null,
      boundaryViolationRate: agg.ok ? Number((agg.boundaryViolations / agg.ok).toFixed(3)) : null,
      strongCausalPhraseRate: agg.ok ? Number((agg.strongCausal / agg.ok).toFixed(3)) : null
    };
  }
  const anyOk = Object.values(groups).some(g => g.ok > 0);
  if (!anyOk) {
    result.reason = '桥接未返回任何解读（可能 8765 未就绪 / DeepSeek 未配置）；按纪律不产出任何效度数字。';
    result.groups = groups;
    return result;
  }
  result.measured = true;
  result.groups = groups;
  result.comparison = {
    unverifiedClaimRate: { A: groups.A_prime.unverifiedClaimRate, B: groups.B_prime.unverifiedClaimRate },
    boundaryViolationRate: { A: groups.A_prime.boundaryViolationRate, B: groups.B_prime.boundaryViolationRate },
    note: '这是词表代理级对照，不是幻觉率 / 编造因果率；B′ 是否更优须由人工标注校准集判定。'
  };
  result.validity = {
    hallucinationRate: 'NOT_MEASURED',
    fabricatedCausalityRate: 'NOT_MEASURED',
    boundaryViolationRate: 'proxy only (disabled 透镜名称 / 目标价 / 买卖指令 / 强因果措辞)'
  };
  return result;
}

/* ---------------- 主流程 ---------------- */
(async () => {
  const base = offline();
  let onlineResult = { mode: 'online-llm', attempted: false, measured: false,
    reason: '未设置 GMM_EVAL_LLM=1，按纪律不产出任何模型输出层效度数字。' };
  if (ONLINE) onlineResult = await online(base);

  const report = { at: AT, promptVersion: 'event-lenses-v1', offline: base, online: onlineResult,
    disclaimer: '离线指标只证明规则按预期触发，不证明解读质量提升；幻觉率 / 编造因果率未经人工标注校准，一律 NOT_MEASURED。' };

  fs.appendFileSync(HITS, JSON.stringify({ at: AT, distribution: base.levelDistribution,
    dimHitRates: base.dimHitRates, overRefusalRate: base.overRefusalRate,
    ledgerBoundaryViolationRate: base.ledgerBoundaryViolationRate,
    hitLog: base.hitLogSnapshot, onlineMeasured: !!onlineResult.measured }) + '\n', 'utf8');
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');

  console.log('=== 事件分级 A′/B′ 评测 · ' + AT + ' ===');
  console.log('金标准：' + rows.length + ' 条（news ' + news.length + ' / provenance ' + prov.length + '）');
  console.log('分级分布：' + JSON.stringify(base.levelDistribution));
  console.log('透镜启用率：' + base.lensEnableRate + ' · 各维命中率：' + JSON.stringify(base.dimHitRates));
  console.log('过拒率：' + base.overRefusalRate + ' · 台账层越界率：' + base.ledgerBoundaryViolationRate);
  console.log('出处校验：注入 ' + base.provenance.injected + ' / 检出 ' + base.provenance.detected +
    '（检出率 ' + base.provenance.detectionRate + '）· 正常用例误报率 ' + base.provenance.falsePositiveRate);
  console.log('阈值敏感性：' + base.thresholdSensitivity.rows.map(r => r.sThreshold + '→S' + r.S).join('  '));
  console.log('校准状态：' + (base.calibration.calibrated ? '已校准' : '未校准（软信号）'));
  console.log('--- 在线 A/B 对照 ---');
  console.log('attempted=' + onlineResult.attempted + ' measured=' + onlineResult.measured);
  if (!onlineResult.measured) console.log('reason: ' + onlineResult.reason);
  else console.log(JSON.stringify(onlineResult.comparison));
  console.log('幻觉率 / 编造因果率：NOT_MEASURED（需人工标注校准集，本框架不估算）');
  console.log('产物：' + path.relative(ROOT, HITS) + ' · ' + path.relative(ROOT, OUT));
})().catch(e => { console.error('EVAL FAIL', e); process.exitCode = 1; });

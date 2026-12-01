'use strict';

/**
 * verify-founder-news.js — 「巨头创始人 + 特朗普」社交 / 相关新闻监控验收
 *
 * 只读 + 内存构造，不联网、不写盘、不启动服务。覆盖：
 *   人物词典 / 歧义防误命中 / 逐对象公司判断 / 非上市主体 / 信源分级 / 证伪联动 /
 *   独立配额 / 开关回归 / 归一化透传 / 解读 prompt 注入 / 前端与配置静态检查。
 *
 * 运行：node scripts/verify-founder-news.js
 */

const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const fr = require('../server/founder-relevance');
const sources = require('../server/sources');
const nf = require('../server/news-flash');

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('PASS  ' + name); }
  else { FAIL++; console.log('FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
function read(p) { return fs.readFileSync(path.join(root, p), 'utf8'); }
let seq = 0;
/* 相对「北京时间今天/昨天」动态生成用例日期。
   news-flash.js 的 dayOf() 取 publishedText 前 10 位与 bjDayOf(Date.now()) 比较，
   若硬编码日期，跨天后 todayList 判定会整体失效（2026-11-30 曾导致 F8/F11 假 FAIL）。 */
function bjDay(offsetDays = 0) {
  return new Date(Date.now() + 8 * 3600e3 + offsetDays * 86400e3).toISOString().slice(0, 10);
}
const TODAY = bjDay(0), YESTERDAY = bjDay(-1);
function mk(title, desc, o = {}) {
  return {
    id: 't' + (++seq), title, desc: desc || '', source: o.source || '测试源', feed: o.feed || ('feed-' + (seq % 7)),
    publishedAt: o.publishedAt == null ? 1700000000000 + seq : o.publishedAt,
    publishedText: o.publishedText || (TODAY + ' 10:00'), lang: o.lang || 'zh', link: 'https://example.com/' + seq,
    finance: o.finance || { isFinance: false, tags: [], hits: [] }
  };
}

console.log('=== A. 配置表与数据源台账 ===');
ok('A1 ENTITIES 数量 >= 10', fr.ENTITIES.length >= 10, 'got ' + fr.ENTITIES.length);
ok('A2 每个实体都有 id/name/role/status/aliases', fr.ENTITIES.every(e =>
  e.id && e.name && e.role && ['confirmed', 'candidate'].includes(e.status) && e.aliases &&
  Array.isArray(e.aliases.zh) && Array.isArray(e.aliases.en)));
ok('A3 每个公司 listing 合法', fr.ENTITIES.every(e => (e.companies || []).every(c =>
  ['US', 'HK', 'CN', 'PRIVATE'].includes(c.listing))));
ok('A4 清单内 A 股主体唯一（比亚迪）', (() => {
  const a = []; for (const e of fr.ENTITIES) for (const c of (e.companies || [])) if (c.aShare) a.push(e.id + '/' + c.ticker);
  return a.length === 1 && a[0].includes('002594');
})());
ok('A5 status=candidate 的非创始人不少于 2', fr.ENTITIES.filter(e => e.status === 'candidate' && !e.isFounder).length >= 2);
ok('A6 FEEDS 为 4 个且 URL 合法', fr.FEEDS.length === 4 && fr.FEEDS.every(f =>
  /^https:\/\/news\.google\.com\/rss\/search\?q=/.test(f.url) && f.lang && f.group === 'founder'));
ok('A7 FEEDS 全部为媒体转述查询（非直连社交端点）', fr.FEEDS.every(f => !/truthsocial\.com|x\.com/.test(f.url)));
ok('A8 ACCOUNTS 记录 403 / 陈旧归档 / 不冒充直连', (() => {
  const t = JSON.stringify(fr.ACCOUNTS);
  return t.includes('403') && t.includes('2026-05-02') && t.includes('付费');
})());
ok('A9 status() 含 limitations 且明确「不直连」', (() => {
  const st = fr.status();
  return st.entityCount === fr.ENTITIES.length && st.feedCount === 4 &&
    st.limitations.some(x => x.includes('不直连')) && st.primaryChannel.includes('媒体转述');
})());
ok('A10 DISCLAIMER 明确非投资建议', fr.DISCLAIMER.includes('不构成') && fr.DISCLAIMER.includes('媒体转述'));

console.log('\n=== B. 人物命中 / 歧义防误命中 ===');
const cTrump = fr.classify('Trump wrote on Truth Social about new tariffs', 'A post on his social account', { source: 'Reuters' });
ok('B1 特朗普 + Truth Social 命中', cTrump.isFounder && cTrump.personNames.includes('唐纳德·特朗普'));
ok('B2 社交发言转述被识别', cTrump.socialEcho && cTrump.via.includes('媒体转述'));
ok('B3 verified=false / narrative=true 恒定', cTrump.verified === false && cTrump.narrative === true);
const cMusk = fr.classify('Elon Musk tweeted about Tesla deliveries', 'Musk posted on X', { source: 'CNBC' });
ok('B4 马斯克 + X 发帖命中', cMusk.isFounder && cMusk.personNames.includes('埃隆·马斯克') && cMusk.socialEcho);
const cZh = fr.classify('黄仁勋表示英伟达将扩大产能', '在采访中回应', { source: '新浪财经' });
ok('B5 中文人物命中且强度 strong', cZh.isFounder && cZh.personNames.includes('黄仁勋') && cZh.strength === 'strong');
const cNone = fr.classify('央行公布最新贷款市场报价利率', 'LPR 保持不变', {});
ok('B6 无人物不误命中', !cNone.isFounder && cNone.personNames.length === 0);
ok('B7 「奥特曼」单独（特摄语义）不命中', !fr.classify('奥特曼新剧场版上映', '特摄电影消息', {}).isFounder);
ok('B8 「奥特曼」+ OpenAI 共现才命中', fr.classify('奥特曼谈 OpenAI 大模型', 'Sam Altman 表态', {}).personNames.includes('山姆·奥特曼'));
ok('B9 「库克」单独不命中', !fr.classify('库克群岛旅游攻略', '南太平洋岛屿', {}).isFounder);
ok('B10 「库克」+ 苹果共现才命中', fr.classify('蒂姆·库克谈苹果 iPhone', 'Apple CEO 表示', {}).personNames.includes('蒂姆·库克'));
ok('B11 英文裸词 cook / huang 不作人物别名', (() => {
  const all = fr.ENTITIES.flatMap(e => e.aliases.en || []);
  return !all.includes('cook') && !all.includes('huang') && !all.includes('tim');
})());
ok('B12 仅提及人名 → weak / 不作为强相关', (() => {
  const r = fr.classify('一张包含马斯克名字的名单', '名单', {});
  return r.isFounder && r.strength === 'weak' && r.via.includes('仅提及人名');
})());

console.log('\n=== C. 逐对象公司判断 / 非上市 / 不映射个股 ===');
const cOnly = fr.classify('Elon Musk said Tesla deliveries rose', 'Tesla quarterly numbers', {});
ok('C1 只列原文共现的公司（Tesla）', (() => {
  const names = cOnly.companies.map(c => c.name);
  return names.includes('Tesla') && !names.includes('SpaceX') && !names.includes('xAI') && !names.includes('Neuralink');
})(), JSON.stringify(cOnly.companies.map(c => c.name)));
const cPrivate = fr.classify('Elon Musk said SpaceX will launch Starship', 'SpaceX 与 xAI 消息', {});
ok('C2 非上市主体进 unlisted，不进 companies', (() => {
  return cPrivate.unlisted.length > 0 && !cPrivate.companies.some(c => c.listing === 'PRIVATE');
})(), JSON.stringify({ u: cPrivate.unlisted, c: cPrivate.companies }));
ok('C3 美股主体标 listing=US 且 aShare=false', cOnly.companies.every(c => c.listing === 'US' && c.aShare === false));
const cByd = fr.classify('王传福谈比亚迪销量', 'BYD 业绩', {});
ok('C4 A 股主体标 aShare=true 且 note 明确不进关联标的清单', (() => {
  const e = fr.ENTITIES.find(x => x.id === 'wang');
  return cByd.companies.some(c => c.aShare === true) && /不进入关联标的清单/.test(e.note || '');
})());
ok('C5 非上市公司配置带「禁止映射个股代码」说明', ['altman', 'ren'].every(id =>
  /禁止映射/.test((fr.ENTITIES.find(e => e.id === id) || {}).note || '')));
ok('C6 classify 不产生任何 6 位 A 股代码字符串', !JSON.stringify(cOnly).match(/\b\d{6}\.(SZ|SH)\b/) ||
  cOnly.companies.some(c => c.aShare));

console.log('\n=== D. 证伪联动（复用 calendar-gate 分类器） ===');
const cRumor = fr.classify('报道：英伟达在黄仁勋一事上立场反转，决策未征询公司高管',
  '据知情人士透露，来源为匿名信源', { source: '华尔街见闻' });
ok('D1 历史事故用例命中黄仁勋', cRumor.personNames.includes('黄仁勋'));
ok('D2 claims 含立场/表态叙事', cRumor.claims.some(c => c.type === 'opinion-or-personnel'));
ok('D3 匿名措辞压过来源名 → sourceTier=anonymous', cRumor.sourceTier === 'anonymous', cRumor.sourceTier);
ok('D4 仍标 verified=false / narrative=true（不作公司事件、不入历）',
  cRumor.verified === false && cRumor.narrative === true && cRumor.note.includes('不作公司事件'));
const cOfficial = fr.classify('白宫发布声明：特朗普签署行政令', '官方公告原文', { source: 'whitehouse.gov' });
ok('D5 一手来源措辞可分级为 official', ['official', 'authoritative'].includes(cOfficial.sourceTier), cOfficial.sourceTier);

console.log('\n=== E. 独立配额 / 开关回归 ===');
{
  const base = 1700000000000;
  const all = [];
  for (let i = 0; i < 200; i++) {
    const n = mk('央行与资金面快讯 ' + i, '资金面', { feed: 'fin-' + (i % 5), publishedAt: base + i });
    n.finance = { isFinance: true, tags: ['宏观与货币政策'], hits: ['央行'] };
    all.push(n);
  }
  for (let i = 0; i < 60; i++) {
    all.push(mk('社会与体育杂讯 ' + i, '综合', { feed: 'noise-' + (i % 2), publishedAt: base + 500 + i }));
  }
  for (let i = 0; i < 10; i++) {
    const n = mk('特朗普在 Truth Social 发文 ' + i, '媒体转述', { feed: 'founder-feed', publishedAt: base - 1000 + i });
    n.founder = fr.classify(n.title, n.desc, { source: n.source });
    all.push(n);
  }
  for (const n of all) if (!n.founder) n.founder = fr.classify(n.title, n.desc, { source: n.source });

  const on = sources.prioritizeNews(all, { founderEnabled: true, founderQuota: 24 });
  const founderIds = new Set(all.filter(n => n.founder.isFounder).map(n => n.id));
  ok('E1 开启时 10 条人物新闻全部保留（不被 160 金融按时间挤掉）',
    founderIds.size === 10 && on.filter(n => founderIds.has(n.id)).length === 10);
  ok('E2 总量仍 <= 200', on.length <= 200, 'got ' + on.length);
  ok('E3 金融仍保留 160 条', on.filter(n => n.finance.isFinance && !n.founder.isFounder).length === 160);
  const off = sources.prioritizeNews(all, { founderEnabled: false });
  ok('E4 关闭时 founder 组不再优先（旧逻辑退化）',
    off.filter(n => founderIds.has(n.id)).length < 10, 'kept ' + off.filter(n => founderIds.has(n.id)).length);
  ok('E5 quota=0 时人物新闻不被优先保留',
    sources.prioritizeNews(all, { founderEnabled: true, founderQuota: 0 }).filter(n => founderIds.has(n.id)).length === 0);
  ok('E6 quota 上限被 clamp 到 60', (() => {
    const r = sources.prioritizeNews(all, { founderEnabled: true, founderQuota: 999 });
    return r.filter(n => n.founder.isFounder).length <= 60;
  })());
}
ok('E7 sources 导出 FOUNDER_FEEDS / FOUNDER_QUOTA', Array.isArray(sources.FOUNDER_FEEDS) && sources.FOUNDER_QUOTA === 24);
{
  /* 实测曾出现：人物新闻 300+ 条按时间取前 24，社交发言转述 0 条被普通人物新闻挤掉。
     本用例固定该回归：社交转述时间更旧，仍须优先占满配额。 */
  const base = 1800000000000;
  const arr = [];
  for (let i = 0; i < 5; i++) {
    const n = mk('Trump wrote on Truth Social about tariffs ' + i, 'a post on his account',
      { feed: 'echo-feed', publishedAt: base - 9000 + i });
    n.founder = fr.classify(n.title, n.desc, { source: n.source });
    arr.push(n);
  }
  for (let i = 0; i < 40; i++) {
    const n = mk('Elon Musk name appears in a list ' + i, '名单',
      { feed: 'plain-' + (i % 2), publishedAt: base + i });
    n.founder = fr.classify(n.title, n.desc, { source: n.source });
    arr.push(n);
  }
  const r = sources.prioritizeNews(arr, { founderEnabled: true, founderQuota: 6 });
  ok('E8 社交发言转述优先于普通人物新闻（时间更旧也保留）',
    r.filter(n => n.founder.socialEcho).length === 5,
    'kept echo=' + r.filter(n => n.founder.socialEcho).length);
  ok('E9 配额剩余位置才给普通人物新闻', r.length === 6 && r.filter(n => !n.founder.socialEcho).length === 1);
}

console.log('\n=== F. 归一化透传 / 快照统计 ===');
{
  const items = [
    mk('特朗普在 Truth Social 发文谈关税', '媒体转述，未经证实', { source: 'Reuters', lang: 'en' }),
    mk('央行公布 LPR', '资金面', { source: '中新网' })
  ];
  for (const n of items) {
    n.finance = { isFinance: false, tags: [], hits: [] };
    n.founder = fr.classify(n.title, n.desc, { source: n.source });
  }
  const snap = nf.build({ news: { items, feedHealth: {}, fetchedAt: Date.now() }, pulse: {}, futureReport: {} });
  const f0 = snap.feed.find(x => x.title.includes('特朗普'));
  ok('F1 normNews 透传 founder', !!f0 && f0.founder && f0.founder.isFounder);
  ok('F2 透传字段含 socialEcho / via / sourceTier / verified',
    !!f0 && typeof f0.founder.socialEcho === 'boolean' && !!f0.founder.via &&
    !!f0.founder.sourceTier && f0.founder.verified === false);
  ok('F3 透传字段不含长 disclaimer（避免膨胀）', !!f0 && !('disclaimer' in f0.founder));
  ok('F4 stats.founder / founderShown / founderSocialEcho 正确',
    snap.stats.founder === 1 && snap.stats.founderShown === 1 && snap.stats.founderSocialEcho === 1,
    JSON.stringify({ f: snap.stats.founder, s: snap.stats.founderShown, e: snap.stats.founderSocialEcho }));
  ok('F5 stats.founderByPerson 含特朗普', Object.keys(snap.stats.founderByPerson || {}).some(k => k.includes('特朗普')));
  ok('F6 顶层 founderMeta 含账号台账与 limitations',
    snap.founderMeta && snap.founderMeta.accounts.length >= 3 && snap.founderMeta.limitations.length >= 3);
  ok('F7 快照 disclaimer 明确人物内容为媒体转述', snap.disclaimer.includes('媒体转述'));
}
{
  /* 实测 03:01 场景：池内 19 条社交转述，但「今日」新闻稀少 → 前端 feed 里 0 条。
     本用例让人物新闻全部落在昨天，验证 feed 的独立保底把它们捞回来。 */
  const items = [];
  for (let i = 0; i < 5; i++) {
    const n = mk('Trump wrote on Truth Social about tariffs ' + i, 'a post',
      { feed: 'echo-' + (i % 2), publishedText: YESTERDAY + ' 10:00' });
    n.founder = fr.classify(n.title, n.desc, { source: n.source });
    items.push(n);
  }
  for (let i = 0; i < 25; i++) {
    const n = mk('Elon Musk name in a list ' + i, '名单',
      { feed: 'fp-' + (i % 3), publishedText: YESTERDAY + ' 10:00' });
    n.founder = fr.classify(n.title, n.desc, { source: n.source });
    items.push(n);
  }
  for (let i = 0; i < 100; i++) {
    const n = mk('普通财经快讯 ' + i, '资金面', { feed: 'plain-' + (i % 4), publishedText: TODAY + ' 10:00' });
    n.founder = fr.classify(n.title, n.desc, { source: n.source });
    items.push(n);
  }
  const snap = nf.build({ news: { items, feedHealth: {}, fetchedAt: Date.now() }, pulse: {}, futureReport: {} });
  const found = snap.feed.filter(n => n.founder && n.founder.isFounder).length;
  const echo = snap.feed.filter(n => n.founder && n.founder.socialEcho).length;
  ok('F8 今日新闻稀少时 feed 仍保底 12 条人物新闻', found === 12, 'got ' + found);
  ok('F9 保底优先社交发言转述（5 条全在）', echo === 5, 'got ' + echo);
  ok('F10 stats.founderFeedSocialEcho 与 feed 一致', snap.stats.founderFeedSocialEcho === 5);
  ok('F11 保底不冒充今日（fallbackToLatest 按今日清单判定）', snap.fallbackToLatest === false);
  ok('F12 feed 总量仍 <= 80', snap.feed.length <= 80, 'got ' + snap.feed.length);
}

console.log('\n=== G. 解读 prompt 注入（服务端重算，不信任前端标注） ===');
(async () => {
  let captured = '';
  const hermes = { ask: async (cfg, mod, q) => { captured = q; return { ok: true, text: 'ok', backend: 'test' }; } };
  const item = {
    title: 'Elon Musk tweeted about Tesla deliveries',
    desc: 'Musk posted on X', source: 'CNBC', time: TODAY + ' 09:00', lang: 'en', isEn: true,
    /* 故意塞一个伪造的 founder 标注，验证服务端不采信 */
    founder: { isFounder: false, personNames: ['伪造人物'] }
  };
  try {
    const r = await nf.interpretOne({}, hermes, item,
      () => ({ block: '（无对应 A 股标的）', count: 0, anyMatch: false }), { feed: [] });
    ok('G1 interpretOne 正常返回', !!r && r.ok === true);
    ok('G2 人物证据链被注入 prompt', captured.includes('【人物—公司—社交发言证据链'));
    ok('G3 注入内容含真实人物（服务端重算）', captured.includes('埃隆·马斯克'));
    ok('G4 伪造的前端标注未被采信', !captured.includes('伪造人物'));
    ok('G5 注入内容含「媒体转述 / 未经证实」口径',
      captured.includes('未经证实') && captured.includes('媒体转述'));
    ok('G6 硬约束第 12/13 条存在', captured.includes('12.') && captured.includes('13.') &&
      captured.includes('叙事类线索'));
    ok('G7 【任务】行把证据链列入来源', captured.includes('【人物—公司—社交发言证据链】与') ||
      captured.includes('、【人物—公司—社交发言证据链】'));
    ok('G8 依据行追加人物证据链', captured.includes('人物证据链(生成时点)'));
  } catch (e) {
    ok('G1 interpretOne 正常返回', false, e.message);
  }

  console.log('\n=== H. 前端 / 配置 / 服务静态检查 ===');
  const html = read('web/v2/index.html');
  const js = read('web/v2/v2.js');
  const css = read('web/v2/v2.css');
  const cfg = read('server/config.js');
  const srv = read('server/server.js');
  ok('H1 筛选按钮含 data-kind="founder"', html.includes('data-kind="founder"'));
  ok('H2 index 说明标注「未经证实 / 不直连账号」', html.includes('未经证实') && html.includes('不直连账号'));
  ok('H3 v2.js 有 founder 筛选分支', js.includes("nfKind==='founder'"));
  ok('H4 v2.js 有实体 / 转述 / 未证实徽章',
    js.includes('nf-entity-chip') && js.includes('nf-echo-chip') && js.includes('nf-unver-chip'));
  ok('H5 v2.js 有媒体转述说明行', js.includes('nf-founder-note') && js.includes('媒体转述、未经证实'));
  ok('H6 v2.css 有对应样式', css.includes('.nf-entity-chip') && css.includes('.nf-founder-note'));
  ok('H7 config.js 有 founder 段（enabled + quota）', cfg.includes('founder:') && cfg.includes('quota: 24'));
  ok('H8 server.js 把 founder 配置传入采集层', srv.includes('fetchNews({ founder: config.founder })'));
  ok('H9 server.js keep 数组含 founder（轮询不丢标注）', /'finance', 'founder'/.test(srv));
  ok('H10 news-flash.js 的服务端重算注释存在',
    read('server/news-flash.js').includes('前端 POST 上来的任何标注都属不可信输入'));

  console.log('\n========================================');
  console.log('PASS ' + PASS + ' / FAIL ' + FAIL);
  console.log('========================================');
  process.exit(FAIL ? 1 : 0);
})();

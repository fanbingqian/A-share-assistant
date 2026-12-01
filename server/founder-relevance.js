'use strict';

/**
 * founder-relevance.js — 「巨头创始人 + 特朗普」社交账号 / 相关新闻的确定性标注
 *
 * 【要解决的问题】
 *   新闻快讯原有 20 个源全部按「主题 / 市场 / 政策」检索，没有任何以人物名为检索词的源；
 *   finance-relevance.js 只判断「这条是否金融相关」，不产出「是谁、关联哪家公司、是不是
 *   社交账号发言」。用户需要单独监控创始人 + 特朗普的社交账号及其相关新闻。
 *
 * 【2026-11-29 本机实测的数据源结论（决定了本模块的形态）】
 *   - Truth Social 官方 RSS  https://truthsocial.com/@realDonaldTrump.rss          → HTTP 403
 *   - Truth Social 官方 API  https://truthsocial.com/api/v1/accounts/.../statuses   → HTTP 403
 *   - X(Twitter) 官方 API   → 需付费 key，本机不可直连
 *   - 官方 Truth API        → 2026-08-01 上线的付费机构服务（月费最高 10 万美元），不接入
 *   - stiles/trump-truth-social-archive（CC0，96★）data/truth_archive.json → 可读，
 *     但最新帖停在 2026-05-02，已陈旧半年，只能作历史参考，不能冒充「最新快讯」
 *   - Google News RSS「媒体转述」查询 → HTTP 200，实测召回 46~100 条 / 2 天
 *
 *   因此主链路确定为【社交发言 → 媒体转述（social echo）】：
 *   用 Google News RSS 检索被媒体转述的社交发言与人物相关报道，每条明确标注
 *   `via=媒体转述`、`verified=false`、`narrative=true`，绝不冒充「直连账号原帖」或「已证实事实」。
 *   这是「零依赖 / 免费 / 无 API key / 国内网络」约束下唯一可审计、不会编造的落地方式。
 *
 * 【纪律】
 *   - 纯词表 + 确定性规则，零模型、零联网、零随机；同一输入永远同一输出。
 *   - 人物与公司的对应是配置近似映射，且公司只有在新闻原文里共现时才列出（逐对象判断，
 *     借鉴 FinEntity 的 entity-level 思路），绝不「提到马斯克就列出 Tesla/SpaceX/xAI 全部」。
 *   - 非上市公司 / 美股 / 港股主体只作主题观察，**不进入 A 股关联标的清单**；
 *     清单里唯一 A 股主体（比亚迪）也只作公司主体识别，不构成标的推荐。
 *   - 社交发言一律按「叙事类线索 · 不作公司事件」处理——这是 R3 / R6
 *     （「英伟达在黄仁勋一事上立场反转」误入日程）那次事故的教训。
 *   - 不预测涨跌、不给买卖建议、不编造历史、不写日历、不改任何评分。
 *   - 身份 / 头衔 / 是否为创始人标注 status，需人工逐条复核，本模块不替用户裁定。
 *
 * 复用：calendar-gate.js 的 classifyClaims() / classifySource() 两个纯函数做证伪联动标注
 *      （只复用分类器，不调用 checkAdmissibility —— 后者需要日程扫描专有字段）。
 */

const gate = require('./calendar-gate');

function s(v, n) { return String(v == null ? '' : v).slice(0, n || 200); }
function escRe(x) { return String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/* ------------------------------ 账号可达性实测台账 ------------------------------ */

const ACCOUNTS = [
  {
    platform: 'Truth Social', handle: '@realDonaldTrump', person: 'trump',
    officialUrl: 'https://truthsocial.com/@realDonaldTrump.rss',
    reachable: false, httpCode: 403, checkedAt: '2026-11-29',
    note: '本机实测 403；官方 Truth API 自 2026-08-01 起为付费机构数据服务，不接入'
  },
  {
    platform: 'X (Twitter)', handle: '@elonmusk', person: 'musk',
    officialUrl: 'https://x.com/elonmusk',
    reachable: false, httpCode: null, checkedAt: '2026-11-29',
    note: '官方 API 需付费 key 且本机不可直连；不走 Playwright / 代理，避免反爬与依赖膨胀'
  },
  {
    platform: '第三方归档', handle: 'stiles/trump-truth-social-archive', person: 'trump',
    officialUrl: 'https://raw.githubusercontent.com/stiles/trump-truth-social-archive/main/data/truth_archive.json',
    reachable: true, httpCode: 200, checkedAt: '2026-11-29',
    lastPostAt: '2026-05-02', stale: true, license: 'CC0-1.0', stars: 96,
    note: '可作历史原帖参考；最新帖停在 2026-05-02，已陈旧，不作最新快讯源'
  }
];

/* ------------------------------ 人物 → 公司 → 板块 配置表 ------------------------------ */
/**
 * status: 'confirmed' = 身份/角色已人工核实；'candidate' = 头衔有争议或需用户确认
 * isFounder: 是否为所关联主体的创始人；false 时仍然纳入监控（用户明确点名或有市场影响），
 *            但前端必须显示真实角色，不得笼统称「创始人」。
 * companies[].listing: US / HK / CN / PRIVATE；aShare=true 仅表示主体在 A 股上市，
 *            不等于「纳入关联标的清单」。
 */
const ENTITIES = [
  {
    id: 'trump', name: '唐纳德·特朗普', nameEn: 'Donald Trump',
    role: '美国现任总统 · Truth Social 发帖人 · TMTG 控股股东（非公司创始人）',
    isFounder: false, status: 'confirmed',
    aliases: { zh: ['特朗普', '川普'], en: ['donald trump', 'trump', 'realdonaldtrump'] },
    accounts: ['@realDonaldTrump'],
    companies: [
      { name: 'Trump Media & Technology Group', nameZh: '特朗普媒体科技集团', ticker: 'DJT', listing: 'US', aShare: false, aliases: ['tmtg', 'truth social 母公司'] }
    ]
  },
  {
    id: 'musk', name: '埃隆·马斯克', nameEn: 'Elon Musk',
    role: 'SpaceX / xAI / Neuralink 创始人 · Tesla CEO · X 所有者',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['马斯克', '埃隆·马斯克'], en: ['elon musk', 'musk'] },
    accounts: ['@elonmusk'],
    companies: [
      { name: 'Tesla', nameZh: '特斯拉', ticker: 'TSLA', listing: 'US', aShare: false, aliases: ['tesla'] },
      { name: 'SpaceX', nameZh: '太空探索技术公司', ticker: '', listing: 'PRIVATE', aShare: false, aliases: ['spacex'] },
      { name: 'xAI', nameZh: 'xAI', ticker: '', listing: 'PRIVATE', aShare: false, aliases: ['xai'] },
      { name: 'X (Twitter)', nameZh: 'X / 推特', ticker: '', listing: 'PRIVATE', aShare: false, aliases: ['twitter', 'x platform'] },
      { name: 'Neuralink', nameZh: 'Neuralink', ticker: '', listing: 'PRIVATE', aShare: false, aliases: ['neuralink'] }
    ]
  },
  {
    id: 'huang', name: '黄仁勋', nameEn: 'Jensen Huang',
    role: 'NVIDIA 联合创始人兼 CEO',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['黄仁勋'], en: ['jensen huang'] },
    accounts: [],
    companies: [
      { name: 'NVIDIA', nameZh: '英伟达', ticker: 'NVDA', listing: 'US', aShare: false, aliases: ['nvidia'] }
    ]
  },
  {
    id: 'zuckerberg', name: '马克·扎克伯格', nameEn: 'Mark Zuckerberg',
    role: 'Meta 联合创始人兼 CEO',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['扎克伯格', '祖克柏'], en: ['mark zuckerberg', 'zuckerberg'] },
    accounts: [],
    companies: [
      { name: 'Meta', nameZh: 'Meta', ticker: 'META', listing: 'US', aShare: false, aliases: ['facebook', 'instagram', 'whatsapp'] }
    ]
  },
  {
    id: 'bezos', name: '杰夫·贝索斯', nameEn: 'Jeff Bezos',
    role: 'Amazon 创始人（2021 年卸任 CEO）· Blue Origin 创始人',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['贝索斯', '贝佐斯'], en: ['jeff bezos', 'bezos'] },
    accounts: [],
    companies: [
      { name: 'Amazon', nameZh: '亚马逊', ticker: 'AMZN', listing: 'US', aShare: false, aliases: ['amazon'] },
      { name: 'Blue Origin', nameZh: '蓝色起源', ticker: '', listing: 'PRIVATE', aShare: false, aliases: ['blue origin'] }
    ]
  },
  {
    id: 'altman', name: '山姆·奥特曼', nameEn: 'Sam Altman',
    role: 'OpenAI CEO（非创始人；OpenAI 未上市）',
    isFounder: false, status: 'candidate',
    aliases: { zh: ['山姆·奥特曼', '奥特曼'], en: ['sam altman', 'altman'] },
    accounts: ['@sama'],
    companies: [
      { name: 'OpenAI', nameZh: 'OpenAI', ticker: '', listing: 'PRIVATE', aShare: false, aliases: ['chatgpt', 'openai'] }
    ],
    note: '非创始人、公司未上市；只作主题观察，禁止映射任何个股代码'
  },
  {
    id: 'cook', name: '蒂姆·库克', nameEn: 'Tim Cook',
    role: 'Apple CEO（非创始人）',
    isFounder: false, status: 'candidate',
    aliases: { zh: ['蒂姆·库克', '库克'], en: ['tim cook'] },
    accounts: [],
    companies: [
      { name: 'Apple', nameZh: '苹果', ticker: 'AAPL', listing: 'US', aShare: false, aliases: ['iphone', 'apple'] }
    ],
    note: '非创始人；中文「库克」有歧义，需共现校验'
  },
  {
    id: 'ren', name: '任正非', nameEn: 'Ren Zhengfei',
    role: '华为创始人（华为未上市）',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['任正非'], en: ['ren zhengfei'] },
    accounts: [],
    companies: [
      { name: 'Huawei', nameZh: '华为', ticker: '', listing: 'PRIVATE', aShare: false, aliases: ['huawei', '鸿蒙', 'mate'] }
    ],
    note: '公司未上市；只作主题观察，禁止映射任何个股代码'
  },
  {
    id: 'lei', name: '雷军', nameEn: 'Lei Jun',
    role: '小米集团创始人（港股 01810）',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['雷军'], en: ['lei jun'] },
    accounts: [],
    companies: [
      { name: 'Xiaomi', nameZh: '小米集团', ticker: '01810.HK', listing: 'HK', aShare: false, aliases: ['小米', 'xiaomi', 'su7'] }
    ]
  },
  {
    id: 'wang', name: '王传福', nameEn: 'Wang Chuanfu',
    role: '比亚迪创始人（A 股 002594 / 港股 01211）',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['王传福'], en: ['wang chuanfu'] },
    accounts: [],
    companies: [
      { name: 'BYD', nameZh: '比亚迪', ticker: '002594.SZ', listing: 'CN', aShare: true, aliases: ['byd', '比亚迪'] }
    ],
    note: '清单内唯一 A 股主体；仅作公司主体识别，不进入关联标的清单、不构成标的推荐'
  },
  {
    id: 'ma', name: '马化腾', nameEn: 'Pony Ma',
    role: '腾讯创始人（港股 00700）',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['马化腾'], en: ['pony ma'] },
    accounts: [],
    companies: [
      { name: 'Tencent', nameZh: '腾讯', ticker: '00700.HK', listing: 'HK', aShare: false, aliases: ['tencent', '微信', 'wechat'] }
    ]
  },
  {
    id: 'jack', name: '马云', nameEn: 'Jack Ma',
    role: '阿里巴巴创始人（港股 09988 / 美股 BABA）',
    isFounder: true, status: 'confirmed',
    aliases: { zh: ['马云'], en: ['jack ma'] },
    accounts: [],
    companies: [
      { name: 'Alibaba', nameZh: '阿里巴巴', ticker: '09988.HK', listing: 'HK', aShare: false, aliases: ['alibaba', '淘宝', '蚂蚁集团'] }
    ]
  }
];

/** 歧义别名：单独命中不算，必须同时出现括号里的共现词（防「奥特曼 = 特摄角色」这类裸词误命中） */
const AMBIGUITY = {
  '奥特曼': ['openai', '山姆', 'sam', 'chatgpt', '大模型', '人工智能', 'ceo', '创始人', 'ai'],
  '库克': ['苹果', 'apple', 'iphone', '蒂姆', 'tim', 'ceo', '库比蒂诺'],
  '李想': ['理想', '汽车', '蔚来', '小鹏', 'ceo', '创始人', '车企']
};

/* ------------------------------ 语义词表 ------------------------------ */

/** 社交账号发言 / 媒体转述信号（决定 socialEcho 与 via） */
const SOCIAL_ECHO_ZH = ['真实社交', 'truth social', '发文', '发帖', '发推', '推文', '社交平台', '社交媒体',
  '在 x 上', '在x上', '帖子', '帖文', '发帖称', '发文称', '社交媒体上', '社交账号', '账号上'];
const SOCIAL_ECHO_EN = ['truth social', 'posted on x', 'posted on truth', 'tweeted', 'tweet',
  'wrote on x', 'said on x', 'in a post', 'on social media', 'social media post', 'x post',
  'truth post', 'post on truth', 'his post', 'her post'];

/** 事件 / 动作语义（决定 strength，避免「仅出现人名」也被当成强相关） */
const ACTION_ZH = ['表示', '称', '宣布', '警告', '呼吁', '批评', '赞扬', '要求', '威胁', '评论',
  '声明', '采访', '会谈', '出席', '辞职', '卸任', '投资', '推出', '回应', '发声', '透露',
  '表态', '关税', '发帖', '发文', '讲话', '演讲', '签署', '会面', '提议', '指责', '反驳',
  '喊话', '质疑', '抨击', '证实', '否认', '炮轰', '力挺', '暗示', '透露', '放话'];
/* 英文用词干，enRule 自动允许 s/es/ed/ing 后缀（demand→demands/demanded） */
const ACTION_EN = ['said', 'says', 'announced', 'posted', 'wrote', 'tweeted', 'warned', 'urged',
  'criticized', 'praised', 'called for', 'threatened', 'commented', 'remark', 'statement',
  'interview', 'spoke', 'meeting', 'resign', 'step down', 'launch', 'invest', 'responded',
  'tariff', 'post', 'told', 'vowed', 'pledged', 'hinted',
  'demand', 'call', 'raise', 'invoke', 'reveal', 'slam', 'signal', 'announce', 'warn',
  'urge', 'blast', 'accuse', 'dismiss', 'suggest', 'propose', 'confirm', 'deny',
  'edit', 'reply', 'react', 'hail', 'tout', 'float', 'insist', 'clarify'];

/** 预编译英文规则（词边界，避免 cook / huang / war→award 式误命中） */
function enRule(w) {
  const body = escRe(w).replace(/\\ /g, '\\s+');
  return new RegExp('(^|[^a-z0-9])' + body + '(?:s|es|ed|ing)?(?=$|[^a-z0-9])', 'i');
}
const PERSON_RULES = [];
for (const e of ENTITIES) {
  for (const w of (e.aliases.en || [])) PERSON_RULES.push({ id: e.id, w, re: enRule(w) });
}
const COMPANY_RULES = [];
for (const e of ENTITIES) for (const c of (e.companies || [])) {
  for (const w of [c.name, c.ticker, ...(c.aliases || [])].filter(Boolean)) {
    COMPANY_RULES.push({ id: e.id, company: c, w: String(w).toLowerCase(), re: enRule(String(w).toLowerCase()) });
  }
}
const ECHO_EN_RULES = SOCIAL_ECHO_EN.map(w => ({ w, re: enRule(w) }));
const ACTION_EN_RULES = ACTION_EN.map(w => ({ w, re: enRule(w) }));

/* ------------------------------ Google News 媒体转述源 ------------------------------ */
/** 全部为本机 2026-11-29 实测 HTTP 200；when:2d 由标注层再做时间/语义筛选 */
const FEEDS = [
  {
    name: 'Google News · 特朗普社交发言', lang: 'en', group: 'founder',
    url: 'https://news.google.com/rss/search?q=%28%22Truth%20Social%22%20OR%20%22Trump%20posted%22%20OR%20%22Trump%20wrote%22%20OR%20%22Trump%20said%20in%20a%20post%22%29%20when%3A2d&hl=en-US&gl=US&ceid=US:en'
  },
  {
    name: 'Google News · 马斯克社交发言', lang: 'en', group: 'founder',
    url: 'https://news.google.com/rss/search?q=%28%22Elon%20Musk%22%20OR%20%22Musk%20posted%22%20OR%20%22Musk%20tweeted%22%20OR%20%22Musk%20said%20on%20X%22%29%20when%3A2d&hl=en-US&gl=US&ceid=US:en'
  },
  {
    name: 'Google News · 巨头创始人(英)', lang: 'en', group: 'founder',
    url: 'https://news.google.com/rss/search?q=%28%22Jensen%20Huang%22%20OR%20%22Sam%20Altman%22%20OR%20%22Mark%20Zuckerberg%22%20OR%20%22Jeff%20Bezos%22%20OR%20%22Tim%20Cook%22%29%20when%3A2d&hl=en-US&gl=US&ceid=US:en'
  },
  {
    name: 'Google News · 巨头创始人(中)', lang: 'zh', group: 'founder',
    url: 'https://news.google.com/rss/search?q=%28%E7%89%B9%E6%9C%97%E6%99%AE%20OR%20%E9%A9%AC%E6%96%AF%E5%85%8B%20OR%20%E9%BB%84%E4%BB%81%E5%8B%8B%20OR%20%E5%A5%A5%E7%89%B9%E6%9B%BC%20OR%20%E9%9B%B7%E5%86%9B%20OR%20%E7%8E%8B%E4%BC%A0%E7%A6%8F%20OR%20%E4%BB%BB%E6%AD%A3%E9%9D%9E%20OR%20%E9%A9%AC%E5%8C%96%E8%85%BE%20OR%20%E9%A9%AC%E4%BA%91%29%20when%3A2d&hl=zh-CN&gl=CN&ceid=CN:zh-Hans'
  }
];

const DISCLAIMER = '人物与公司对应为配置近似映射；社交账号内容均来自媒体转述，未经证实、不代表已直连账号或已核实真伪；非上市公司 / 美股 / 港股主体只作主题观察，不构成 A 股标的推荐或买卖建议。';

/* ------------------------------ 主判定 ------------------------------ */

function personHits(text, lower) {
  const ids = new Set();
  const words = new Set();
  for (const e of ENTITIES) {
    for (const w of (e.aliases.zh || [])) {
      if (!text.includes(w)) continue;
      const guard = AMBIGUITY[w];
      if (guard && !guard.some(g => lower.includes(String(g).toLowerCase()))) continue;
      ids.add(e.id); words.add(w);
    }
  }
  for (const r of PERSON_RULES) {
    if (r.re.test(lower)) { ids.add(r.id); words.add(r.w); }
  }
  return { ids: [...ids], words: [...words] };
}

function companyHits(text, lower, personIds) {
  const out = [];
  const seen = new Set();
  for (const r of COMPANY_RULES) {
    if (!personIds.includes(r.id)) continue;   // 逐对象判断：公司必须属于已命中的人物
    const key = r.id + '|' + r.company.name;
    if (seen.has(key)) continue;
    let hit = false;
    if (/[\u4e00-\u9fa5]/.test(r.w)) hit = text.includes(r.w);
    else if (r.w) hit = r.re.test(lower);
    if (hit) { seen.add(key); out.push(r.company); }
  }
  return out;
}

/**
 * 给一条新闻打「创始人 / 社交转述」标注。
 * @param {string} title 原文标题
 * @param {string} desc  原文摘要
 * @param {object} [opts] { source, feed }
 * @returns {object} 见下方 return，字段全部可追溯、零随机
 */
function classify(title, desc, opts = {}) {
  const text = s(title, 600) + ' ' + s(desc, 1200);
  const lower = text.toLowerCase();
  const ph = personHits(text, lower);

  const echoHits = [];
  for (const w of SOCIAL_ECHO_ZH) if (lower.includes(w.toLowerCase())) echoHits.push(w);
  for (const r of ECHO_EN_RULES) if (r.re.test(lower)) echoHits.push(r.w);

  const actionHits = [];
  for (const w of ACTION_ZH) if (text.includes(w)) actionHits.push(w);
  for (const r of ACTION_EN_RULES) if (r.re.test(lower)) actionHits.push(r.w);

  const persons = ENTITIES.filter(e => ph.ids.includes(e.id)).map(e => ({
    id: e.id, name: e.name, nameEn: e.nameEn, role: e.role,
    isFounder: e.isFounder, status: e.status, accounts: e.accounts || [], note: e.note || null
  }));
  const companies = companyHits(text, lower, ph.ids);
  const unlisted = companies.filter(c => c.listing === 'PRIVATE').map(c => c.nameZh || c.name);
  const listed = companies.filter(c => c.listing !== 'PRIVATE').map(c => ({
    name: c.name, nameZh: c.nameZh, ticker: c.ticker, listing: c.listing, aShare: !!c.aShare
  }));

  const socialEcho = echoHits.length > 0;
  const strength = ph.ids.length && (socialEcho || actionHits.length) ? 'strong' : 'weak';
  const via = !ph.ids.length ? '非人物相关'
    : socialEcho ? '媒体转述 · 社交账号发言'
    : strength === 'strong' ? '相关新闻报道' : '仅提及人名（未确认具体动作）';

  /* 证伪联动：复用 calendar-gate 的纯函数分类器（不调用整闸门） */
  const sourceTier = gate.classifySource({ source: opts.source || opts.feed || '' }, text);
  const claims = gate.classifyClaims(text).map(c => ({ type: c.type, label: c.label }));

  return {
    isFounder: ph.ids.length > 0,
    strength,
    persons,
    personNames: persons.map(p => p.name),
    companies: listed,
    unlisted,
    socialEcho,
    echoHits: [...new Set(echoHits)].slice(0, 6),
    actionHits: [...new Set(actionHits)].slice(0, 6),
    via,
    sourceTier,
    claims,
    verified: false,
    narrative: true,
    note: '叙事类线索 · 不作公司事件（R3/R6 教训）；社交发言未经证实，不得当作已确认事实或入历依据',
    disclaimer: DISCLAIMER
  };
}

function ofItem(n) {
  if (!n) return classify('', '');
  return classify(n.title, n.desc || n.description || '', { source: n.source, feed: n.feed });
}

/** 前端 / 验收用的静态概览（含数据源实测结论，不编造） */
function status() {
  return {
    entityCount: ENTITIES.length,
    confirmed: ENTITIES.filter(e => e.status === 'confirmed').length,
    candidate: ENTITIES.filter(e => e.status === 'candidate').length,
    founders: ENTITIES.filter(e => e.isFounder).length,
    feedCount: FEEDS.length,
    primaryChannel: 'Google News RSS · 媒体转述（social echo）',
    accounts: ACCOUNTS,
    limitations: [
      '不直连 Truth Social / X：本机实测 403 或需付费 key',
      '官方 Truth API 为付费机构服务（2026-08-01 上线），不接入',
      '第三方归档最新帖停在 2026-05-02，仅作历史参考',
      '社交发言按二手转述标注，verified=false，程序不做真伪裁定'
    ]
  };
}

module.exports = {
  classify, ofItem, status,
  ENTITIES, FEEDS, ACCOUNTS, AMBIGUITY,
  SOCIAL_ECHO_ZH, SOCIAL_ECHO_EN, ACTION_ZH, ACTION_EN,
  DISCLAIMER
};

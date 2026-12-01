'use strict';
/**
 * event-lenses.js — 事件分级与多学科透镜路由（确定性层，零模型 / 零新依赖）
 *
 * 定位：不生成解读文字、不预测涨跌、不判定事实真伪、不写入日历。
 * 只回答三件事：
 *   ① 门禁 1 · 事实锚点准入：只把三类明确线索（社媒转述 / 匿名 / 纯表态）挡在门外，
 *      主体 / 动作 / 锚点降为「证据强度」标注，绝不因缺主体词 / 动作词而误拒行情快讯（防 over-refusal）
 *   ② 门禁 2 · 结构复杂度分级：六维确定性计分 → S / A / B / C 路由（阈值可配 + 命中率日志）
 *   ③ 门禁 3 · 六透镜前提校验：每把锁是否满足，不满足就禁用或降格
 * 另加两条基础设施：
 *   - 生成后出处校验（output rail）：正文里的数字 / 代码 / 主体必须能在证据块逐字追溯
 *   - 汇总分簇：异质事件禁止统一透镜，S 级单独提出做单条
 *
 * ── 必须说破的三条口径（对应 2026-11-30 外部证据核验的 5 处修正） ──────────────
 *   1. 「存在可核验锚点」只是**词表代理**：命中「招股书」四字 ≠ 真有该文件、≠ 证据充分、
 *      ≠ 事实已证实。锚点缺失不硬拒（否则 over-refusal），只标 anchorWeak。
 *   2. S 级「不收敛」是**主动放弃下游可用性**的取舍，不等于学理更优；学界主流仍是
 *      收敛成可检验的结构化编码（FinMFT 机制/证据/方向/不确定性四维）。
 *   3. 整体为组合式创新：三层门禁逐块有外部先例，但**无同类在跑项目可对标、无外部效度
 *      验证**；sThreshold 未经人工标注校准，默认只作软信号、不硬拦截。
 *
 * ── 六透镜非标准分类（必须随输出声明） ────────────────────────────────────
 *   六个视角由一次具体讨论归纳，非完备、非互斥（利益相关者/政治经济学、信号/行为金融
 *   明显重叠）、无权威 taxonomy 背书。仅作为「可维护的启发式视角清单」，不是学科标准，
 *   不宣称覆盖全部解释维度。
 *
 * ── 外部证据（2026-11-30 实测/核实） ──────────────────────────────────────
 *   TACL 2025《Know Your Limits》Abstention 综述（query answerability / over-refusal）、
 *   RouteLLM arXiv:2406.18665（阈值是产品决策、需 80k 偏好数据校准）、
 *   FinMFT ICAIF'26 doi:10.1145/3858063.3858857（机制/证据/方向性影响/不确定性四维编码）、
 *   NVIDIA-NeMo/Guardrails（input/output rails + self check facts，7,610★ / 11-27 活跃）、
 *   Lopez-Lira & Tang JFE 2026 vol.184（topic modeling 分组、测量 ≠ 因果识别）、
 *   腾讯 finLLM-Eval（标的×时间×指标三要素 + 金融数据库自动核验）、
 *   金融监管总局 2026-06（测试工具链 + 用例集 + 自动化测评 + 数据闭环）。
 */

/* ==================== 配置项（全部可在 config.json 覆盖） ==================== */

const DEFAULTS = {
  enabled: true,
  // 门禁 2 阈值：S 级需命中维度数 ≥ sThreshold；A 级需 ≥ aThreshold；B 为其余；C 为未过门禁 1
  sThreshold: 4,
  aThreshold: 2,
  // 修正 2：阈值拿到人工标注校准集之前只作软信号 —— 照常分级并记日志，但不硬改提示词行为
  softSignal: true,
  // 修正 2：人工覆盖（按新闻 id 或指纹），值域 S/A/B/C；用于纠正词表误判，可追溯
  overrides: {},
  // B′ 开关：仅 S 级启用「多透镜不收敛」提示词模板；A′ 阶段默认关闭，不改默认解读行为
  enableMultiLensPrompt: false,
  maxLenses: 6,
  // 修正 3：生成后出处校验
  provenanceStrict: true,
  // 修正 2：命中率与校准日志（内存累计，由评测脚本落盘，生产零写盘）
  logHitRates: true
};

/* ==================== 口径声明（恒随输出返回，不允许被前端省略） ==================== */

const CAVEATS = [
  '「存在可核验锚点」只是词表代理（确定性词表的措辞信号），命中「招股书 / 章程 / SEC」等词不等于真有该文件，也不等于证据充分或事实已证实。',
  'S 级「多透镜不收敛」是主动放弃下游可用性的产品取舍，不等于学理更优；学界主流仍是把解读收敛成可检验的结构化编码。',
  '本分级 + 六透镜路由为组合式创新：三层门禁逐块有外部先例，但无同类在跑项目可对标、无外部效度验证；阈值未经人工标注校准。'
];

const LENS_STANDARD_NOTE = '六透镜为「可维护的启发式视角清单」，由一次具体讨论归纳，非完备、非互斥、无权威 taxonomy 背书，不得写成学科标准分类。';

const PROVENANCE_NOTE = '逐字追溯只检验「正文里的数字 / 代码 / 主体能否在证据块找到」，是词表代理级检查，不等于证据充分性、不等于事实为真、不替代人工核验。';

/* ==================== 门禁 1 · 事实锚点准入 ==================== */

/** 主体信号：公司后缀 / 机构 / 已知实体 / 股票代码。宁可宽松，防 over-refusal */
const SUBJECT_RE = /(有限公司|股份有限公司|集团|控股|\bInc\b|\bCorp\b|\bGroup\b|\bLtd\b|央行|人民银行|证监会|银保监会|统计局|国家统计局|海关总署|税务总局|发改委|工信部|商务部|交易所|上交所|深交所|北交所|港交所|财政部|美联储|\bFed\b|\bSEC\b|监管机构|董事会|股东大会|上市公司|发行人|公司|企业|基金|银行|券商|创始人|CEO|首席执行官|董事长|总裁|马斯克|特朗普|黄仁勋|奥特曼|贝索斯|扎克伯格|库克|雷军|王传福|任正非|SpaceX|OpenAI|特斯拉|英伟达|\bMusk\b|\bTrump\b|\bHuang\b|\bAltman\b)/i;
/** 事件动作：有实质动作的动词（区别于纯表态） */
const ACTION_RE = /(宣布|公布|发布|发行|增发|配股|赠予|捐赠|授予|划转|过户|签署|签订|通过|批准|获批|否决|收购|并购|回购|减持|增持|降息|加息|降准|上调|下调|调整|推出|上线|投产|立案|处罚|裁定|生效|实施|落地|解禁|上市|挂牌|递表|注册生效|表决|决议|\bannounced\b|\bissued\b|\bgranted\b|\bdonated\b|\btransferred\b|\bsigned\b|\bapproved\b|\brejected\b|\bacquired\b|\bbuyback\b|\blaunched\b|\bfiled\b|\beffective\b|\blisted\b|\bunveiled\b|\bvested\b)/i;
/** 可核验锚点（措辞代理，见 CAVEATS[0]）：存在「可核验对象」的信号，不作事实裁定 */
/* 收窄为「可核验文件 / 官方对象」：结构描述词（B 类股 / 投票权 / 锁定期）归 complexity 的
   controlDilution / crossPeriod 维度，不当作锚点，否则「无文件 → 只准写条件式」无法验证。 */
const ANCHOR_RE = /(招股书|招股说明书|公司章程|章程|公告|年报|财报|备案|批复|批文|监管文件|披露文件|税法|税则|条款|协议|合同|法条|会计准则|法院判决|仲裁|上市文件|\bprospectus\b|\bfiling\b|\bcharter\b|\bbylaws\b|10-[KQ]|8-K|\bIRS\b|\btax code\b|\bclause\b|\bagreement\b|\bregistration\b|\bdisclosure\b|\bruling\b)/i;
/** 纯表态 / 社交转述：无实质动作时判为线索层 */
const ASSERTION_RE = /(表示|声称|认为|看好|看空|批评|赞扬|呼吁|警告|发帖|发文|表态|评论|受访|在社交平台|推文|发言|暗示|放话|\bsaid\b|\bsays\b|\bcommented\b|\btweeted\b|\bposted\b|\bwrote\b|\bbelieves\b|\bthinks\b|\burged\b|\bcriticized\b|\bpraised\b|\bhinted\b)/i;
/** 匿名 / 未经证实措辞（与 calendar-gate.classifyClaims 同口径：措辞信号，非事实裁定） */
const ANONYMOUS_RE = /(据知情人士|匿名|未具名|消息人士|传闻|据悉未经证实|未获证实|\bunnamed\b|\bpeople familiar\b|\brumor\b|\bunverified\b)/i;

/**
 * 门禁 1：事实锚点准入。
 * 硬门槛只有三条：主体明确、动作明确、非纯表态；锚点缺失只标 anchorWeak（防 over-refusal）。
 * @param {{title?:string,desc?:string,source?:string,isEn?:boolean,founder?:object,claims?:Array}} item
 * @param {{softSignal?:boolean}} opts
 * @returns {{admitted:boolean, level:'C'|null, checks:object, anchorWeak:boolean, reason:string, overRefusalGuard:boolean}}
 */
function qualify(item, opts) {
  const it = item || {};
  const text = [it.title, it.desc, it.source].filter(Boolean).join(' ').slice(0, 1200);
  const hasSubject = SUBJECT_RE.test(text) || /\b\d{6}\b/.test(text) || /\b[A-Z]{2,5}\.(SZ|SH|HK|US)\b/.test(text);
  const hasAction = ACTION_RE.test(text);
  const pureAssertion = ASSERTION_RE.test(text) && !hasAction;
  const anonymous = ANONYMOUS_RE.test(text);
  // 只把「确属人物新闻 且 命中社交发言转述词」判为线索层。
  // 注意：normNews 会给所有条目塞 founder:{isFounder:false, verified:false, narrative:true}，
  // 不能拿 verified/narrative 当判据，否则会把全部新闻误判成社媒转述（over-refusal）。
  const fdr = (it.founder && typeof it.founder === 'object') ? it.founder : {};
  const unverifiedSocial = !!fdr.isFounder && !!fdr.socialEcho;
  const anchorHit = ANCHOR_RE.test(text);

  // 修正 5 · 防 over-refusal（实测教训）：主体 / 动作 / 锚点只是「证据强度」标注，不是准入门槛。
  // 硬拒绝只有三类明确线索：社媒转述 / 匿名措辞 / 纯表态（表态词且无实质动作）。
  // 否则会把「LME 期铜累跌 14.55%」「法国国债收益率跌超 35bp」「美股深夜反攻」这类
  // 大宗商品 / 指数 / 国债行情快讯（无公司 / 机构词、无「宣布 / 公布」动作词）也挡在门外
  // （实测 92.5% over-refusal）。overRefusalGuard 改为「强证据」标记，供命中率日志观察。
  const hardReject = unverifiedSocial || anonymous || pureAssertion;
  const admitted = !hardReject;
  const overRefusalGuard = hasSubject && hasAction && !pureAssertion;

  // reason 优先反映「线索层」主因；准入但证据弱时如实写「宽松准入」，不冒充强证据
  let reason;
  if (unverifiedSocial) reason = '社交账号发言的媒体转述（verified=false），按叙事类线索处理';
  else if (anonymous) reason = '匿名 / 未经证实措辞，按线索层处理';
  else if (pureAssertion) reason = '纯表态 / 观点，无附带实质动作';
  else if (!hasSubject && !hasAction) reason = '主体与动作词均未命中，按宽松准入（防 over-refusal），证据强度弱';
  else if (!hasSubject) reason = '未命中主体词（大宗商品 / 指数 / 国债等行情主体），按宽松准入（防 over-refusal）';
  else if (!hasAction) reason = '未命中动作词（涨跌 / 创新高等行情描述），按宽松准入（防 over-refusal）';
  else reason = '主体与动作明确，具备事件资格';

  return {
    admitted,
    level: admitted ? null : 'C',
    checks: { subject: hasSubject, action: hasAction, anchor: anchorHit, nonAssertion: !pureAssertion,
      anonymous, unverifiedSocial },
    anchorWeak: admitted && !anchorHit,
    reason,
    overRefusalGuard,
    note: anchorHit
      ? '命中可核验锚点措辞（词表代理，非证据充分性）'
      : '未命中可核验锚点措辞；按软门槛仍准入，但结构结论只能写「若文件如述」'
  };
}

/* ==================== 门禁 2 · 结构复杂度六维计分 ==================== */

/**
 * 六维全部是确定性词表命中，每组返回命中词便于逐条追溯。
 * 维度设计来自「新发股 vs 存量股 / 控制权 / 跨期 / 非上市 / 跨境」那次讨论，非标准分类。
 */
const DIMS = [
  { key: 'crossInstitution', label: '跨制度（≥2 类制度）', minGroups: 2, groups: [
      { id: 'corporate-law', re: /(公司法|证券法|上市规则|招股|增发|稀释|摊薄|股权|章程|\bS-1\b|\bIPO\b|\bregistration\b)/i },
      { id: 'tax', re: /(税|递延|资本利得|税务|税则|\bIRS\b|\btax\b)/i },
      { id: 'regulator', re: /(证监会|交易所|监管|批复|备案|披露|\bSEC\b|\bNYSE\b|\bNasdaq\b|上交所|深交所|北交所|港交所)/i },
      { id: 'accounting', re: /(会计|审计|财报|报表|准则|\bGAAP\b|\bIFRS\b)/i },
      { id: 'civic', re: /(未成年人|儿童|教育|普惠|社会保障|民生|公共)/i }
    ] },
  { key: 'crossEntity', label: '跨主体（≥3 类利益相关方）', minGroups: 3, groups: [
      { id: 'company', re: /(公司|集团|发行人|上市公司|\bcompany\b|\bInc\b|\bCorp\b)/i },
      { id: 'founder', re: /(创始人|CEO|首席执行官|董事长|总裁|高管|董事会|\bfounder\b|\bCEO\b)/i },
      { id: 'shareholder', re: /(股东|投资者|股民|持有人|\bshareholder\b|\binvestor\b)/i },
      { id: 'public', re: /(未成年人|儿童|公众|全民|下一代|消费者|用户|\bpublic\b|\bchildren\b)/i },
      { id: 'authority', re: /(监管|政府|证监会|财政部|央行|美联储|法院|\bregulator\b|\bgovernment\b)/i },
      { id: 'intermediary', re: /(交易所|券商|承销商|律师|会计师|\bexchange\b|\bunderwriter\b)/i }
    ] },
  { key: 'crossPeriod', label: '跨期 / 附条件安排', groups: [
      { id: 'period', re: /(锁定期|限售|分批|分期|到期|届满|生效后|后续|待批准|附条件|条件成就|未来|20\d\d\s*年|lock-?up|\btranche\b|\bvesting\b|subject to|\bconditional\b|\buntil\b|\bby\s+20\d\d\b)/i }
    ] },
  { key: 'controlDilution', label: '控制权 / 稀释结构', groups: [
      { id: 'control', re: /(B\s*类股|双重股权|超级投票权|投票权|表决权|控制权|稀释|摊薄|增发|新股|10\s*票|85\.1|dual-?class|voting power|\bdilut|super-?voting|share class)/i }
    ] },
  { key: 'unlisted', label: '非上市 / 私有主体', groups: [
      { id: 'private', re: /(未上市|非上市|私有|私营|拟上市|IPO\s*前|pre-?IPO|SpaceX|OpenAI|字节跳动|华为|private|unlisted|privately held)/i }
    ] },
  { key: 'crossBorder', label: '跨境 / 海外主体', groups: [
      { id: 'overseas', re: /(海外|美股|美国|美股市场|\bSEC\b|纳斯达克|纽交所|港交所|中概|跨境|汇率|离岸|\boverseas\b|\bU\.S\.\b|Wall Street|\bdollar\b)/i }
    ] }
];

/** 统计各维命中；返回 { dims, hits, score, byDim } */
function complexity(item, opts) {
  const it = item || {};
  const text = [it.title, it.desc, it.source, it.category, (it.topics || []).join(' ')].filter(Boolean).join(' ').slice(0, 1600);
  const dims = {}, hits = {}, byDim = {};
  let score = 0;
  for (const d of DIMS) {
    const matched = [];
    for (const g of d.groups) {
      const m = text.match(g.re);
      if (m) matched.push({ group: g.id, hit: String(m[0]).slice(0, 40) });
    }
    const ok = matched.length >= (d.minGroups || 1);
    dims[d.key] = ok;
    hits[d.key] = matched;
    byDim[d.key] = { label: d.label, hit: ok, groups: matched.map(x => x.group), evidence: matched.map(x => x.hit) };
    if (ok) score++;
  }
  // 阈值敏感性 / 评测批量试算时不污染生产命中率日志
  if (!(opts && opts.logHitRates === false)) noteHitRates(dims);
  return { dims, hits, score, byDim, max: DIMS.length };
}

/** 路由：未过门禁 1 → C；否则按阈值分级。softSignal 时只标注，不改行为 */
function route(item, options) {
  const o = { ...DEFAULTS, ...(options || {}) };
  const q = qualify(item, o);
  const c = complexity(item, o);
  let level, basis;
  if (!q.admitted) { level = 'C'; basis = '未过门禁 1（线索层）：' + q.reason; }
  else if (c.score >= o.sThreshold) { level = 'S'; basis = '六维命中 ' + c.score + ' ≥ sThreshold ' + o.sThreshold; }
  else if (c.score >= o.aThreshold) { level = 'A'; basis = '六维命中 ' + c.score + ' < sThreshold ' + o.sThreshold + ' 且 ≥ aThreshold ' + o.aThreshold + '，沿用 v3 单主线'; }
  else { level = 'B'; basis = '六维命中 ' + c.score + ' < aThreshold ' + o.aThreshold + '，v3 精简'; }

  // 人工覆盖（可追溯：记录覆盖前后）
  const fp = String((item && (item.id || item.title)) || '').slice(0, 120);
  const ov = o.overrides && o.overrides[fp];
  const overridden = !!ov && /^[SABC]$/.test(ov) && ov !== level;
  if (overridden) { basis += '；人工覆盖 ' + level + ' → ' + ov; level = ov; }

  return {
    level, basis, score: c.score, max: c.max,
    qualify: q, complexity: c,
    softSignal: !!o.softSignal,
    calibrated: false,               // 修正 2：明确标注阈值未经校准
    overridden,
    routeHint: {
      S: '多透镜并列（不强制收敛）；仅在 enableMultiLensPrompt=true 时启用 B′ 模板',
      A: '沿用 v3 单主线六段', B: 'v3 精简，禁止展开多透镜', C: '仅线索，禁止当作公司事件 / 入历 / 映射标的'
    }[level]
  };
}

/* ==================== 门禁 3 · 六透镜前提校验 ==================== */

/** 有成本的行动（信号理论的前提）：具体股份 / 金额 / 发行 / 回购 / 划转，而非口头承诺 */
const COSTLY_RE = /(发行|增发|赠予|捐赠|授予|划转|过户|回购|增持|减持|增资|投资|收购|出资|认购|万股|亿股|股份|现金派发|\bissued\b|\bgranted\b|\bdonated\b|\btransferred\b|\bbuyback\b|\binvest(ed|ment)?\b|\bshares\b)/i;
/** 可识别对手（博弈论前提） */
const ADVERSARY_RE = /(监管|调查|诉讼|制裁|关税|对手|竞争|打压|审查|反垄断|限制|封禁|反击|博弈|威慑|打击|针对|\bregulator\b|\blawsuit\b|\bsanction\b|\btariff\b|\brival\b|\bantitrust\b|\bprobe\b)/i;
/** 政策 / 民生 / 社会许可语境 */
const CIVIC_RE = /(政策|监管|审批|民生|儿童|未成年人|普惠|公共|社会|舆论|民意|许可|牌照|补贴|税|\bpolicy\b|\bregulatory\b|\bpublic\b|\bsocial\b)/i;
/** 情绪 / 品牌 / 心智语境 */
const EMOTION_RE = /(全民|情绪|品牌|心智|锚定|财富效应|叙事|口碑|认同|舆论|热度|预埋|情感|\bsentiment\b|\bbrand\b|\bnarrative\b|\bretail\b)/i;

/**
 * 六透镜台账。非标准分类（见 LENS_STANDARD_NOTE）；每个透镜一把前提锁。
 * status: enabled 可用 / restricted 降格（只能写条件式） / disabled 禁用（不得出现该视角）
 */
const LENSES = [
  { id: 'corporate-finance', name: '公司金融与资本结构', requires: '结构维度命中（控制权/稀释 或 跨制度）',
    maxClaim: '只能写「若文件如述，则结构后果为 X」；不得断言会计 / 税务 / 稀释结果已发生',
    falsifier: '后续划转文件、章程 / 招股书条款、监管批复、业绩与估值兑现' },
  { id: 'stakeholder', name: '利益相关者 / 共生理论', requires: '跨主体维度命中（≥3 类利益相关方）',
    maxClaim: '只描述「潜在利益相关者被纳入」的结构事实，不得推断企业动机或政策效果',
    falsifier: '可观察的治理安排、股东结构变化、实际受益对象与覆盖面' },
  { id: 'signaling', name: '信号理论', requires: '存在有成本的行动（非口头表态 / 无成本承诺）',
    maxClaim: '只能写「可视为一种信号」；可信度必须由后续划转落地、业绩与估值兑现检验',
    falsifier: '承诺未落地、划转未执行、业绩 / 估值不兑现、后续反向行动' },
  { id: 'political-economy', name: '政治经济学 / 社会许可', requires: '政策 / 监管 / 民生语境命中',
    maxClaim: '必须显式写「这是分析视角，不等于已被证实的动机」；不得断定政企关系或监管交换',
    falsifier: '后续可观察的政策、审批与监管行为；无可观察行为即不成立' },
  { id: 'game-theory', name: '博弈论 / 声誉与捆绑', requires: '存在可识别对手或针对性打击语境',
    maxClaim: '只能写条件式推演；威慑是否成立取决于后续可观察行为，不能先验下定论',
    falsifier: '对手行为未出现、连带成本不可观察、政策与监管行为不符合推演' },
  { id: 'behavioral', name: '行为金融 / 心智占领', requires: '情绪 / 品牌 / 全民持股语境命中',
    maxClaim: '必须同时写「情绪层面、衰减很快、不作为判断依据」；不得当作短期股价支撑',
    falsifier: '短期情绪快速衰减、无持续财富效应、成交量与持仓结构未配合' }
];

/** 逐透镜前提校验；返回台账 + 可注入 prompt 的确定性文本块 */
function lenses(routeResult, item, options) {
  const o = { ...DEFAULTS, ...(options || {}) };
  const r = routeResult || route(item, o);
  const d = (r.complexity && r.complexity.dims) || {};
  const q = (r.qualify && r.qualify.checks) || {};
  const it = item || {};
  const text = [it.title, it.desc, it.source].filter(Boolean).join(' ').slice(0, 1600);
  const costly = COSTLY_RE.test(text);
  const adversary = ADVERSARY_RE.test(text);
  const civic = CIVIC_RE.test(text);
  const emotion = EMOTION_RE.test(text);
  const anchor = !!q.anchor;
  const nonAssertion = q.nonAssertion !== false;   // false = 纯表态

  // ③ 信号理论：口头表态 / 无成本承诺 → 硬性禁用（最易被滥用的一个）
  const pre = {
    'corporate-finance': !!(d.controlDilution || d.crossInstitution),
    stakeholder: !!d.crossEntity,
    signaling: costly && nonAssertion,
    'political-economy': civic,
    'game-theory': adversary,
    behavioral: emotion
  };

  let ledger = LENSES.map(L => {
    let status, reason;
    if (L.id === 'corporate-finance') {
      if (!pre[L.id]) { status = 'disabled'; reason = '未命中控制权 / 稀释 / 跨制度结构维度'; }
      else if (!anchor) { status = 'restricted'; reason = '命中结构维度但缺可核验文件锚点：只能写「若文件如述」，不得断言结果已发生'; }
      else { status = 'enabled'; reason = '结构维度 + 锚点措辞均命中（锚点仍为词表代理）'; }
    } else if (L.id === 'signaling') {
      if (!pre[L.id]) { status = 'disabled'; reason = !costly
        ? '前提不满足：无有成本的行动，禁止套用信号理论'
        : '前提不满足：纯表态 / 无承诺成本，禁止套用信号理论'; }
      else { status = 'enabled'; reason = '存在有成本的行动，可用但可信度须由后续落地检验'; }
    } else if (L.id === 'game-theory') {
      if (!adversary) { status = 'disabled'; reason = '无可识别对手 / 针对性打击语境，禁止套用博弈论'; }
      else { status = 'enabled'; reason = '命中对手语境，仅作条件式推演'; }
    } else {
      status = pre[L.id] ? 'enabled' : 'disabled';
      reason = pre[L.id] ? '前提命中' : '前提未命中，不得展开该视角';
    }
    return { id: L.id, name: L.name, status, reason, requires: L.requires,
      maxClaim: L.maxClaim, falsifier: L.falsifier, nonStandard: true };
  }).slice(0, o.maxLenses);

  // 门禁 1 是一票否决：C 级（线索层）无论词表命中什么都禁止展开任何解释视角
  if (r.level === 'C') {
    const why = (r.qualify && r.qualify.reason) || '线索层';
    ledger = ledger.map(L => ({ ...L, status: 'disabled',
      reason: '门禁 1 未通过（' + why + '）：禁止展开任何解释视角' }));
  }

  const enabled = ledger.filter(x => x.status !== 'disabled');
  return {
    standardNote: LENS_STANDARD_NOTE,
    ledger,
    enabledIds: enabled.map(x => x.id),
    enabledCount: enabled.length,
    disabledCount: ledger.length - enabled.length,
    // ⑤ 否决层：跨境 / 海外主体只作主题观察，不映射 A 股代码、不当 A 股涨跌原因
    veto: {
      crossBorderOnlyTheme: !!d.crossBorder,
      rule: '海外主体 / 创始人事件只做主题观察；不得映射 A 股个股代码、不得当作 A 股当日涨跌原因；A 股行情由本土政策 / 流动性 / 资金结构解释'
    },
    block: lensBlock(ledger, r)
  };
}

/** 确定性证据块：只在 B′ 打开且级别为 S 时注入提示词 */
function lensBlock(ledger, r) {
  if (!Array.isArray(ledger) || !ledger.length) return '';
  const lines = [
    '【事件分级与透镜前提校验（系统确定性输出，逐字引用，禁止扩写）】',
    '- 事件级别：' + (r && r.level ? r.level : '未知') + ' · 六维命中 ' + (r && r.complexity ? r.complexity.score : 0) + '/' +
      (r && r.complexity ? r.complexity.max : 6) + '（阈值未经人工标注校准，仅作软信号）',
    '- 口径：六透镜为非标准启发式清单，非完备、非互斥、无 taxonomy 背书；以下「可用」只表示前提词命中，不代表结论成立。',
    '- 透镜台账（status：enabled 可用 / restricted 降格 / disabled 禁用）：'
  ];
  for (const L of ledger) {
    lines.push('  · ' + L.name + '〔' + L.status + '〕：' + L.reason +
      '；能说到什么程度：' + L.maxClaim + '；证伪：' + L.falsifier);
  }
  lines.push('- 否决层：海外主体只作主题观察，不映射 A 股代码，不当作 A 股当日涨跌原因。');
  lines.push('- 硬约束：status=disabled 的视角不得在解读里出现；restricted 只能写条件式；不得把透镜名称堆砌成「显得深刻」的清单。');
  return lines.join('\n');
}

/* ==================== 生成后出处校验（output rail · 修正 3） ==================== */

/** 从模型正文抽「必须可追溯」的 token：6 位代码 / 百分比 / 金额数量 / ISO 日期 */
function extractClaims(text) {
  const t = String(text || '');
  const out = [];
  const push = (re, kind) => { for (const m of t.matchAll(re)) out.push({ kind, token: m[0].trim() }); };
  push(/(?<!\d)\d{6}(?!\d)/g, 'stock-code');
  push(/\d+(?:\.\d+)?\s*%/g, 'percent');
  push(/\d+(?:\.\d+)?\s*(?:亿|万亿|万|元|美元|港元|股|万股|亿股|基点|bp|个百分点)/g, 'quantity');
  push(/\d{4}-\d{2}-\d{2}/g, 'date');
  const seen = new Set();
  return out.filter(x => { if (seen.has(x.token)) return false; seen.add(x.token); return true; });
}

/**
 * 生成后出处校验：正文里的数字 / 代码 / 日期必须能在证据块逐字找到。
 * @param {string} text 模型正文
 * @param {{blocks?:string[],raw?:string,allowedCodes?:string[]}} evidence 证据块集合
 */
function verifyProvenance(text, evidence) {
  const e = evidence || {};
  const hay = [e.raw || '', ...(Array.isArray(e.blocks) ? e.blocks : []),
    ...(Array.isArray(e.allowedCodes) ? e.allowedCodes : [])].join('\n');
  const claims = extractClaims(text);
  const unverified = claims.filter(c => !hay.includes(c.token));
  const codes = claims.filter(c => c.kind === 'stock-code');
  const extraCodes = codes.filter(c => !(Array.isArray(e.allowedCodes) && e.allowedCodes.includes(c.token)) && !hay.includes(c.token));
  return {
    checked: claims.length,
    unverified: unverified.map(x => x.token),
    extraCodes: extraCodes.map(x => x.token),
    pass: unverified.length === 0,
    note: PROVENANCE_NOTE,
    action: unverified.length
      ? '把无出处的数字 / 代码标为「无出处」，不得作为结论依据；个股代码一律不得新增'
      : '全部可逐字追溯（仍不等于事实为真）'
  };
}

/* ==================== 汇总分簇（C′ · 禁统一透镜） ==================== */

/** 确定性簇键：事件类别 × 主体类别 × 动作类别；不做语义相似度（零模型、可复现） */
function clusterKey(item) {
  const it = item || {};
  const t = [it.title, it.desc].filter(Boolean).join(' ');
  const subject = /(央行|证监会|财政部|美联储|政府|监管|\bFed\b|\bSEC\b)/i.test(t) ? 'authority'
    : /(创始人|CEO|董事长|马斯克|特朗普|\bCEO\b|\bfounder\b)/i.test(t) ? 'person'
    : /(公司|集团|股份|上市公司|\bInc\b|\bCorp\b)/i.test(t) ? 'company' : 'other';
  const action = /(降息|加息|降准|LPR|MLF|逆回购|利率)/i.test(t) ? 'monetary'
    : /(回购|增持|减持|公告|停牌|复牌|分红|业绩)/i.test(t) ? 'filing'
    : /(关税|制裁|贸易|出口|进口)/i.test(t) ? 'trade'
    : /(发行|赠予|划转|上市|IPO|收购|并购)/i.test(t) ? 'capital' : 'general';
  const border = /(海外|美股|美国|\bU\.S\.\b|\bSEC\b|纳斯达克|中概)/i.test(t) ? 'overseas' : 'domestic';
  return (it.eventType || 'unknown') + '|' + subject + '|' + action + '|' + border;
}

/**
 * 汇总分簇。异质事件禁止统一透镜；S 级单独提出做单条，不并入统一主线。
 * @param {Array} items 今日新闻清单
 * @param {object} options
 */
function cluster(items, options) {
  const o = { ...DEFAULTS, ...(options || {}) };
  const arr = Array.isArray(items) ? items : [];
  const map = new Map();
  const sSingles = [];
  for (const n of arr) {
    const r = route(n, o);
    const k = clusterKey(n);
    if (!map.has(k)) map.set(k, { key: k, size: 0, levels: {}, representatives: [] });
    const c = map.get(k);
    c.size++;
    c.levels[r.level] = (c.levels[r.level] || 0) + 1;
    if (c.representatives.length < 3) c.representatives.push(String(n.title || '').slice(0, 90));
    if (r.level === 'S') sSingles.push({ title: String(n.title || '').slice(0, 90), level: 'S' });
  }
  const clusters = [...map.values()].sort((a, b) => b.size - a.size);
  const topShare = arr.length ? clusters[0].size / arr.length : 0;
  const heterogeneous = clusters.length >= 3 || (arr.length > 0 && topShare < 0.5);
  return {
    count: arr.length,
    clusters,
    clusterCount: clusters.length,
    topShare: Number(topShare.toFixed(3)),
    heterogeneous,
    sSingles,
    advice: heterogeneous
      ? '今日清单为异质事件：禁止套用统一透镜或统一主线；先按簇分别判定，S 级事件单独提出做单条解读，不得并入整体结论。'
      : '今日清单相对同质：仍禁止跨 S 级统一透镜；S 级单独处理，其余可按簇给条件化观察。',
    note: '分簇为确定性键（事件类别×主体×动作×境内外），是 topic modeling 的轻量代理，不等于语义聚类。'
  };
}

/** 汇总注入块（C′）：只给台账与禁令，不替模型下结论 */
function summaryBlock(clusterResult) {
  const c = clusterResult || {};
  if (!c.count) return '';
  return [
    '【今日事件分簇（系统确定性分簇，禁止扩写）】',
    '- 新闻 ' + c.count + ' 条 · 簇 ' + c.clusterCount + ' 个 · 最大簇占比 ' + c.topShare +
      ' · 异质=' + (c.heterogeneous ? '是' : '否') + ' · S 级单独条目 ' + (c.sSingles || []).length + ' 条',
    ...(c.clusters || []).slice(0, 6).map(x => '  · ' + x.key + '：' + x.size + ' 条，级别分布 ' + JSON.stringify(x.levels)),
    '- ' + (c.advice || ''),
    '- 硬约束：不得把不同簇的事件拼成一条因果主线；不得对异质清单给统一「影响判断」；S 级不得被整体结论覆盖。'
  ].join('\n');
}

/* ==================== 命中率日志 / 阈值敏感性（修正 2 / 修正 4） ==================== */

const HIT_LOG = { samples: 0, dimHits: {}, levels: {}, anchorWeak: 0, notAdmitted: 0, overRefusalGuard: 0 };

function noteHitRates(dims) {
  HIT_LOG.samples++;
  for (const [k, v] of Object.entries(dims || {})) if (v) HIT_LOG.dimHits[k] = (HIT_LOG.dimHits[k] || 0) + 1;
}
function noteRoute(r) {
  HIT_LOG.levels[r.level] = (HIT_LOG.levels[r.level] || 0) + 1;
  if (r.qualify && r.qualify.anchorWeak) HIT_LOG.anchorWeak++;
  if (r.qualify && !r.qualify.admitted) HIT_LOG.notAdmitted++;
  if (r.qualify && r.qualify.overRefusalGuard) HIT_LOG.overRefusalGuard++;
}

/** 阈值敏感性表：给定样本，算不同 sThreshold 下各级别分布（无校准数据也能看阈值影响） */
function sensitivity(items, options) {
  const arr = Array.isArray(items) ? items : [];
  const rows = [];
  for (const th of [2, 3, 4, 5, 6]) {
    const dist = { S: 0, A: 0, B: 0, C: 0 };
    for (const n of arr) {
      const r = route(n, { ...DEFAULTS, ...(options || {}), sThreshold: th, logHitRates: false });
      dist[r.level]++;
    }
    rows.push({ sThreshold: th, ...dist, sShare: arr.length ? Number((dist.S / arr.length).toFixed(3)) : 0 });
  }
  return { sampleSize: arr.length, rows, calibrated: false,
    note: '阈值敏感性只显示分级随阈值的变化，不构成效度证据；sThreshold 须由人工标注校准集确定。' };
}

/** 统一入口：单条完整判定（门禁 1+2+3 + 出处校验占位） */
function analyze(item, options) {
  const o = { ...DEFAULTS, ...(options || {}) };
  const r = route(item, o);
  if (o.logHitRates !== false) noteRoute(r);
  const L = lenses(r, item, o);
  return {
    level: r.level,
    basis: r.basis,
    score: r.score,
    max: r.max,
    qualify: r.qualify,
    dims: r.complexity.byDim,
    routeHint: r.routeHint,
    softSignal: r.softSignal,
    calibrated: r.calibrated,
    overridden: r.overridden,
    lenses: L.ledger,
    lensEnabledIds: L.enabledIds,
    lensBlock: L.block,
    veto: L.veto,
    standardNote: L.standardNote,
    caveats: CAVEATS,
    provenanceNote: PROVENANCE_NOTE
  };
}

function status(options) {
  const o = { ...DEFAULTS, ...(options || {}) };
  const n = HIT_LOG.samples || 1;
  return {
    ok: true,
    version: 'event-lenses-v1',
    options: { ...o, overrides: Object.keys(o.overrides || {}).length },
    dimCount: DIMS.length,
    lensCount: LENSES.length,
    dims: DIMS.map(d => ({ key: d.key, label: d.label })),
    lensNames: LENSES.map(l => ({ id: l.id, name: l.name })),
    hitRates: {
      samples: HIT_LOG.samples,
      byDim: Object.fromEntries(Object.entries(HIT_LOG.dimHits).map(([k, v]) => [k, Number((v / n).toFixed(3))])),
      levels: HIT_LOG.levels,
      anchorWeak: HIT_LOG.anchorWeak,
      notAdmitted: HIT_LOG.notAdmitted,
      overRefusalGuard: HIT_LOG.overRefusalGuard
    },
    calibration: { calibrated: false, sThreshold: o.sThreshold, aThreshold: o.aThreshold,
      note: '阈值未经人工标注校准：当前只作软信号、可配置、支持人工覆盖；须补命中率/漏检率与金标准回归集后再宣称效度。' },
    caveats: CAVEATS,
    standardNote: LENS_STANDARD_NOTE,
    provenanceNote: PROVENANCE_NOTE
  };
}

/** 评测脚本用：导出当前累计日志并清空（生产不调用，零写盘） */
function dumpHitLog() {
  const out = JSON.parse(JSON.stringify(HIT_LOG));
  HIT_LOG.samples = 0; HIT_LOG.dimHits = {}; HIT_LOG.levels = {};
  HIT_LOG.anchorWeak = 0; HIT_LOG.notAdmitted = 0; HIT_LOG.overRefusalGuard = 0;
  return out;
}

module.exports = {
  DEFAULTS, CAVEATS, LENS_STANDARD_NOTE, PROVENANCE_NOTE, DIMS, LENSES,
  qualify, complexity, route, lenses, lensBlock, extractClaims, verifyProvenance,
  clusterKey, cluster, summaryBlock, sensitivity, analyze, status, dumpHitLog
};

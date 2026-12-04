/* ============================================================
 * markdown-lite.js — 智能体回复的轻量 Markdown + 结构化可视化渲染（零依赖）
 *
 * 设计：转义优先（先 esc 再解析），所有内容都当作不可信文本处理，
 * 不执行任何 HTML；只输出有限的白名单标签，避免 XSS。
 *
 * 支持：
 *   - 标题 / 有序无序列表 / 加粗 / 行内代码 / 代码块 / 引用 /
 *     分隔线 / Markdown 表格 / 「依据：…」取证行 / 段落
 *   - 官方 Hermes 常见中文分段（一、二、三…）→ 语义小标题
 *   - 「判断/结论/受益侧/承压侧/风险…」→ 结构化提示卡
 *   - 缩进式伪表格（如 ex5/ex10/ex60、命中/未中）→ 真表格 + 条形图
 *   - renderStructured()：在原文上方生成「结构化速览」视觉卡片
 *
 * 不改变智能体原文、不注入 prompt，只做确定性的展示层解析。
 * 暴露：window.MarkdownLite = { render, renderStructured, analyze, esc }
 * ============================================================ */
(function (global) {
  'use strict';

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; });
  }

  /* 行内格式：先占位保护行内代码，再转义，再加粗，最后还原代码块 */
  function inline(raw) {
    var codes = [];
    var s = String(raw == null ? '' : raw);
    s = s.replace(/`([^`]+)`/g, function (_, c) {
      codes.push('<code class="md-code">' + esc(c) + '</code>');
      return '\u0001' + (codes.length - 1) + '\u0001';
    });
    s = esc(s);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong class="md-strong">$1</strong>');
    s = s.replace(/\u0001(\d+)\u0001/g, function (_, i) { return codes[+i] || ''; });
    return s;
  }

  var RE_H = /^(#{1,4})\s+(.*)$/;
  var RE_CN_H = /^\s*([一二三四五六七八九十百]+|[（(][一二三四五六七八九十]+[）)])\s*[、.．]?\s*(.+)$/;
  var RE_UL = /^\s*[-*•]\s+(.*)$/;
  var RE_OL = /^\s*\d+[.)、]\s*(.*)$/;
  var RE_QUOTE = /^\s*>\s?(.*)$/;
  var RE_HR = /^\s*(---+|\*\*\*+|___+)\s*$/;
  var RE_FENCE = /^\s*```/;
  var RE_BASIS = /^\s*(依据|数据来源|来源|取证)[:：]/;
  var RE_CALLOUT = /^\s*(判断|结论|口径先说清楚|口径|说明|受益侧|承压侧|风险|需要留意|注意|建议|免责声明)[:：]\s*(.*)$/;
  var RE_TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

  function isTableRow(l) { return /\s\|/.test(l) || /^\s*\|/.test(l); }
  function cells(l) {
    var t = l.trim().replace(/^\|/, '').replace(/\|$/, '');
    return t.split('|').map(function (c) { return c.trim(); });
  }
  function numClass(v) {
    var m = /^\s*([+-]?\d+(?:\.\d+)?)\s*%?\s*$/.exec(String(v == null ? '' : v));
    if (!m) return '';
    var n = parseFloat(m[1]);
    return n > 0 ? 'md-up' : n < 0 ? 'md-down' : '';
  }
  function tableHtml(t) {
    var th = t.head.map(function (c) { return '<th>' + inline(c) + '</th>'; }).join('');
    var tb = t.body.map(function (r) {
      return '<tr>' + r.map(function (c) {
        return '<td class="md-cell' + (numClass(c) ? ' ' + numClass(c) : '') + '">' + inline(c) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<div class="md-tablewrap"><table class="md-table"><thead><tr>' + th + '</tr></thead><tbody>' + tb + '</tbody></table></div>';
  }

  /* ---------- 官方 Hermes 常见的缩进式伪表格 ---------- */
  function isPseudoRow(l) {
    if (!/^\s{2,}\S/.test(l)) return false;
    if (RE_UL.test(l) || RE_OL.test(l) || RE_QUOTE.test(l) || RE_H.test(l) || RE_HR.test(l)) return false;
    return l.trim().split(/\s{2,}/).length >= 2;
  }
  var KEY_COL = /^(ex\d+|成交额|广度|拥挤度|沪指|深成|创业板|上涨家数占比|炸板率|最高板|量能|成交)$/;
  var STATUS_COL = /^(偏强|偏弱|需等待确认|中性|命中|未中|pending)$/;
  function inferColumn(tok) {
    var s = String(tok || '').trim();
    var m = /^([^\s]+)\s+(.+)$/.exec(s);
    if (m && KEY_COL.test(m[1])) return m[1];
    if (STATUS_COL.test(s)) return /^(命中|未中|pending)$/.test(s) ? '判定' : '方向';
    if (m) return m[1];
    return null;
  }
  function tokenValue(tok, col) {
    var s = String(tok || '').trim();
    if (col === '方向' || col === '判定') return s;
    var m = /^([^\s]+)\s+(.+)$/.exec(s);
    return m ? m[2].trim() : s;
  }
  function parsePseudo(rows) {
    var parsed = rows.map(function (l) { return l.trim().split(/\s{2,}/); });
    var columns = [];
    parsed.forEach(function (toks) {
      toks.forEach(function (tok, ci) {
        if (ci === 0) return;
        var col = inferColumn(tok) || ('值' + ci);
        if (columns.indexOf(col) < 0) columns.push(col);
      });
    });
    var body = parsed.map(function (toks) {
      var obj = {};
      toks.forEach(function (tok, ci) {
        if (ci === 0) return;
        var col = inferColumn(tok) || ('值' + ci);
        obj[col] = tokenValue(tok, col);
      });
      return [toks[0] || ''].concat(columns.map(function (k) { return obj[k] == null ? '' : obj[k]; }));
    });
    return { head: ['项目'].concat(columns), body: body, source: 'pseudo' };
  }

  /* ---------- 表格收集（供可视化使用） ---------- */
  function collectTables(text) {
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var tables = [], i = 0, pseudo = [];
    function flushPseudo() {
      if (pseudo.length >= 2) tables.push(parsePseudo(pseudo));
      pseudo = [];
    }
    while (i < lines.length) {
      var l = lines[i];
      if (isTableRow(l) && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1])) {
        flushPseudo();
        var head = cells(l); i += 2;
        var body = [];
        while (i < lines.length && isTableRow(lines[i]) && lines[i].trim()) { body.push(cells(lines[i])); i++; }
        tables.push({ head: head, body: body, source: 'markdown' });
        continue;
      }
      if (isPseudoRow(l)) { pseudo.push(l); i++; continue; }
      flushPseudo(); i++;
    }
    flushPseudo();
    return tables;
  }

  /* ---------- 结构化分析（只读原文，不改写原文） ---------- */
  function firstMatch(re, s) { var m = re.exec(s); return m ? m[1] : ''; }
  function parseNum(v) {
    var m = /^\s*([+-]?\d+(?:\.\d+)?)/.exec(String(v == null ? '' : v));
    return m ? parseFloat(m[1]) : null;
  }
  function fmtNum(n) {
    var r = Math.round(n * 10) / 10;
    return (r > 0 ? '+' : '') + r;
  }
  // 官方 Hermes 常把判断写成 "- **判断：…**"：分析时剥掉列表符与加粗壳，原文渲染不变。
  function stripPrefix(l) {
    return String(l == null ? '' : l)
      .replace(/^\s*[-*•]\s+/, '')
      .replace(/^\s*\*\*/, '')
      .replace(/\*\*\s*$/, '');
  }
  function detectSentiment(s, headline) {
    // 显式判断句权重更高：避免长文里的风险/证伪讨论盖过「判断：偏正面」主结论。
    var focus = headline ? String(headline).repeat(3) + '\n' + String(s) : String(s);
    var pos = (focus.match(/偏正面|偏强|利好|受益|正面|条件性正面/g) || []).length;
    // 只把方向性措辞计入倾向；「未中/回吐/证伪」属于取证与风险说明，不代表主结论方向。
    var neg = (focus.match(/偏谨慎|偏弱|承压|偏负面|利空/g) || []).length;
    if (pos > neg) return { label: '偏正面', tone: 'up', score: Math.min(88, 55 + Math.min(pos - neg, 5) * 7) };
    if (neg > pos) return { label: '偏谨慎', tone: 'down', score: Math.max(12, 45 - Math.min(neg - pos, 5) * 7) };
    return { label: '中性', tone: 'flat', score: 50 };
  }
  function analyze(text) {
    var raw = String(text == null ? '' : text);
    var s = raw.split('\n').map(stripPrefix).join('\n');
    var kpis = [], m, seen = {};
    function addKpi(label, value, unit, tone) {
      if (seen[label]) return;
      seen[label] = 1;
      kpis.push({ label: label, value: value, unit: unit, tone: tone || '' });
    }
    if ((m = /共\s*(\d+)\s*条/.exec(s))) addKpi('记录数', m[1], '条');
    if ((m = /命中率\s*([+-]?\d+(?:\.\d+)?)\s*%/.exec(s))) {
      var rate = parseFloat(m[1]);
      addKpi('命中率', m[1], '%', rate >= 60 ? 'up' : rate < 40 ? 'down' : 'flat');
    }
    if ((m = /命中\s*(\d+)\s*条[、,，]\s*未中\s*(\d+)\s*条/.exec(s))) addKpi('命中 / 未中', m[1] + ' / ' + m[2], '');
    var pctRe = /(上涨家数占比|炸板率|拥挤度|广度|沪指|深成)\s*([+-]?\d+(?:\.\d+)?)\s*%/g;
    while ((m = pctRe.exec(s)) && kpis.length < 5) {
      addKpi(m[1], m[2], '%', m[2][0] === '-' ? 'down' : 'up');
    }
    var headline = firstMatch(/^\s*(?:判断|结论)[:：]\s*(.+)$/m, s);
    if (!headline) {
      var flat = s.replace(/\s+/g, ' ').trim();
      var hm = /^(.{0,110}?[。！？!?])/.exec(flat);
      headline = hm ? hm[1] : flat.slice(0, 90);
    }
    var hitRate = null;
    kpis.forEach(function (k) { if (k.label === '命中率') hitRate = parseFloat(k.value); });
    var hasStance = /^\s*(?:判断|结论|性质判断)[:：]/m.test(s) ||
      /偏正面|偏谨慎|偏强|偏弱|利好|利空|承压|受益/.test(headline);
    var sentiment = hasStance ? detectSentiment(s, headline) : {
      label: '数据概览', tone: 'flat',
      score: hitRate == null ? 50 : Math.max(0, Math.min(100, Math.round(hitRate)))
    };
    var caveats = [];
    var cre = /^\s*(口径先说清楚|口径|说明|两点说明|需要留意|注意|免责声明)[:：]?\s*(.+)$/gm;
    while ((m = cre.exec(s)) && caveats.length < 3) caveats.push(m[2].trim());
    if (/不构成(?:任何)?买卖建议/.test(s) && !caveats.length) caveats.push('以上为数据梳理与口径解读，不构成任何买卖建议。');

    var bars = [];
    collectTables(s).forEach(function (t) {
      var idx = -1, key = '';
      for (var i = 1; i < t.head.length; i++) {
        if (/^(ex5|ex10|ex60|沪指|深成|命中率|广度|拥挤度)$/.test(t.head[i])) { idx = i; key = t.head[i]; break; }
      }
      if (idx < 0) return;
      var rows = t.body.slice(0, 6).map(function (r) {
        return { label: r[0] || '—', value: parseNum(r[idx]) };
      }).filter(function (r) { return r.value != null; });
      if (rows.length >= 2) bars.push({ title: key, rows: rows });
    });
    return {
      headline: headline,
      kpis: kpis.slice(0, 5),
      sentiment: sentiment,
      pros: firstMatch(/^\s*受益侧[:：]\s*(.+)$/m, s),
      cons: firstMatch(/^\s*承压侧[:：]\s*(.+)$/m, s),
      caveats: caveats,
      bars: bars.slice(0, 2)
    };
  }

  function calloutTone(label, body) {
    if (/^(判断|结论)$/.test(label)) return detectSentiment(body).tone;
    if (/受益侧/.test(label)) return 'up';
    if (/承压侧|风险|需要留意|注意/.test(label)) return 'down';
    if (/口径|说明|建议/.test(label)) return 'warn';
    return 'info';
  }
  function visualHtml(a) {
    var out = [];
    out.push('<div class="md-vis-head"><span class="md-vis-tag">结构化速览</span>' +
      '<span class="md-vis-note">由回复内容自动生成 · 原文不变</span></div>');
    if (a.headline) out.push('<div class="md-vis-lead">' + inline(a.headline) + '</div>');
    if (a.kpis.length) {
      out.push('<div class="md-vis-kpis">' + a.kpis.map(function (k) {
        return '<div class="md-vis-kpi"><span class="k">' + esc(k.label) + '</span>' +
          '<span class="v ' + (k.tone || '') + '">' + esc(k.value) + '</span>' +
          (k.unit ? '<span class="u">' + esc(k.unit) + '</span>' : '') + '</div>';
      }).join('') + '</div>');
    }
    out.push('<div class="md-vis-gauge"><span class="md-vis-gauge-label">倾向 · ' + esc(a.sentiment.label) + '</span>' +
      '<span class="md-vis-gauge-track"><span class="md-vis-gauge-fill ' + a.sentiment.tone + '" style="width:' + a.sentiment.score + '%"></span></span>' +
      '<span class="md-vis-gauge-score">' + a.sentiment.score + '</span></div>');
    if (a.pros || a.cons) {
      out.push('<div class="md-vis-cols">' +
        '<div class="md-vis-col up"><b>受益 / 正面</b><span>' + (a.pros ? inline(a.pros) : '—') + '</span></div>' +
        '<div class="md-vis-col down"><b>承压 / 风险</b><span>' + (a.cons ? inline(a.cons) : '—') + '</span></div></div>');
    }
    a.bars.forEach(function (b) {
      var max = Math.max.apply(null, b.rows.map(function (r) { return Math.abs(r.value); })) || 1;
      out.push('<div class="md-vis-bars"><div class="md-vis-sub">' + esc(b.title) + ' 对比</div>' +
        b.rows.map(function (r) {
          var w = Math.max(3, Math.round(Math.abs(r.value) / max * 100));
          var tone = r.value > 0 ? 'up' : r.value < 0 ? 'down' : 'flat';
          return '<div class="md-vis-bar-row"><span class="md-vis-bar-label">' + esc(r.label) + '</span>' +
            '<span class="md-vis-bar-track"><span class="md-vis-bar-fill ' + tone + '" style="width:' + w + '%"></span></span>' +
            '<span class="md-vis-bar-val ' + tone + '">' + esc(fmtNum(r.value)) + '</span></div>';
        }).join('') + '</div>');
    });
    if (a.caveats.length) {
      out.push('<div class="md-vis-caveats">' + a.caveats.map(function (c) {
        return '<div class="md-vis-caveat">' + inline(c) + '</div>';
      }).join('') + '</div>');
    }
    return '<div class="md-vis">' + out.join('') + '</div>';
  }

  /* ---------- 主渲染 ---------- */
  function render(text) {
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var out = [], i = 0;

    function flushPara(buf) {
      if (!buf.length) return;
      out.push('<p class="md-p">' + inline(buf.join(' ')) + '</p>');
      buf.length = 0;
    }
    function flushList(buf, type) {
      if (!buf.length) return;
      out.push('<' + type + ' class="md-list">' +
        buf.map(function (x) { return '<li>' + x + '</li>'; }).join('') +
        '</' + type + '>');
      buf.length = 0;
    }

    var para = [], list = [], listType = null, quote = [];

    function flushAll() {
      flushPara(para);
      flushList(list, listType || 'ul');
      listType = null;
      if (quote.length) {
        out.push('<blockquote class="md-quote">' + inline(quote.join(' ')) + '</blockquote>');
        quote.length = 0;
      }
    }

    while (i < lines.length) {
      var l = lines[i];

      if (RE_FENCE.test(l)) {
        flushAll();
        var lang = l.replace(/^\s*```/, '').trim();
        var buf = [];
        i++;
        while (i < lines.length && !RE_FENCE.test(lines[i])) { buf.push(lines[i]); i++; }
        if (i < lines.length) i++;
        out.push('<div class="md-prewrap"><pre class="md-pre"><code>' + esc(buf.join('\n')) + '</code></pre></div>');
        continue;
      }

      if (isTableRow(l) && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1])) {
        flushAll();
        var head = cells(l); i += 2;
        var rows = [];
        while (i < lines.length && isTableRow(lines[i]) && lines[i].trim()) { rows.push(cells(lines[i])); i++; }
        out.push(tableHtml({ head: head, body: rows }));
        continue;
      }

      var m;
      if (RE_HR.test(l)) { flushAll(); out.push('<hr class="md-hr">'); i++; continue; }
      if ((m = RE_H.exec(l))) {
        flushAll();
        var lv = Math.min(4, m[1].length + 1);
        out.push('<h' + lv + ' class="md-h md-h' + lv + '">' + inline(m[2]) + '</h' + lv + '>');
        i++; continue;
      }
      // 官方 Hermes 常见的「一、二、三」中文分段 → 语义小标题
      if ((m = RE_CN_H.exec(l))) {
        flushAll();
        out.push('<h3 class="md-h md-h3 md-cn"><span class="md-cn-no">' + esc(m[1]) + '</span>' + inline(m[2]) + '</h3>');
        i++; continue;
      }
      if (RE_BASIS.test(l)) {
        flushAll();
        out.push('<div class="md-basis"><span class="md-basis-tag">依据</span>' +
          inline(l.replace(RE_BASIS, '')) + '</div>');
        i++; continue;
      }
      // 判断 / 受益侧 / 承压侧 / 风险等标签 → 结构化提示卡
      // 兼容 "- **判断：…**" 这类官方常见加粗列表写法
      var calloutLine = stripPrefix(l);
      if ((m = RE_CALLOUT.exec(calloutLine))) {
        flushAll();
        var label = m[1], body = m[2].replace(/\*\*\s*$/, '');
        out.push('<div class="md-callout ' + calloutTone(label, body) + '"><span class="md-callout-tag">' +
          esc(label) + '</span>' + inline(body) + '</div>');
        i++; continue;
      }
      if ((m = RE_QUOTE.exec(l))) {
        flushPara(para); flushList(list, listType || 'ul'); listType = null;
        quote.push(m[1]); i++; continue;
      }
      if (quote.length) {
        out.push('<blockquote class="md-quote">' + inline(quote.join(' ')) + '</blockquote>');
        quote.length = 0;
      }
      var ul = RE_UL.exec(l), ol = RE_OL.exec(l);
      if (ul || ol) {
        flushPara(para);
        var t = ol ? 'ol' : 'ul';
        if (listType && listType !== t) { flushList(list, listType); }
        listType = t;
        list.push(inline((ul || ol)[1]));
        i++; continue;
      }
      if (list.length) { flushList(list, listType || 'ul'); listType = null; }

      // 缩进式伪表格 → 真表格（官方 Hermes 输出个股/板块数据的常见形态）
      if (isPseudoRow(l)) {
        flushAll();
        var pseudo = [];
        while (i < lines.length && isPseudoRow(lines[i])) { pseudo.push(lines[i]); i++; }
        out.push(tableHtml(parsePseudo(pseudo)));
        continue;
      }
      if (!l.trim()) { flushPara(para); i++; continue; }
      para.push(l.trim());
      i++;
    }
    flushAll();
    return out.join('');
  }

  function renderStructured(text) {
    var s = String(text == null ? '' : text);
    if (!s.trim()) return '';
    var a = analyze(s);
    var hasVisual = a.kpis.length || a.bars.length || a.sentiment || a.pros || a.cons;
    return (s.length >= 70 && hasVisual ? visualHtml(a) : '') + render(s);
  }

  global.MarkdownLite = { render: render, renderStructured: renderStructured, analyze: analyze, esc: esc };
})(window);

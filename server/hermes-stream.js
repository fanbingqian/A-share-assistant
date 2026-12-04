'use strict';
/**
 * hermes-stream.js — 官方 Hermes 全能力流式适配器
 *
 * 与 hermes.js / 8765 桥接的区别：
 *   8765 桥接把 messages 转成纯文本走 --oneshot -Q，砍掉了 function calling，
 *   智能体只能用注入的快照回答。本模块直接调 WSL 官方 Hermes CLI 的
 *   --format stream-json 会话模式：web/browser/terminal/file/skills/memory/
 *   delegation + MCP market_modules 全部原生可用，项目数据只是它的工具之一。
 *
 * 事件映射（Hermes JSONL → 前端 SSE）：
 *   system/init          → (内部，记录 session_id)
 *   thinking             → thinking
 *   tool_use             → tool.started
 *   tool_result          → tool.completed
 *   text                 → delta
 *   result               → done + 统计
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const DISTRO = String(process.env.HERMES_WSL_DISTRO || 'Ubuntu');
const BIN_OVERRIDE = String(process.env.HERMES_BIN || '').trim();
// 官方原生工作流：技能由 Hermes 自己按需加载（skill_view），这里不预加载、不干预。
const SKILLS = String(process.env.HERMES_SKILLS === undefined ? '' : process.env.HERMES_SKILLS).trim();
const TIMEOUT_MS = Number(process.env.HERMES_STREAM_TIMEOUT_MS || 180000);
const TMP_DIR = path.join(os.tmpdir(), 'gmm-hermes-stream');
fs.mkdirSync(TMP_DIR, { recursive: true });

let resolvedBin = BIN_OVERRIDE;
function hermesBin() {
  if (resolvedBin) return resolvedBin;
  const r = spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'sh', '-c', 'printf %s "$HOME"'], {
    encoding: 'utf8', windowsHide: true, timeout: 15000
  });
  const home = String(r.stdout || '').trim();
  if (r.status === 0 && home.startsWith('/')) {
    resolvedBin = home + '/.hermes/hermes-agent/.hermes/bin/hermes';
    return resolvedBin;
  }
  throw new Error('无法解析 WSL home，请设置 HERMES_BIN');
}
function toWslPath(winPath) {
  const p = path.resolve(winPath).replace(/\\/g, '/');
  const m = /^([A-Za-z]):\/(.*)$/.exec(p);
  return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2] : p;
}
function safeSession(name) {
  return String(name || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || ('hermes-' + Date.now().toString(36));
}

/**
 * 运行一次 Hermes 全能力会话。
 * @param {object} opts
 *   query      必填，完整任务 prompt（含纪律 + 证据块 + 输出骨架）
 *   session    可选，具名会话；续聊传同名或 session_id
 *   skills     可选，覆盖默认预加载技能（逗号分隔或空串禁用）
 *   emit       (event, data) => void
 *   onSession  (sessionId) => void
 * @returns {Promise<{ok, text, sessionId, tools, elapsedMs, error}>}
 */
function run(opts = {}) {
  return new Promise((resolve) => {
    const query = String(opts.query || '').trim();
    if (!query) return resolve({ ok: false, error: 'query 为空' });
    const emit = typeof opts.emit === 'function' ? opts.emit : () => {};
    const session = safeSession(opts.session);
    const skills = opts.skills === undefined ? SKILLS : String(opts.skills).trim();

    let bin;
    try { bin = hermesBin(); }
    catch (e) { return resolve({ ok: false, error: e.message }); }

    const id = 'q-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const file = path.join(TMP_DIR, id + '.txt');
    fs.writeFileSync(file, query, { encoding: 'utf8' }); // 无 BOM

    // stream-json 走 gateway 路径：不能用 --no-restore-cwd / --in（与会话策略冲突）
    // --source cli：让会话作为正规 CLI 会话进入官方主会话库（否则 gateway 隔离、
    // sessions list 看不到）。会话续接用 --continue <名字>，官方原生按名续接。
    const args = [
      '-d', DISTRO, '--exec', bin,
      'chat', '--query-file', toWslPath(file),
      '--continue', session, '--create-if-missing', '--source', 'cli',
      '-Q', '--format', 'stream-json'
    ];
    if (skills) args.push('-s', skills);

    let child;
    try {
      child = spawn('wsl.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      try { fs.unlinkSync(file); } catch (_) {}
      return resolve({ ok: false, error: 'wsl.exe 启动失败: ' + e.message });
    }

    const started = Date.now();
    let done = false, buf = '', stderr = [], sessionId = '', text = '';
    const tools = [];
    const pending = new Map(); // tool_call_id -> { name, startedAt }

    const finish = (payload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { fs.unlinkSync(file); } catch (_) {}
      resolve(payload);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish({ ok: false, error: 'Hermes 流式调用超时(' + TIMEOUT_MS + 'ms)', sessionId, tools, text, elapsedMs: Date.now() - started });
    }, TIMEOUT_MS);

    const handleEvent = (ev) => {
      const t = ev && ev.type;
      if (t === 'system' && ev.subtype === 'init') {
        if (ev.session_id) sessionId = ev.session_id;
      } else if (t === 'thinking' || t === 'reasoning') {
        emit('thinking', { text: String(ev.text || ev.content || ''), phase: ev.phase || 'reasoning' });
      } else if (t === 'tool_use') {
        const name = String(ev.name || 'tool');
        const tid = String(ev.tool_call_id || '');
        const rec = { name, id: tid, at: Date.now(), args: ev.input || null, status: 'running' };
        tools.push(rec);
        if (tid) pending.set(tid, rec);
        // Hermes stream-json 不输出独立 thinking 事件；用工具决策作为可见推理节点
        emit('thinking', { text: '调用工具取证：' + name + (ev.input ? '（' + JSON.stringify(ev.input).slice(0, 160) + '）' : ''), phase: 'tool-decision' });
        emit('tool.started', { name, toolCallId: tid, args: ev.input || null, backend: 'hermes-official' });
      } else if (t === 'tool_result') {
        const tid = String(ev.tool_call_id || '');
        const rec = pending.get(tid) || tools[tools.length - 1];
        const out = String(ev.output == null ? '' : (typeof ev.output === 'string' ? ev.output : JSON.stringify(ev.output)));
        if (rec) { rec.status = ev.is_error ? 'error' : 'completed'; rec.resultSummary = out.slice(0, 300); rec.elapsedMs = rec.at ? Date.now() - rec.at : null; }
        emit('tool.completed', { name: String(ev.name || (rec && rec.name) || 'tool'), toolCallId: tid,
          status: ev.is_error ? 'error' : 'completed', resultSummary: out.slice(0, 300), backend: 'hermes-official' });
      } else if (t === 'text') {
        const chunk = String(ev.text || '');
        // 与 agent-loop 保持一致的 delta 语义：发累积全量文本，便于前端统一覆盖式渲染
        if (chunk) { text += chunk; emit('delta', { text: text }); }
      } else if (t === 'result') {
        if (ev.session_id) sessionId = ev.session_id;
        const finalText = String(ev.text || text || '');
        text = finalText;
        if (ev.error) {
          emit('error', { message: String(ev.error).slice(0, 500) });
          finish({ ok: false, error: String(ev.error).slice(0, 500), sessionId, tools, text,
            elapsedMs: ev.duration_ms || Date.now() - started, exitCode: ev.exit_code });
        } else {
          emit('done', { text: finalText, sessionId });
          finish({ ok: true, text: finalText, sessionId, tools,
            elapsedMs: ev.duration_ms || Date.now() - started,
            tokens: ev.tokens || null, exitCode: ev.exit_code });
        }
      }
    };

    const pump = (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line || !line.startsWith('{')) continue;
        try { handleEvent(JSON.parse(line)); } catch (_) {}
      }
    };
    child.stdout.on('data', pump);
    child.stderr.on('data', d => stderr.push(d.toString('utf8')));
    child.on('error', e => {
      finish({ ok: false, error: 'Hermes 进程错误: ' + e.message, sessionId, tools, text, elapsedMs: Date.now() - started });
    });
    child.on('close', code => {
      // 兜底：某些版本没有 result 行，用已收集文本收尾
      if (done) return;
      if (text) {
        emit('done', { text, sessionId });
        finish({ ok: true, text, sessionId, tools, elapsedMs: Date.now() - started, exitCode: code });
      } else {
        const err = Buffer.concat(stderr.map(s => Buffer.from(s))).toString('utf8').trim();
        finish({ ok: false, error: 'Hermes 退出码 ' + code + ': ' + (err || '无输出').slice(0, 500),
          sessionId, tools, text, elapsedMs: Date.now() - started, exitCode: code });
      }
    });
  });
}

module.exports = { run, safeSession };

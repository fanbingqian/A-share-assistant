#!/usr/bin/env node
'use strict';
/**
 * scan-secrets.js — 上传前敏感信息自检
 *
 * 只扫描 git 已跟踪文件（git ls-files），避免把本地 data/ 里的运行密钥误报。
 * 发现真实密钥时以退出码 1 结束，可直接作为 pre-commit / CI 检查。
 *
 * 用法：
 *   node scripts/scan-secrets.js
 *   npm run security:scan
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const ALLOWLIST_FILE = path.join(__dirname, 'scan-secrets.allowlist.json');

// 已知公开常量（第三方公开 API 的固定参数、示例值等），不算泄露
const DEFAULT_ALLOW = [
  '7eea3edcaed734bea9cbfc24409ed989' // 东方财富 push2ex 公开 ut 参数
];

const RULES = [
  { name: 'DeepSeek/OpenAI 密钥', re: /sk-[A-Za-z0-9_-]{20,}/g },
  { name: 'GitHub Token', re: /\bghp_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: '私钥文件头', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
  { name: 'Bearer Token', re: /Bearer\s+[A-Za-z0-9._~+/-]{30,}={0,2}/g },
  { name: '硬编码密码', re: /\b(?:password|passwd|pwd)\s*[:=]\s*['"][^'"{}\s]{6,}['"]/gi }
];

const TEXT_RE = /\.(?:js|mjs|cjs|ts|tsx|json|jsonl|md|txt|html|htm|css|sh|bash|py|ps1|bat|vbs|xml|ya?ml|env|example)$/i;

function trackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    return out.split('\0').filter(Boolean);
  } catch (e) {
    console.error('[scan] 无法读取 git 跟踪文件：' + e.message);
    process.exit(2);
  }
}

function main() {
  let allow = DEFAULT_ALLOW;
  if (fs.existsSync(ALLOWLIST_FILE)) {
    try { allow = allow.concat(JSON.parse(fs.readFileSync(ALLOWLIST_FILE, 'utf8')).allow || []); }
    catch (e) { console.error('[scan] allowlist 解析失败：' + e.message); process.exit(2); }
  }
  const allowSet = new Set(allow.map(x => String(x)));
  const files = trackedFiles().filter(f => TEXT_RE.test(f));
  const findings = [];
  let scanned = 0;

  for (const rel of files) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    let text;
    try { text = fs.readFileSync(full, 'utf8'); } catch (_) { continue; }
    scanned++;
    const lines = text.split('\n');
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      lines.forEach((line, i) => {
        rule.re.lastIndex = 0;
        let m;
        while ((m = rule.re.exec(line)) !== null) {
          const hit = m[0];
          if (allowSet.has(hit)) continue;
          // config.example.json / 模板里的空值或占位符不算
          if (/^(?:sk-REDACTED|sk-你的|YOUR_|CHANGE_ME|<[^>]+>)$/i.test(hit)) continue;
          findings.push({ file: rel, line: i + 1, rule: rule.name, hit: hit.slice(0, 12) + '…' });
        }
      });
    }
  }

  console.log('[scan] 已扫描 ' + scanned + ' 个已跟踪文本文件');
  if (!findings.length) {
    console.log('[scan] ✓ 未发现明文密钥/密码');
    return;
  }
  console.error('[scan] ✗ 发现 ' + findings.length + ' 处疑似敏感信息：');
  for (const f of findings.slice(0, 50)) {
    console.error('  ' + f.file + ':' + f.line + '  [' + f.rule + ']  ' + f.hit);
  }
  if (findings.length > 50) console.error('  … 另有 ' + (findings.length - 50) + ' 处');
  process.exit(1);
}

main();

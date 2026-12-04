#!/usr/bin/env node
'use strict';
/**
 * build-installer.js — 生成 Windows NSIS 安装包（内嵌 Hermes Agent）
 *
 * 流程：
 *   1. 从源码复制一份「脱敏 app」到 dist/installer-build/app
 *      - 清空 data/config.json 的 apiKey，不携带任何运行缓存与持仓
 *   2. 复制 Hermes Agent 源码（不含 .git/.venv/缓存）到 dist/installer-build/hermes-agent
 *      - 安装时由 setup-wsl.sh 在 WSL 内做成离线 git 种子
 *   3. 生成 electron-builder 配置，构建 NSIS 安装包到 dist/installer/
 *
 * 用法：
 *   node scripts/build-installer.js
 *   HERMES_SOURCE="D:/hermes-agent-forAI-Hel2" node scripts/build-installer.js
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
// 每次构建用全新目录：避免清理旧目录时触发沙箱的批量删除保护，也避免旧残留混入新包
const STAMP = Date.now();
const BUILD = path.join(ROOT, 'dist', 'installer-build-' + STAMP);
const APP = path.join(BUILD, 'app');
const SEED = path.join(BUILD, 'hermes-agent');
const OUT = path.join(ROOT, 'dist', 'installer-' + STAMP);
const NODE_EXE = process.execPath;
const ELECTRON_BUILDER = process.env.ELECTRON_BUILDER ||
  'D:/WorkBuddy/tmp/installer-tools/node_modules/electron-builder/cli.js';
const HERMES_SOURCE = process.env.HERMES_SOURCE || 'D:/hermes-agent-forAI-Hel2';

function log(s) { console.log('[installer] ' + s); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {} }

const APP_DIRS = ['server', 'web', 'desktop', 'hermes-bridge', 'scripts', 'installer'];
const APP_FILES = ['package.json', 'app-icon.ico', 'app-icon.png', 'README.md',
  'config.example.json', 'SECURITY.md', 'LICENSE'];

function copyFiltered(src, dest, shouldSkip) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (shouldSkip(s, e.name)) continue;
    if (e.isDirectory()) copyFiltered(s, d, shouldSkip);
    else fs.copyFileSync(s, d);
  }
}

function prepareApp() {
  log('准备脱敏 app 目录…');
  rmrf(APP);
  fs.mkdirSync(APP, { recursive: true });
  // 诊断残留（wsl-*.txt / *.log / *.pid）含本机路径与 key 尾号，绝不进发行包
  const JUNK_RE = /^(?:wsl-.*\.txt|.*\.log|.*\.log\.\d+|.*\.pid|bridge\..*\.log|desktop-selftest\.json)$/i;
  for (const dir of APP_DIRS) {
    const s = path.join(ROOT, dir);
    if (fs.existsSync(s)) {
      copyFiltered(s, path.join(APP, dir), (p, name) =>
        name === '.git' || name === '__pycache__' || JUNK_RE.test(name));
    }
  }
  for (const f of APP_FILES) {
    const s = path.join(ROOT, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(APP, f));
  }

  // data/：只保留脱敏 config + 静态快照 + 说明
  const data = path.join(APP, 'data');
  fs.mkdirSync(data, { recursive: true });
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
  if (example.agent) example.agent.apiKey = '';
  example.agent = example.agent || {};
  example.agent._readme = '发行版已清空密钥。请在界面「设置 → 智能体」填入自己的 DeepSeek API Key。';
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify(example, null, 2) + '\n', 'utf8');
  const macro = path.join(ROOT, 'data', 'macro-expectations.json');
  if (fs.existsSync(macro)) fs.copyFileSync(macro, path.join(data, 'macro-expectations.json'));
  fs.writeFileSync(path.join(data, 'README.txt'), [
    '本目录为运行数据目录。发行版已清空 API Key、持仓、日历、日志与全部缓存。',
    '首次运行会自动生成缓存；请勿把含密钥的 config.json 分发给他人。',
    ''
  ].join('\r\n'), 'utf8');
  log('  app 目录就绪（' + countFiles(APP) + ' 个文件）');
}

function prepareSeed() {
  log('准备 Hermes Agent 离线种子…');
  if (!fs.existsSync(HERMES_SOURCE)) {
    log('  ! 找不到本地 Hermes 源码：' + HERMES_SOURCE + '；安装包将依赖官方在线安装');
    rmrf(SEED);
    return;
  }
  rmrf(SEED);
  copyFiltered(HERMES_SOURCE, SEED, (p, name) => {
    return name === '.git' || name === '.venv' || name === '__pycache__' ||
      name === '.pytest_cache' || name === 'node_modules' || /\.pyc$/.test(name);
  });
  log('  Hermes 种子就绪（' + countFiles(SEED) + ' 个文件）');
}

function countFiles(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countFiles(path.join(dir, e.name)); else n++;
  }
  return n;
}

function writeConfig() {
  const cfg = {
    appId: 'com.fanbingqian.ashareassistant',
    productName: 'A股助手',
    copyright: 'Copyright © 2026 fanbingqian',
    directories: {
      app: toPosix(path.relative(ROOT, APP)),
      output: toPosix(path.relative(ROOT, OUT)),
      buildResources: 'installer'
    },
    asar: false,
    files: ['**/*'],
    extraResources: [
      { from: toPosix(path.relative(ROOT, SEED)), to: 'hermes-agent', filter: ['**/*'] },
      { from: 'installer/setup.ps1', to: 'installer/setup.ps1' },
      { from: 'installer/setup-wsl.sh', to: 'installer/setup-wsl.sh' }
    ],
    win: { target: ['nsis'], icon: 'app-icon.ico' },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: true,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'A股助手',
      include: 'installer/nsis-hooks.nsh',
      artifactName: 'A股助手-Setup-${version}.${ext}',
      deleteAppDataOnUninstall: false
    },
    compression: 'maximum'
  };
  const file = path.join(BUILD, 'electron-builder.json');
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  return file;
}

function toPosix(p) { return p.replace(/\\/g, '/'); }

function main() {
  if (!fs.existsSync(ELECTRON_BUILDER)) {
    console.error('[installer] 找不到 electron-builder：' + ELECTRON_BUILDER);
    process.exit(1);
  }
  rmrf(OUT);
  fs.mkdirSync(OUT, { recursive: true });
  prepareApp();
  prepareSeed();
  const cfg = writeConfig();
  log('开始构建 NSIS 安装包（首次会下载 Electron 运行时，请耐心等待）…');
  try {
    execFileSync(NODE_EXE, [ELECTRON_BUILDER, '--config', cfg, '--win', 'nsis', '--x64'], {
      cwd: ROOT, stdio: 'inherit', env: process.env
    });
  } catch (e) {
    console.error('[installer] 构建失败：' + e.message);
    process.exit(1);
  }
  const files = fs.readdirSync(OUT).filter(f => /\.exe$/i.test(f));
  log('构建完成：' + files.map(f => path.join(OUT, f)).join(', '));
  log('请先运行 npm run security:scan 确认无泄露，再上传到 GitHub Release。');
}

main();

#!/usr/bin/env bash
# ============================================================
# A股助手 · WSL 侧环境检查与 Hermes Agent 安装
#
# 由 Windows 侧 setup.ps1 调用：
#   wsl.exe -d Ubuntu --exec bash <这个脚本的 WSL 路径> <安装目录的 WSL 路径> <key文件>
#
# 行为：
#   1. 检查 python3 / curl / git，缺失则提示（Ubuntu 通常自带）
#   2. 若 Hermes 已安装 → 只同步 DeepSeek key，跳过下载
#   3. 若未安装 → 优先用安装包内嵌的 hermes-agent 源码作为 git 源，
#      调用官方 install.sh（--non-interactive）完成 uv/Python/依赖安装；
#      内嵌源不可用时回退官方 GitHub 仓库。
#   4. 再次校验 hermes --version 并输出 KEY_OK=1 / HERMES_OK=1
# ============================================================
set -u

APP_WSL="${1:-}"
KEY_FILE="${2:-}"
HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
HERMES_BIN="$HERMES_HOME/hermes-agent/.hermes/bin/hermes"
SEED_DIR="$APP_WSL/resources/hermes-agent"
INSTALL_LOG="$HOME/.a-share-assistant-setup.log"

log() { printf '%s\n' "$*" | tee -a "$INSTALL_LOG" 2>/dev/null || printf '%s\n' "$*"; }
line() { log '────────────────────────────────────────'; }

line
log '=== A股助手 · Hermes Agent 环境检查 ==='
line

# ---- 0. 基础工具 ----
for t in python3 curl git; do
  if command -v "$t" >/dev/null 2>&1; then log "  ✓ $t 已就绪"; else log "  ✗ 缺少 $t，请先安装"; exit 1; fi
done

# ---- 1. 读取 key（只从 Windows 侧传入的临时文件读取，用后即删）----
DEEPSEEK_KEY=''
if [ -n "$KEY_FILE" ] && [ -f "$KEY_FILE" ]; then
  DEEPSEEK_KEY="$(tr -d '\r\n' < "$KEY_FILE")"
fi
if [ -z "$DEEPSEEK_KEY" ]; then
  log '  ! 未提供 DeepSeek API Key，Hermes 可安装但无法对话；稍后在界面填入即可。'
else
  log "  ✓ 已读取 DeepSeek Key（${#DEEPSEEK_KEY} 字符，内容不显示）"
fi

# ---- 2. 安装或复用 Hermes ----
line
if [ -x "$HERMES_BIN" ]; then
  log '  ✓ Hermes Agent 已安装：'
  "$HERMES_BIN" --version 2>/dev/null | head -1 | tee -a "$INSTALL_LOG"
else
  log '  未检测到 Hermes Agent，开始安装（官方脚本，可能耗时数分钟）…'

  # 把安装包内嵌的源码作为本地 git 源，避免再次从 GitHub 克隆整个仓库
  REPO_URL='https://github.com/NousResearch/hermes-agent.git'
  if [ -n "$APP_WSL" ] && [ -f "$SEED_DIR/cli.py" ]; then
    SEED_WORK="$HOME/.a-share-assistant/hermes-agent-seed"
    mkdir -p "$(dirname "$SEED_WORK")"
    rm -rf "$SEED_WORK"
    cp -a "$SEED_DIR" "$SEED_WORK"
    # 官方安装脚本按 git 仓库克隆；把内嵌源码做成本地 git 仓库即可离线提供源码
    ( cd "$SEED_WORK" && git init -q && git add -A && git -c user.email=local@a-share-assistant -c user.name='A-share assistant' commit -qm 'bundled hermes-agent seed' ) \
      >>"$INSTALL_LOG" 2>&1 || log '  ! 本地种子 git 初始化失败，将回退官方源'
    if [ -d "$SEED_WORK/.git" ]; then
      REPO_URL="$SEED_WORK"
      log '  ✓ 使用安装包内嵌的 Hermes Agent 源码（离线种子）'
    else
      log '  ! 内嵌源码不可用，回退官方 GitHub 源（需要联网）'
    fi
  else
    log '  ! 内嵌源码不可用，回退官方 GitHub 源（需要联网）'
  fi

  HERMES_REPO_URL="$REPO_URL" HERMES_INSTALL_CHANNEL=stable \
    bash -c 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive --skip-browser --skip-computer-use' \
    2>&1 | tee -a "$INSTALL_LOG"
fi

if [ ! -x "$HERMES_BIN" ]; then
  log '  ✗ Hermes Agent 安装失败，详见：' "$INSTALL_LOG"
  exit 2
fi
log 'HERMES_OK=1'

# ---- 3. 同步 DeepSeek 配置（.env 与 config.yaml 两处，缺一不可）----
if [ -n "$DEEPSEEK_KEY" ]; then
  line
  log '  同步 DeepSeek 配置…'
  python3 - "$HERMES_HOME" "$DEEPSEEK_KEY" <<'PY'
import sys, os, re
home, key = sys.argv[1], sys.argv[2]
os.makedirs(home, exist_ok=True)

p = os.path.join(home, '.env')
t = open(p, encoding='utf-8').read() if os.path.exists(p) else ''
if re.search(r'^DEEPSEEK_API_KEY=.*$', t, re.M):
    t = re.sub(r'^DEEPSEEK_API_KEY=.*$', 'DEEPSEEK_API_KEY=' + key, t, flags=re.M)
else:
    t += '\nDEEPSEEK_API_KEY=' + key + '\n'
for k, v in [('API_SERVER_ENABLED','true'),('API_SERVER_HOST','127.0.0.1'),('API_SERVER_PORT','8642')]:
    if re.search(r'^%s=.*$' % k, t, re.M):
        t = re.sub(r'^%s=.*$' % k, k + '=' + v, t, flags=re.M)
    else:
        t += '%s=%s\n' % (k, v)
open(p, 'w', encoding='utf-8').write(t)
os.chmod(p, 0o600)

p = os.path.join(home, 'config.yaml')
t = open(p, encoding='utf-8').read() if os.path.exists(p) else ''
if 'providers:' in t and re.search(r'(api_key: )sk-', t):
    t = re.sub(r'(api_key: )sk-[A-Za-z0-9]+', r'\1' + key, t, count=1)
else:
    t += '\nproviders:\n  deepseek:\n    api_key: %s\n    base_url: https://api.deepseek.com/v1\n    default_model: deepseek-chat\n' % key
t = re.sub(r'(default_model: )\S+', r'\1deepseek-chat', t, count=1)
if re.search(r'^  default: \S+', t, re.M):
    t = re.sub(r'^  default: \S+', '  default: deepseek-chat', t, count=1, flags=re.M)
if re.search(r'^  provider: \S+', t, re.M):
    t = re.sub(r'^  provider: \S+', '  provider: deepseek', t, count=1, flags=re.M)
open(p, 'w', encoding='utf-8').write(t)
print('  ✓ .env 与 config.yaml 已同步（key 内容不显示）')
PY
  log 'KEY_OK=1'
fi

# ---- 4. 自检（一次性，失败不影响安装）----
if [ -n "$DEEPSEEK_KEY" ]; then
  line
  log '  连通性自检（只回复：在线）…'
  printf '请只回复：在线\n' | "$HERMES_BIN" chat --query-file - --oneshot -Q --no-restore-cwd 2>&1 | head -6 | tee -a "$INSTALL_LOG"
fi
line
log '完成。若自检未通过，请在界面「设置 → 智能体」填入有效 Key 后重试。'

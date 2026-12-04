#!/usr/bin/env python3
# 把 market_modules MCP 服务注册到 Hermes config.yaml（幂等，自动备份）
# 路径由脚本自身位置推导；也可用第一个参数 / MCP_SCRIPT_WSL 环境变量覆盖。
import os
import re
import sys
import shutil
import datetime

_here = os.path.dirname(os.path.abspath(__file__))
_script_win = os.path.join(_here, 'mcp-market-modules.js')
_drive, _rest = os.path.splitdrive(_script_win)
if _drive:
    _default = '/mnt/' + _drive.rstrip(':\\/').lower() + '/' + _rest.replace('\\', '/').lstrip('/')
else:
    _default = _script_win.replace('\\', '/')
script = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get('MCP_SCRIPT_WSL') or _default)

path = os.path.expanduser(os.environ.get('HERMES_CONFIG', '~/.hermes/config.yaml'))
if not os.path.exists(path):
    raise SystemExit('找不到 Hermes 配置：' + path)

with open(path, 'r', encoding='utf-8') as f:
    text = f.read()

entry = (
    '  market_modules:\n'
    '    command: "node"\n'
    '    args: ["' + script + '"]\n'
    '    timeout: 30\n'
    '    connect_timeout: 30\n'
)

m = re.search(r'^mcp_servers\s*:\s*$', text, re.M)
if m and 'market_modules:' in text:
    print('SKIP: market_modules already registered')
else:
    backup = path + '.bak-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    shutil.copy2(path, backup)
    if m:
        # 插入到 mcp_servers 块的首个子项之前
        head = text[:m.end()]
        tail = text[m.end():]
        text = head + '\n' + entry + tail.lstrip('\n')
    else:
        text = text.rstrip('\n') + '\n\n# Added by A股助手 P3: module perception MCP\nmcp_servers:\n' + entry
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)
    print('OK: registered market_modules at ' + script + ', backup=' + backup)

print(open(path, encoding='utf-8').read()[-420:])

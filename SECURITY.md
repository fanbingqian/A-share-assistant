# 安全与隐私说明

本项目是公开仓库（<https://github.com/fanbingqian/A-share-assistant>）。请勿把任何个人凭据提交进来。

## 敏感信息存放位置

| 信息 | 存放位置 | 是否入库 |
| --- | --- | --- |
| DeepSeek API Key | `data/config.json` → `agent.apiKey` | 否（`.gitignore` 已排除 `/data/*`） |
| Hermes 的 `.env` / `config.yaml` | WSL `~/.hermes/` | 否（在 WSL 用户目录，不在仓库） |
| 个人持仓、日历、日志、行情缓存 | `data/` | 否 |
| 配置模板 | `config.example.json` | 是，但 `apiKey` 为空 |

## 上传前自检

```bash
npm run security:scan
```

扫描范围覆盖所有 `git ls-files` 中的文本文件，检测：`sk-` 密钥、GitHub Token、AWS Access Key、私钥头、Bearer Token、硬编码密码。已知的第三方公开常量放在 `scripts/scan-secrets.allowlist.json`。

发布发行包时先运行 `npm run prepare:portable`：它会从构建产物复制一份，递归替换明文 key，清空 `data/` 到最小文件集，再复查一遍，不允许残留。

## 如果不小心提交了密钥

1. 立刻到对应服务商吊销/轮换该密钥（这是第一步，不要先删文件）。
2. 本地改配置后运行 `npm run security:scan` 确认工作树干净。
3. 用 `git filter-repo` 或 GitHub 的 Secret scanning 清理历史，再强推。

## 报告安全问题

请通过 GitHub Issues 或仓库所有者私信反馈，不要在公开 issue 里贴出真实密钥。

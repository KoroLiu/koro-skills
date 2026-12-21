# koro-skills · 个人 AI 编程助手 Skill 与插件总仓

集中维护自用、原创、跨平台（Claude Code / Antigravity / Codex）的 Skill 与插件。第三方开源技能（如 `superpowers`、`ui-ux-pro-max`、`remotion-*`）不抄副本进本仓，统一由各自上游安装维护。

## 仓内清单

| 名称 | 类型 | 目录 | 作用 |
|---|---|---|---|
| **rule-keeper** (`1.0.0`) | Antigravity 插件（Hook） | `plugins/rule-keeper/` | 开场提示项目必读文件、写方案前再提示一次、压缩前提醒存进度 |

已归档，不再同步到本机：
- `archive/change-rules/`：改规矩流程 skill 和提醒钩子。要点已经写进各助手自己的全局规矩，不再需要单独一套流程。
- `archive/pair-agent/`：早期跨引擎 CLI 互调脚本，按需跨模型审查改用原生 `codex review`。

## 本机同步与安装

需要 Node.js（零第三方依赖）。

### 一键同步到本机 Antigravity 与共用 Skill 目录

将 `plugins/rule-keeper` 安装到 `~/.gemini/config/plugins/rule-keeper`，并将 `skills/*` 复制为实体目录到 `~/.claude/skills/`（避免嵌套 Junction 导致 Antigravity 跳过；`~/.agents/skills` 联接到 `~/.claude/skills` 时两边共用这一份）：

```bash
# 预览将同步的路径
node scripts/sync-local.mjs --dry-run

# 执行同步
node scripts/sync-local.mjs

# 只比对本机副本和仓库是否一致（不一致时列出文件，退出码 1）
node scripts/sync-local.mjs --check

# 让 main 上每次 git pull（含 --rebase）后自动同步（每个克隆运行一次）
git config core.hooksPath .githooks

# Antigravity 严格校验插件
agy plugin validate ~/.gemini/config/plugins/rule-keeper --strict
```

## 测试与公开仓脱敏检查

本仓内置三类自动测试（`node --test`，GitHub Actions 每次 PR 自动跑）：
- `tests/remind.test.mjs`：已归档的改规矩提醒钩子测试
- `tests/agy-ledger.test.mjs`：Antigravity 开场防漏、写方案前复顶去重与压缩前水位线测试
- `tests/ask-peer.test.mjs`：已归档 `pair-agent` 脚本的配置分档、防套娃、重叠拦截与降级测试
- `tests/public-sanitize.test.mjs`：**公开仓库脱敏硬检查**，自动拦截本机个人路径、私人账号备注与密钥明文

```bash
node --test tests/*.test.mjs
```

## License

MIT

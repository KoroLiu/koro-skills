# koro-skills · 个人 AI 编程助手 Skill 与插件总仓

集中维护自用、原创、跨平台（Claude Code / Antigravity / Codex）的 Skill 与插件。第三方开源技能（如 `superpowers`、`ui-ux-pro-max`、`remotion-*`）不抄副本进本仓，统一由各自上游安装维护。

## 仓内清单

| 名称 | 类型 | 目录 | 作用 |
|---|---|---|---|
| **rule-keeper** (`0.4.0`) | 双端插件（Skill + Hook） | `plugins/rule-keeper/` | Grow-and-Refine 改规矩（防屎山膨胀 + 防上下文坍缩）：分三层作用域、区分顶层规矩与领域 Playbook、局部 Delta 替换、日志踩坑晋升与七病体检；含 Claude Code 与 Antigravity 双端提醒钩子 |
| **pair-agent** | 跨引擎 Skill + 脚本 | `skills/pair-agent/` | Claude Code / Antigravity / Codex 本机 CLI 直连：上下文裁剪、高风险 PR 终审与查水测试、零文件重叠派活、只读自动异构降级与防套娃 |

## 本机同步与安装

需要 Node.js（零第三方依赖）。

### 1. Claude Code 插件市场

```bash
claude plugin marketplace add KoroLiu/koro-skills
claude plugin install rule-keeper@koro-skills
```

自己维护本仓库时，改成把本地克隆加为市场（Claude Code 直接读文件夹里的文件，`git pull` 后新对话即生效）：

```bash
claude plugin marketplace add "<本仓库路径>"
claude plugin install rule-keeper@koro-skills
```

这样加载的是这个文件夹当前检出的分支，所以本地克隆始终停在 `main`，改动在 `git worktree` 里做。

### 2. 一键同步到本机 Antigravity 与共用 Skill 目录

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
- `tests/remind.test.mjs`：`rule-keeper` 双端钩子行为测试
- `tests/ask-peer.test.mjs`：`pair-agent` 配置分档、Codex 参数、防套娃、重叠拦截与自动降级测试
- `tests/public-sanitize.test.mjs`：**公开仓库脱敏硬检查**，自动拦截本机个人路径、私人账号备注与密钥明文

```bash
node --test tests/*.test.mjs
```

## License

MIT

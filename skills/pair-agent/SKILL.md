---
name: pair-agent
description: >
  三引擎直连与并行协作：在 Claude Code、Antigravity、Codex 之间通过本机 CLI 做上下文裁剪的只读咨询、高风险 PR 终审（含查水测试）或零冲突派活，并内建只读自动兜底与防套娃保护。
  当需要干净上下文独立体检、对抗审查、场景压测、查水测试、并行 ≥2 路、修改共用接口、合并高风险 PR 前，或用户说「让 Codex 审一下」「问一下 Claude / Antigravity」「补边界测试」「派给另一家做」时使用。优先把只读盲审/压测外包给大额度 Codex（可 2～4 路并发），避免开同引擎子 Agent 消耗主力额度。小改动不触发。
---

# 三引擎直连与并行协作（Claude Code · Antigravity · Codex）

用统一脚本 `scripts/ask-peer.mjs` 调起另一引擎，免去手动复制传话；模型与分档强度统一配在 `scripts/peer.config.json`（`consult` 默认 `medium`，`review` / `delegate` 默认 `high`）。完整分工与兜底见 [references/协作章程.md](references/协作章程.md)。

## 一、选对模式

| 模式 | `--mode` | 典型用途 | 默认强度 | 自动降级 |
|---|---|---|---|---|
| **只读咨询** | `consult` | 核对方案、问第二意见 | `medium` | 允许（切另一异构引擎） |
| **PR 终审 / 查水测试** | `review` | 高风险 PR 合并前对抗审查（默认优先调 `codex`） | `high` | 允许（切另一异构引擎） |
| **直接派活** | `delegate` | 补边界测试、独立模块、批量核对（须用户确认） | `high` | **严禁自动重派**（防半成品互踩） |

## 二、上下文裁剪三件套（发给对方前必守）

发给对方的提示词只装 3 样精准材料，**禁止倒整段聊天记录、禁止让对方漫无目的全仓扫描**：
1. **项目地图指针**：只给 `AGENTS.md` / `CLAUDE.md` / 架构登记表路径；
2. **本次契约**：目标、相关接口签名、具体要查/要做的事；
3. **本次改动**：用 `--base <分支>` 让脚本自动附裁剪 diff（或 `codex exec review --base` 原生读 diff）。

## 三、统一调用命令

脚本位于本 skill 目录的 `scripts/ask-peer.mjs`（默认安装路径 `~/.agents/skills/pair-agent/scripts/ask-peer.mjs`）：

```bash
# 1. 检查三端登录与当前解析出的默认模型（0 额度）
node ~/.agents/skills/pair-agent/scripts/ask-peer.mjs <claude|agy|codex> --check

# 2. 高风险 PR 终审（优先 Codex；加 --caller 在限流时自动切另一主力兜底）
node ~/.agents/skills/pair-agent/scripts/ask-peer.mjs codex --mode review --base main --caller <agy|claude> --cwd "<项目路径>"

# 3. 只读咨询第二意见
node ~/.agents/skills/pair-agent/scripts/ask-peer.mjs <claude|agy|codex> --mode consult --caller <agy|claude> --cwd "<项目路径>" --prompt-file "<简报.md>"

# 4. 直接派活（传 --paths 自动检查与当前改动零重叠，有交集退出码 7 拒绝派活）
node ~/.agents/skills/pair-agent/scripts/ask-peer.mjs <codex|claude|agy> --mode delegate --cwd "<项目路径>" --paths "tests/modules,docs" --prompt-file "<交接简报.md>"
```

## 四、铁律与退出码

- **退出码**：`3` 未登录（交用户重登、不绕过）、`4` 额度耗尽/限流、`5` 其他失败、`6` 防套娃拦截、`7` 文件重叠拒绝派活。
- **隐私与增强定位**：发送 diff 到外部引擎前确认不含密钥、密码或敏感数据；审查引擎故障只降级提醒，不阻塞合并。
- **并发边界**：只读模式（`consult` / `review`）每次均启动无状态独立进程，支持 **2～4 路多并发**（如同时跑体检、场景压测、多视角盲审，注意控并发防 429 限流）；写代码模式（`delegate`）**严禁在同一目录并发**，必须一人一个独立 `git worktree` + 零文件重叠（`--paths` 互斥）。
- **防返工**：`delegate` 简报里要求对方小步 commit 落盘；若中途失败不自动换人重跑，由用户确认半成品状态后再接手。
- **如实汇总**：拿回对方回复后，列出「共识、分歧、你的建议」交由用户拍板。

# rule-keeper · 改规矩不堆屎山

用 AI（Claude Code、Antigravity 等）做项目，从 0 到 1 不难。难的是之后：每次优化都往规矩文件里追加一条，几个月后规矩越积越长、前后打架、跨工具互相牵连，旧数字没人删，还把强模型管太死。

rule-keeper 是一个**同时兼容 Claude Code 与 Antigravity** 的双端插件，让「改规矩」有轻重得当的固定做法：

1. **先定作用域**：分清「全局通用层」「单工具专属层」「项目级」，改一个工具不牵连另一个。
2. **先分类**：先问「规定结果还是规定过程？」能验结果的写成验收或脚本，不把步骤写死。再分六类：数字放程序；规矩放唯一的家；接口写死并交给程序查；做法进工具箱；验收成一道关；经历和决定按日期记日志。
3. **找家 & 替换不追加**：全文搜旧说法，新说法替换旧说法，别处改成指针或删掉，规矩里不写修改史。
4. **分轻重审批**：改顶层常驻规矩先给用户看句子并交三行报告；普通 PR 顺手更新模块说明直接随代码交付。
5. **体检与减负**：定期查串层耦合、重复、打架、过时、写死数字、管太死；换更强模型后做「删减测试」，拿掉旧防呆规矩不降质就删。

## 里面有什么

| 部件 | 作用 |
|---|---|
| `skills/change-rules/SKILL.md` | 上面这套跨 Agent 通用流程（Claude Code 与 Antigravity 共用） |
| `hooks/remind.mjs` | 双端 `PreToolUse` 提醒脚本：自动识别 Claude Code（`tool_input` / `additionalContext`）与 Antigravity（`toolCall` / `decision`+`reason`），只提醒不拦截，同对话同文件只提醒一次 |
| `hooks/hooks.json` & `.claude-plugin/plugin.json` | Claude Code 插件入口 |
| `hooks.json` & `plugin.json` | Antigravity 原生插件入口 |

## 安装

需要 Node.js（hook 用 `node` 跑）。

### Claude Code

```bash
claude plugin marketplace add KoroLiu/rule-keeper
claude plugin install rule-keeper@rule-keeper
```

### Antigravity

运行安装脚本（只复制 Antigravity 所需文件到 `~/.gemini/config/plugins/rule-keeper/`），并用 CLI 严格校验：

```bash
node scripts/install-antigravity.mjs
agy plugin validate ~/.gemini/config/plugins/rule-keeper --strict
```

## 让它认出项目里的其他规矩文件

在项目根目录建 `.claude/rule-files.txt` 或 `.agents/rule-files.txt`，每行写一个路径片段（`#` 开头是注释），hook 会自动向上查找：

```text
# 例子
规矩.md
决定日志.md
docs/conventions/
```

## 测试

使用 Node.js 内置测试运行器（零外部依赖）：

```bash
node --test tests/remind.test.mjs
```

## License

MIT

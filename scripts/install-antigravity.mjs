// 将 rule-keeper 安装/更新到本机 Antigravity 插件目录（~/.gemini/config/plugins/rule-keeper）
// 只复制 Antigravity 需要的文件，跳过 Claude 专用的 .claude-plugin 和 hooks/hooks.json，避免 strict 校验告警。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "plugins", "rule-keeper");
const dest = path.join(os.homedir(), ".gemini", "config", "plugins", "rule-keeper");

const items = [
  "plugin.json",
  "hooks.json",
  path.join("assets", "logo.svg"),
  path.join("hooks", "remind.mjs"),
  path.join("skills", "change-rules", "SKILL.md"),
];

fs.rmSync(dest, { recursive: true, force: true });
for (const rel of items) {
  const from = path.join(src, rel);
  const to = path.join(dest, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

console.log(`Installed rule-keeper for Antigravity -> ${dest}`);

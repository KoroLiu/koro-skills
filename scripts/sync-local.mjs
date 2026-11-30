// 将本仓库的插件与技能同步到本机 Antigravity 与 Claude Code：
// 1. plugins/rule-keeper -> ~/.gemini/config/plugins/rule-keeper（只复制 Antigravity 所需文件，strict 校验 0 警告）
// 2. skills/* -> ~/.claude/skills/<name>（复制为实体目录，不建嵌套 Junction；~/.agents/skills 联接到 ~/.claude/skills 时两边共用这一份）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");
const home = os.homedir();

function installRuleKeeperForAntigravity() {
  const src = path.join(root, "plugins", "rule-keeper");
  const dest = path.join(home, ".gemini", "config", "plugins", "rule-keeper");
  const items = [
    "plugin.json",
    "hooks.json",
    path.join("assets", "logo.svg"),
    path.join("hooks", "remind.mjs"),
    path.join("skills", "change-rules", "SKILL.md"),
  ];

  console.log(`[rule-keeper] ${dryRun ? "(dry-run) " : ""}install -> ${dest}`);
  if (dryRun) return;

  fs.rmSync(dest, { recursive: true, force: true });
  for (const rel of items) {
    const from = path.join(src, rel);
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

function copySkills() {
  const skillsRoot = path.join(root, "skills");
  if (!fs.existsSync(skillsRoot)) return;
  const targetBase = path.join(home, ".claude", "skills");
  if (!dryRun) fs.mkdirSync(targetBase, { recursive: true });

  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = path.join(skillsRoot, entry.name);
    const dest = path.join(targetBase, entry.name);
    console.log(`[skill:${entry.name}] ${dryRun ? "(dry-run) " : ""}copy -> ${dest}`);
    if (dryRun) continue;

    const srcReal = fs.realpathSync(src).toLowerCase();
    if (fs.existsSync(dest)) {
      const stat = fs.lstatSync(dest);
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(dest);
      } else {
        const destReal = fs.realpathSync(dest).toLowerCase();
        if (destReal === srcReal) {
          console.log(`[skill:${entry.name}] skip (same real path as source)`);
          continue;
        }
        fs.rmSync(dest, { recursive: true, force: true });
      }
    }
    fs.cpSync(src, dest, { recursive: true });
  }
}

installRuleKeeperForAntigravity();
copySkills();
console.log("Done.");

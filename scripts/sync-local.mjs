// 将本仓库的插件与技能同步到本机 Antigravity、Claude Code 与 Codex：
// 1. plugins/rule-keeper -> ~/.gemini/config/plugins/rule-keeper（只复制 Antigravity 所需文件，strict 校验 0 警告）
// 2. skills/* -> ~/.claude/skills/<name>（目录联接/软链，供 Claude Code 加载）
// 3. skills/* -> ~/.gemini/config/skills/<name>（实体副本，绕开 Antigravity 跳过嵌套 Junction 的限制）
// 4. skills/* -> ~/.codex/skills/<name>（若目录存在则同步实体副本，供 Codex 独立会话发现）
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

function linkSkills() {
  const skillsRoot = path.join(root, "skills");
  if (!fs.existsSync(skillsRoot)) return;
  const targetBase = path.join(home, ".claude", "skills");
  fs.mkdirSync(targetBase, { recursive: true });

  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = path.join(skillsRoot, entry.name);
    const dest = path.join(targetBase, entry.name);
    console.log(`[skill:${entry.name}] ${dryRun ? "(dry-run) " : ""}link ${dest} -> ${src}`);
    if (dryRun) continue;

    if (fs.existsSync(dest)) {
      const stat = fs.lstatSync(dest);
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(dest);
      } else {
        fs.rmSync(dest, { recursive: true, force: true });
      }
    }
    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(src, dest, linkType);
  }
}

function copySkillsTo(targetBase, label, onlyIfBaseExists = false) {
  const skillsRoot = path.join(root, "skills");
  if (!fs.existsSync(skillsRoot)) return;
  if (onlyIfBaseExists && !fs.existsSync(targetBase)) return;
  if (!dryRun) fs.mkdirSync(targetBase, { recursive: true });

  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = path.join(skillsRoot, entry.name);
    const dest = path.join(targetBase, entry.name);
    console.log(`[skill:${entry.name}:${label}] ${dryRun ? "(dry-run) " : ""}copy -> ${dest}`);
    if (dryRun) continue;

    const srcReal = fs.realpathSync(src).toLowerCase();
    if (fs.existsSync(dest)) {
      const stat = fs.lstatSync(dest);
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(dest);
      } else {
        const destReal = fs.realpathSync(dest).toLowerCase();
        if (destReal === srcReal) {
          console.log(`[skill:${entry.name}:${label}] skip (same real path as source)`);
          continue;
        }
        fs.rmSync(dest, { recursive: true, force: true });
      }
    }
    fs.cpSync(src, dest, { recursive: true });
  }
}

installRuleKeeperForAntigravity();
linkSkills();
copySkillsTo(path.join(home, ".gemini", "config", "skills"), "antigravity", false);
copySkillsTo(path.join(home, ".codex", "skills"), "codex", true);
console.log("Done.");

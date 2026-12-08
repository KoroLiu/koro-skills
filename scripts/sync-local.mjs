// 将本仓库的插件与技能同步到本机 Antigravity 与 Claude Code：
// 1. plugins/rule-keeper -> ~/.gemini/config/plugins/rule-keeper（只复制 Antigravity 所需文件，strict 校验 0 警告）
// 2. skills/* -> ~/.claude/skills/<name>（复制为实体目录，不建嵌套 Junction；~/.agents/skills 联接到 ~/.claude/skills 时两边共用这一份）
// 用法：node scripts/sync-local.mjs [--dry-run | --check]
//   --check  只比对本机副本和仓库是否一致，不一致时列出文件并以退出码 1 结束
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");
const checkOnly = process.argv.includes("--check");
const home = os.homedir();

const RULE_KEEPER_AGY_ITEMS = [
  "plugin.json",
  "hooks.json",
  path.join("assets", "logo.svg"),
  path.join("hooks", "remind.mjs"),
  path.join("hooks", "agy-ledger.mjs"),
  path.join("skills", "change-rules", "SKILL.md"),
];

function realOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isSameOrInside(child, parent) {
  const rel = path.relative(realOrSelf(parent).toLowerCase(), realOrSelf(child).toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// 本仓库的所有检出（主目录 + 各个 git worktree）；不是 git 仓库时只算当前目录。
function repoCheckouts() {
  const r = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: root, encoding: "utf8", windowsHide: true });
  const list = (r.status === 0 ? r.stdout : "")
    .split(/\r?\n/)
    .filter((l) => l.startsWith("worktree "))
    .map((l) => path.resolve(l.slice("worktree ".length)));
  return list.length ? list : [root];
}

// 删目标前的防误删：目标经过 Junction/软链实际落在本仓库任何一个检出里（或反过来包住它）时，绝不删除。
function refuseIfTouchesRepo(dest, label) {
  if (repoCheckouts().some((co) => isSameOrInside(dest, co) || isSameOrInside(co, dest))) {
    console.error(`[${label}] 拒绝覆盖：${dest} 实际指向本仓库内部，删掉会删到仓库源文件。请先检查这个路径上的 Junction/软链。`);
    process.exitCode = 1;
    return true;
  }
  return false;
}

function listFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out;
}

// 比对一个受管目录：缺的、内容不同的、仓库里已经没有的多余文件都报出来。
function diffFiles(srcDir, destDir, relPaths) {
  const problems = [];
  const stat = fs.lstatSync(destDir, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) return [`是链接不是实体目录（Antigravity 可能跳过） ${destDir}`];
  for (const rel of relPaths) {
    const a = path.join(srcDir, rel);
    const b = path.join(destDir, rel);
    if (!fs.existsSync(b)) problems.push(`缺少 ${b}`);
    else if (!fs.readFileSync(a).equals(fs.readFileSync(b))) problems.push(`和仓库不一致 ${b}`);
  }
  if (stat) {
    const expected = new Set(relPaths.map((p) => path.normalize(p).toLowerCase()));
    for (const rel of listFiles(destDir)) {
      if (!expected.has(path.normalize(rel).toLowerCase())) problems.push(`仓库里已没有，多余 ${path.join(destDir, rel)}`);
    }
  }
  return problems;
}

function ruleKeeperTargets() {
  return {
    src: path.join(root, "plugins", "rule-keeper"),
    dest: path.join(home, ".gemini", "config", "plugins", "rule-keeper"),
  };
}

function skillTargets() {
  const skillsRoot = path.join(root, "skills");
  if (!fs.existsSync(skillsRoot)) return [];
  const targetBase = path.join(home, ".claude", "skills");
  return fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, src: path.join(skillsRoot, e.name), dest: path.join(targetBase, e.name) }));
}

function installRuleKeeperForAntigravity() {
  const { src, dest } = ruleKeeperTargets();
  console.log(`[rule-keeper] ${dryRun ? "(dry-run) " : ""}install -> ${dest}`);
  if (dryRun) return;
  if (fs.existsSync(dest) && refuseIfTouchesRepo(dest, "rule-keeper")) return;

  fs.rmSync(dest, { recursive: true, force: true });
  for (const rel of RULE_KEEPER_AGY_ITEMS) {
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, rel), to);
  }
}

function copySkills() {
  for (const { name, src, dest } of skillTargets()) {
    console.log(`[skill:${name}] ${dryRun ? "(dry-run) " : ""}copy -> ${dest}`);
    if (dryRun) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });

    const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (stat) {
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(dest);
      } else {
        if (realOrSelf(dest).toLowerCase() === realOrSelf(src).toLowerCase()) {
          console.log(`[skill:${name}] skip（目标就是仓库源目录本身）`);
          continue;
        }
        if (refuseIfTouchesRepo(dest, `skill:${name}`)) continue;
        fs.rmSync(dest, { recursive: true, force: true });
      }
    }
    fs.cpSync(src, dest, { recursive: true });
  }
}

function checkSync() {
  const problems = [];
  const rk = ruleKeeperTargets();
  problems.push(...diffFiles(rk.src, rk.dest, RULE_KEEPER_AGY_ITEMS));
  for (const { src, dest } of skillTargets()) {
    problems.push(...diffFiles(src, dest, listFiles(src)));
  }
  if (problems.length === 0) {
    console.log("本机副本和仓库一致。");
    return;
  }
  console.error(`本机副本和仓库有 ${problems.length} 处不一致（运行 node scripts/sync-local.mjs 同步）：`);
  for (const p of problems) console.error(`  ${p}`);
  process.exitCode = 1;
}

if (checkOnly) {
  checkSync();
} else {
  installRuleKeeperForAntigravity();
  copySkills();
  console.log(process.exitCode ? "完成，但有项目被拒绝，见上方提示。" : "Done.");
}

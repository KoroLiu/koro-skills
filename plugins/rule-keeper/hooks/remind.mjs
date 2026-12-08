// PreToolUse hook：要改「规矩类文件」时，提醒先走 change-rules 流程。
// 同时兼容 Claude Code（snake_case + additionalContext）和 Antigravity（camelCase + decision/reason）。
// 只提醒、不拦截；同一个对话里同一个文件只提醒一次。
// 规矩类文件 = 下面 DEFAULT_* 认得的，加上项目里 .claude/rule-files.txt 或 .agents/rule-files.txt 每行写的路径片段（# 开头是注释）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_NAMES = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  "GEMINI.md",
  "SKILL.md",
  "全局通用.md",
  "STATE.md",
  "PROJECT_STATE.md",
];
const DEFAULT_PARTS = ["/.claude/rules/", "/.agents/rules/", "/references/"];
const RULE_LIST_FILES = [
  [".claude", "rule-files.txt"],
  [".agents", "rule-files.txt"],
  [".agents", "active-context.local.txt"],
  [".agents", "active-context.txt"],
];

let input;
try {
  input = JSON.parse(fs.readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}

const isAntigravity = Boolean(
  input?.toolCall || input?.conversationId !== undefined || Array.isArray(input?.workspacePaths),
);

function allowSilent() {
  if (isAntigravity) {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
  }
  process.exit(0);
}

function extractFile(payload) {
  if (payload?.tool_input?.file_path) return payload.tool_input.file_path;
  const args = payload?.toolCall?.args;
  if (!args || typeof args !== "object") return "";
  return (
    args.Path ||
    args.path ||
    args.TargetFile ||
    args.AbsolutePath ||
    args.file_path ||
    args.filePath ||
    ""
  );
}

const file = extractFile(input);
if (!file) allowSilent();

const norm = (p) => String(p).replace(/\\/g, "/");
const f = norm(file);

function projectParts() {
  const dirs = [
    path.dirname(file),
    process.env.CLAUDE_PROJECT_DIR,
    input.cwd,
    ...(Array.isArray(input.workspacePaths) ? input.workspacePaths : []),
  ].filter(Boolean);

  const parts = [];
  const visitedRoots = new Set();

  for (const d of dirs) {
    let cur = path.resolve(d);
    while (true) {
      if (visitedRoots.has(cur)) break;
      visitedRoots.add(cur);

      let foundHere = false;
      for (const rel of RULE_LIST_FILES) {
        const list = path.join(cur, ...rel);
        if (fs.existsSync(list)) {
          foundHere = true;
          for (const line of fs.readFileSync(list, "utf8").split(/\r?\n/)) {
            const raw = line.trim();
            if (!raw || raw.startsWith("#")) continue;
            const pipeIdx = raw.indexOf("|");
            const s = (pipeIdx >= 0 ? raw.slice(0, pipeIdx) : raw).trim();
            if (s) parts.push(norm(s));
          }
        }
      }
      if (foundHere) break;

      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return parts;
}

const isRule =
  DEFAULT_NAMES.includes(path.basename(f)) ||
  DEFAULT_PARTS.some((p) => f.includes(p)) ||
  projectParts().some((p) => f.includes(p));

if (!isRule) allowSilent();

// 一个对话一个文件只提醒一次
const sessionRaw = input.conversationId || input.session_id || "nosession";
const sessionKey = String(sessionRaw).replace(/[^\w-]/g, "");
const stateDir = path.join(os.tmpdir(), "rule-keeper");
const stateFile = path.join(stateDir, `${sessionKey}.json`);

let seen = [];
try {
  seen = JSON.parse(fs.readFileSync(stateFile, "utf8"));
} catch {}

if (seen.includes(f)) allowSilent();

try {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify([...seen, f]));
} catch {}

const ctx =
  `${path.basename(f)} 是规矩类文件，改前先走 rule-keeper 的 change-rules：` +
  `先定作用域（全局通用 / 单工具专属 / 项目级），再分清顶层规矩（极短原则）与领域 Playbook（保留具体判据，禁压成空话）；` +
  `数字放程序、做法进工具箱、能查的写成验收、经历记日志（同类踩坑反复出现时提议晋升）。` +
  `只做局部 Delta 替换不整段重写，搜全旧说法、不写修改史，压缩或删条款须说明未丢执行力。` +
  `改顶层常驻规矩前先给用户看新句子；日志类文件照常按日期追加。`;

if (isAntigravity) {
  process.stdout.write(JSON.stringify({ decision: "allow", reason: ctx }));
} else {
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: ctx } }),
  );
}

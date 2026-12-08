// Antigravity 专用轻量钩子（SessionStart + PreInvocation）：
// 1. 开场防漏（SessionStart）：读 .agents/active-context(.local).txt 指针清单（或兜底根目录单源台账），
//    短文件直接注入正文，多文件/长文件抽取路径 + 角色 + 标题大纲生成必查导航卡；无台账项目完全静默。
// 2. 写方案/开工前防漏查（PreInvocation）：命中规划/执行意图时（同句哈希去重 + 冷却防刷屏），
//    把必查导航卡重新顶到模型眼前，防长对话漏翻已定结论与防坑文档。
// 3. 压缩前防失忆（PreInvocation）：仅对 transcriptPath 做 stat 查体积，首次跨水位线提醒 Delta 落盘。
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CONTEXT_LIST_FILES = [
  [".agents", "active-context.local.txt"],
  [".agents", "active-context.txt"],
];

const FALLBACK_STATE_FILES = [
  { rel: ".agents/STATE.md", role: "项目活台账" },
  { rel: "PROJECT_STATE.md", role: "项目状态与交接" },
  { rel: "HANDOFF.md", role: "项目交接文档" },
  { rel: "项目交接与方案.md", role: "项目交接与方案" },
  { rel: "交接.md", role: "项目交接文档" },
];

const SHORT_FILE_MAX_LINES = 60;
const SHORT_FILE_MAX_BYTES = 3072;
const STATE_BLOAT_LINES = 80;
const MAX_HEADINGS_PER_FILE = 6;
const MIN_INVOCATION_FOR_REPIN = 3;
const REPIN_COOLDOWN_INVOCATIONS = 5;

const PLAN_INTENT_RE =
  /方案|设计|规划|计划|实现|开始做|开工|重构|选型|改造|落地|动手|写代码|怎么改|下一步|\b(?:plan|design|implement|refactor|architect|proposal)\b/i;

function emitEmpty() {
  process.stdout.write("{}");
  process.exit(0);
}

function emitSystemMessage(text) {
  process.stdout.write(
    JSON.stringify({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: text,
          },
        },
      ],
    }),
  );
  process.exit(0);
}

function norm(p) {
  return String(p).replace(/\\/g, "/");
}

function parseWatermarksBytes() {
  const raw = process.env.RULE_KEEPER_WATERMARKS_MB;
  if (raw) {
    const nums = raw
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b);
    if (nums.length > 0) return nums.map((mb) => Math.round(mb * 1024 * 1024));
  }
  return [Math.round(1.5 * 1024 * 1024), Math.round(3.0 * 1024 * 1024)];
}

function findProjectRoot(startDirs) {
  const visited = new Set();
  for (const dir of startDirs) {
    if (!dir) continue;
    let cur;
    try {
      cur = path.resolve(dir);
    } catch {
      continue;
    }
    while (true) {
      const key = cur.toLowerCase();
      if (visited.has(key)) break;
      visited.add(key);

      const hasContextList = CONTEXT_LIST_FILES.some((rel) => fs.existsSync(path.join(cur, ...rel)));
      if (hasContextList) return cur;

      const hasFallback = FALLBACK_STATE_FILES.some((f) => fs.existsSync(path.join(cur, f.rel)));
      if (hasFallback) return cur;

      if (fs.existsSync(path.join(cur, ".git"))) return cur;

      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return null;
}

function discoverActiveFiles(input) {
  const dirs = [
    input.cwd,
    ...(Array.isArray(input.workspacePaths) ? input.workspacePaths : []),
  ].filter(Boolean);

  const root = findProjectRoot(dirs);
  if (!root) return { root: null, entries: [] };

  const entries = [];
  const seenPaths = new Set();
  let hasExplicitList = false;

  for (const rel of CONTEXT_LIST_FILES) {
    const listPath = path.join(root, ...rel);
    if (!fs.existsSync(listPath)) continue;
    hasExplicitList = true;
    const lines = fs.readFileSync(listPath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const pipeIdx = line.indexOf("|");
      const rawPath = (pipeIdx >= 0 ? line.slice(0, pipeIdx) : line).trim();
      const role = (pipeIdx >= 0 ? line.slice(pipeIdx + 1) : "").trim();
      if (!rawPath) continue;

      const full = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath);
      const key = full.toLowerCase();
      if (seenPaths.has(key) || !fs.existsSync(full)) continue;
      try {
        if (!fs.statSync(full).isFile()) continue;
      } catch {
        continue;
      }
      seenPaths.add(key);
      entries.push({
        full,
        rel: norm(path.relative(root, full)),
        role: role || "项目权威参考",
      });
    }
  }

  if (!hasExplicitList && entries.length === 0) {
    for (const fb of FALLBACK_STATE_FILES) {
      const full = path.join(root, fb.rel);
      if (fs.existsSync(full)) {
        try {
          if (!fs.statSync(full).isFile()) continue;
        } catch {
          continue;
        }
        entries.push({
          full,
          rel: norm(fb.rel),
          role: fb.role,
        });
        break;
      }
    }
  }

  return { root, entries };
}

function extractHeadings(content) {
  const headings = [];
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^#{1,2}\s+(.+)$/);
    if (!m) continue;
    const clean = m[1]
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[`*]/g, "")
      .trim();
    if (clean && !headings.includes(clean)) {
      headings.push(clean);
      if (headings.length >= MAX_HEADINGS_PER_FILE) break;
    }
  }
  return headings;
}

function inspectEntry(entry) {
  const raw = fs.readFileSync(entry.full, "utf8");
  const lines = raw.split(/\r?\n/);
  const byteSize = Buffer.byteLength(raw, "utf8");
  const headings = extractHeadings(raw);
  const hints = [];
  const base = path.basename(entry.full).toLowerCase();
  if (base === "state.md" && lines.length > STATE_BLOAT_LINES) {
    hints.push(`已 ${lines.length} 行（超 ${STATE_BLOAT_LINES} 行上限，建议归档已完项）`);
  }
  if (/\[[×x][2-9]\d*\]/i.test(raw)) {
    hints.push("含达 2 次踩坑候选，可按 change-rules 晋升后清理");
  }
  return { ...entry, raw, lineCount: lines.length, byteSize, headings, hints };
}

function buildNavigationCard(inspected, header, footer) {
  const out = [header];
  for (const item of inspected) {
    const meta = [`${item.role}`, `${item.lineCount} 行`];
    out.push(`- ${item.rel}（${meta.join("，")}）`);
    if (item.headings.length > 0) {
      out.push(`  节纲：${item.headings.join(" / ")}`);
    }
    if (item.hints.length > 0) {
      out.push(`  轻提醒：${item.hints.join("；")}`);
    }
  }
  if (footer) out.push(footer);
  return out.join("\n");
}

function buildSessionStartText(entries) {
  const inspected = entries.map(inspectEntry);
  if (
    inspected.length === 1 &&
    inspected[0].lineCount <= SHORT_FILE_MAX_LINES &&
    inspected[0].byteSize <= SHORT_FILE_MAX_BYTES
  ) {
    const item = inspected[0];
    const lines = [
      `[项目单源台账已挂载：${item.rel}（${item.role}）]`,
      item.raw.trim(),
    ];
    if (item.hints.length > 0) {
      lines.push(`轻提醒：${item.hints.join("；")}`);
    }
    return lines.join("\n\n");
  }

  return buildNavigationCard(
    inspected,
    "[项目必查导航卡 · 开场防漏] 本项目已登记以下权威交接/待办/防坑文档：",
    "开工、写方案或回答项目进展前，先按需 read_file 核对对应文档，勿凭记忆猜测，也勿另建重复 handoff。",
  );
}

function buildPlanRepinText(entries) {
  const inspected = entries.map(inspectEntry);
  return buildNavigationCard(
    inspected,
    "[写方案/开工前防漏查] 动手或出方案前，请先核对本项目已登记的防坑、判据与调研文档：",
    "核对后再动手，避免重踩旧坑或漏掉之前已调研定论。",
  );
}

function stateFilePath(conversationId) {
  const key = String(conversationId || "nosession").replace(/[^\w-]/g, "");
  return path.join(os.tmpdir(), "rule-keeper", `agy-ledger-${key}.json`);
}

function loadState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      lastPlanHash: typeof parsed.lastPlanHash === "string" ? parsed.lastPlanHash : "",
      lastPlanInv: Number.isFinite(parsed.lastPlanInv) ? parsed.lastPlanInv : -999,
      watermarksHit: Array.isArray(parsed.watermarksHit) ? parsed.watermarksHit : [],
    };
  } catch {
    return { lastPlanHash: "", lastPlanInv: -999, watermarksHit: [] };
  }
}

function saveState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state));
  } catch {}
}

function hashText(s) {
  return crypto.createHash("sha1").update(String(s).trim().slice(0, 240)).digest("hex").slice(0, 12);
}

function handlePreInvocation(input) {
  const { entries } = discoverActiveFiles(input);
  const sFile = stateFilePath(input.conversationId);
  const state = loadState(sFile);
  let stateDirty = false;
  const blocks = [];

  // 1. 写方案/开工前自动复顶必查导航卡（同句哈希去重 + 冷却防刷屏）
  const invNum = Number(input.invocationNum) || 0;
  const userText = String(input.lastUserInput || "").trim();
  if (entries.length > 0 && invNum >= MIN_INVOCATION_FOR_REPIN && PLAN_INTENT_RE.test(userText)) {
    const h = hashText(userText);
    if (h !== state.lastPlanHash && invNum - state.lastPlanInv >= REPIN_COOLDOWN_INVOCATIONS) {
      blocks.push(buildPlanRepinText(entries));
      state.lastPlanHash = h;
      state.lastPlanInv = invNum;
      stateDirty = true;
    }
  }

  // 2. 对话日志体积水位线（压缩前防失忆，纯 stat 零解析）
  const transcript = input.transcriptPath;
  if (transcript && fs.existsSync(transcript)) {
    let size = 0;
    try {
      size = fs.statSync(transcript).size;
    } catch {
      size = 0;
    }
    const thresholds = parseWatermarksBytes();
    const newlyCrossed = thresholds.filter((t) => size >= t && !state.watermarksHit.includes(t));
    if (newlyCrossed.length > 0) {
      const mbStr = (size / (1024 * 1024)).toFixed(1);
      if (entries.length > 0) {
        const targets = entries.map((e) => e.rel).join("、");
        blocks.push(
          `[压缩前防失忆 · 会话日志已达 ${mbStr} MB] 在执行 /compact 或切新对话前，请把本轮新踩的坑、新调研出的硬判据（带文件/日期/commit 锚点，禁止压成空话）与未完待办，按职责局部 Delta 回写进对应原文件（${targets}），不要新建重复 handoff。`,
        );
      } else {
        blocks.push(
          `[压缩前防失忆 · 会话日志已达 ${mbStr} MB] 当前对话已较长。在 /compact 或切新对话前，若本轮有关键技术判据（带来源锚点）、踩坑教训或未完待办，请先落盘到项目交接文档或 .agents/STATE.md，防止压缩失真。`,
        );
      }
      state.watermarksHit = [...new Set([...state.watermarksHit, ...newlyCrossed])];
      stateDirty = true;
    }
  }

  if (stateDirty) saveState(sFile, state);
  if (blocks.length === 0) emitEmpty();
  emitSystemMessage(blocks.join("\n\n"));
}

try {
  const input = JSON.parse(fs.readFileSync(0, "utf8").replace(/^\uFEFF/, ""));
  const event = input.hookEventName;

  if (event === "SessionStart") {
    const { entries } = discoverActiveFiles(input);
    if (entries.length === 0) emitEmpty();
    emitSystemMessage(buildSessionStartText(entries));
  }

  if (event === "PreInvocation") {
    handlePreInvocation(input);
  }

  emitEmpty();
} catch {
  emitEmpty();
}

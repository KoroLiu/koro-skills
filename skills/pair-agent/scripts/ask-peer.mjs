#!/usr/bin/env node
/**
 * 三引擎直连脚本：在 Claude Code、Antigravity、Codex 之间通过本机 CLI 进行只读咨询、PR 终审或派活。
 * 模型与分档强度统一维护在同目录 peer.config.json；支持上下文裁剪、退出码细分、只读自动异构降级与派活重叠拦截。
 *
 * 退出码约定：
 *   0   成功
 *   2   参数或配置错误
 *   3   未登录或认证过期（不绕登录，交由用户本人重登）
 *   4   额度耗尽或限流（consult/review 可自动降级，delegate 绝不自动重派）
 *   5   其他执行失败或超时
 *   6   检测到防套娃锁 PAIR_AGENT_HOP（拒绝反向嵌套调用）
 *   7   delegate 检测到与当前工作区文件重叠（拒绝派活防冲突）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "peer.config.json");

const CLAUDE_CONSULT_TOOLS = [
  "Read",
  "Grep",
  "Glob",
  "Bash(git status*)",
  "Bash(git log*)",
  "Bash(git diff*)",
  "Bash(git show*)",
].join(",");

const CONTEXT_SCOPING_HEADER = [
  "【上下文裁剪约束】",
  "1. 只围绕下面提供的「项目地图指针 / 本次契约 / 改动 diff」进行核查或作答，不要漫无目的全仓扫描。",
  "2. 仅在确认直接调用方或被调接口定义时，才按需定点查看关联文件。",
  "3. 给出简洁、可执行、带文件路径与行号的结论；不要复述整段背景。",
].join("\n");

const DEFAULT_REVIEW_PROMPT =
  "请对本次改动做严格对抗审查：1）找逻辑漏洞、并发/权限隐患与未覆盖边界；2）检查配套测试是否写得太松（水测试）；3）按严重程度列清单并标出文件与行号。";

export function loadConfig(configPath = CONFIG_PATH) {
  return JSON.parse(fs.readFileSync(configPath, "utf8"));
}

function defaultPeerBins() {
  const home = os.homedir();
  const isWin = process.platform === "win32";
  const npmDir = process.env.APPDATA
    ? path.join(process.env.APPDATA, "npm")
    : path.join(home, "AppData", "Roaming", "npm");

  const claudeBin =
    process.env.CLAUDE_BIN ||
    (isWin ? path.join(home, ".local", "bin", "claude.exe") : "claude");
  const agyBin =
    process.env.AGY_BIN ||
    (isWin ? path.join(home, ".gemini", "bin", "agy.exe") : "agy");
  const codexDefaultJs = isWin
    ? path.join(npmDir, "node_modules", "@openai", "codex", "bin", "codex.js")
    : "codex";

  return {
    claude: {
      bin: claudeBin,
      viaNode: false,
      useShell: false,
      loginHint: "在终端运行 claude auth login 重新登录",
    },
    agy: {
      bin: agyBin,
      viaNode: false,
      useShell: false,
      loginHint: "打开 Antigravity（或运行 agy）后执行 /login",
    },
    codex: {
      bin: process.env.CODEX_BIN || codexDefaultJs,
      viaNode: isWin && !process.env.CODEX_BIN,
      useShell: false,
      loginHint: "在终端运行 codex login 重新登录",
    },
  };
}

export function resolveModelAndEffort(peer, mode, opts, config, env = process.env) {
  const envPrefix = `PAIR_AGENT_${peer.toUpperCase()}`;
  const effort =
    opts.effort ||
    env[`${envPrefix}_EFFORT`] ||
    env.PAIR_AGENT_EFFORT ||
    config.modeEffort?.[mode] ||
    "medium";

  const peerCfg = config.peers?.[peer] || {};
  const model =
    opts.model ||
    env[`${envPrefix}_MODEL`] ||
    peerCfg.modelsByEffort?.[effort] ||
    peerCfg.model ||
    "";

  return { model, effort };
}

export function classifyFailure(exitCode, combinedOutput, errorCode) {
  if (errorCode === "ETIMEDOUT") return 5;
  if (!errorCode && exitCode === 0) return 0;
  if (/Failed to authenticate|OAuth session expired|not logged in|account is on hold|unauthorized|401\b/i.test(combinedOutput)) {
    return 3;
  }
  if (/rate limit|quota|usage limit|too many requests|429\b|insufficient_quota|exceeded your current quota|out of credits/i.test(combinedOutput)) {
    return 4;
  }
  return 5;
}

export function pickFallbackPeer(primary, opts) {
  if (opts.noFallback) return null;
  if (opts.mode === "delegate") return null; // 红线：派活绝不自动重派防半成品冲突
  if (opts.fallback) {
    if (opts.fallback === primary) return null;
    return { peer: opts.fallback, weak: Boolean(opts.caller && opts.fallback === opts.caller) };
  }
  if (!opts.caller) return null;
  const order = ["codex", "claude", "agy"].filter((p) => p !== primary && p !== opts.caller);
  if (order.length > 0) return { peer: order[0], weak: false };
  return null;
}

export function findOverlappingPaths(dirtyFiles, targetPaths) {
  const norm = (p) => String(p).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
  const dirty = dirtyFiles.map(norm).filter(Boolean);
  const targets = targetPaths.map(norm).filter(Boolean);
  const hits = [];
  for (const d of dirty) {
    for (const t of targets) {
      if (d === t || d.startsWith(`${t}/`) || t.startsWith(`${d}/`)) {
        hits.push({ dirty: d, target: t });
      }
    }
  }
  return hits;
}

export function buildInvocation(peer, mode, prompt, opts, resolved) {
  const { model, effort } = resolved;
  const args = [];
  let stdinData = "";

  if (peer === "claude") {
    args.push("-p", "--effort", effort);
    if (model) args.push("--model", model);
    if (mode === "consult" || mode === "review") {
      args.push("--permission-mode", "plan", "--allowedTools", CLAUDE_CONSULT_TOOLS);
      if (!opts.resume) args.push("--no-session-persistence");
    } else {
      args.push("--permission-mode", "acceptEdits");
    }
    if (opts.resume) args.push("--resume", opts.resume, "--fork-session");
    stdinData = prompt;
  } else if (peer === "agy") {
    args.push("-p", prompt, "--effort", effort);
    if (model) args.push("--model", model);
    args.push("--mode", mode === "delegate" ? "auto" : "plan");
    if (opts.resume) args.push("--resume", opts.resume);
  } else if (peer === "codex") {
    const common = ["--ephemeral"];
    if (model) common.push("-m", model);
    common.push("-c", `model_reasoning_effort="${effort}"`);

    if (mode === "review" && !prompt) {
      // Codex CLI 禁止同时传 --base/--uncommitted 与自定义 [PROMPT]
      args.push("exec", "review", ...common);
      if (opts.base) args.push("--base", opts.base);
      else args.push("--uncommitted");
      stdinData = "";
    } else {
      const sandbox = mode === "delegate" ? "workspace-write" : "read-only";
      args.push("exec", ...common, "-s", sandbox, "-C", opts.cwd, "-");
      stdinData = prompt;
    }
  } else {
    throw new Error(`Unsupported peer: ${peer}`);
  }

  return { args, stdinData };
}

function usage() {
  console.error(
    [
      "用法: node ask-peer.mjs <claude|agy|codex> [选项]",
      "  --check                       检查目标 CLI 登录状态并打印默认模型与分档强度（0 额度）",
      "  --mode <consult|review|delegate> 默认 consult；review 为只读终审；delegate 为派活改代码",
      "  --cwd <目录>                  目标工作目录（默认当前目录）",
      "  --base <分支>                 自动附加相对该分支的裁剪 diff（codex review 直接走 --base）",
      "  --prompt <文本>               直接传提示词",
      "  --prompt-file <路径>          从 UTF-8 文件读取提示词（长简报推荐）",
      "  --paths <a,b,c>               delegate 时必查：对方要改的文件/目录，与当前改动有交集则拒绝派活",
      "  --caller <claude|agy|codex>   当前调用方，供只读模式失败时自动推断异构降级目标",
      "  --fallback <claude|agy|codex> 显式指定只读模式的降级目标（delegate 模式下自动忽略）",
      "  --no-fallback                 禁用自动降级",
      "  --resume <id>                 续接对话 ID（claude 自动加 --fork-session 不锁原窗口）",
      "  --effort <low|medium|high>    覆盖默认思考深度（默认 consult=medium, review/delegate=high）",
      "  --model <模型名>              覆盖 peer.config.json 默认模型",
      "  --timeout-sec <秒>            覆盖默认超时",
    ].join("\n"),
  );
  process.exit(2);
}

export function parseArgs(argv) {
  const peer = argv[0];
  if (!peer || !["claude", "agy", "codex"].includes(peer)) usage();
  const opts = {
    peer,
    check: false,
    mode: "consult",
    cwd: process.cwd(),
    base: null,
    prompt: null,
    promptFile: null,
    paths: [],
    caller: null,
    fallback: null,
    noFallback: false,
    resume: null,
    effort: null,
    model: null,
    timeoutSec: null,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) usage();
      return argv[++i];
    };
    if (a === "--check") opts.check = true;
    else if (a === "--mode") opts.mode = next();
    else if (a === "--cwd") opts.cwd = path.resolve(next());
    else if (a === "--base") opts.base = next();
    else if (a === "--prompt") opts.prompt = next();
    else if (a === "--prompt-file") opts.promptFile = path.resolve(next());
    else if (a === "--paths") opts.paths = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--caller") opts.caller = next();
    else if (a === "--fallback") opts.fallback = next();
    else if (a === "--no-fallback") opts.noFallback = true;
    else if (a === "--resume") opts.resume = next();
    else if (a === "--effort") opts.effort = next();
    else if (a === "--model") opts.model = next();
    else if (a === "--timeout-sec") opts.timeoutSec = Number(next());
    else usage();
  }
  if (!["consult", "review", "delegate"].includes(opts.mode)) {
    console.error(`无效的 --mode: ${opts.mode}（只能是 consult、review 或 delegate）`);
    process.exit(2);
  }
  if (!fs.existsSync(opts.cwd)) {
    console.error(`工作目录不存在: ${opts.cwd}`);
    process.exit(2);
  }
  return opts;
}

function binExists(bin) {
  if (!path.isAbsolute(bin)) return true;
  return fs.existsSync(bin);
}

function runBin(info, args, options) {
  const cmd = info.viaNode ? process.execPath : info.bin;
  const finalArgs = info.viaNode ? [info.bin, ...args] : args;
  return spawnSync(cmd, finalArgs, {
    ...options,
    shell: Boolean(info.useShell),
    windowsHide: true,
  });
}

function checkPeer(peer, config) {
  const bins = defaultPeerBins();
  const info = bins[peer];
  if (!binExists(info.bin)) {
    console.error(`[${peer}] 未找到可执行文件: ${info.bin}`);
    process.exit(5);
  }
  const cRes = resolveModelAndEffort(peer, "consult", {}, config);
  const rRes = resolveModelAndEffort(peer, "review", {}, config);
  const cfgInfo = `默认模型: consult=${cRes.model}(${cRes.effort}), review/delegate=${rRes.model}(${rRes.effort})`;

  if (peer === "claude") {
    const r = runBin(info, ["auth", "status"], { encoding: "utf8", timeout: 15000 });
    const out = (r.stdout || "").trim();
    try {
      const data = JSON.parse(out);
      if (data.loggedIn) {
        console.log(`[claude] 就绪（认证: ${data.authMethod}）| ${cfgInfo}`);
        return;
      }
      console.error(`[claude] 未登录或授权过期。请运行：${info.loginHint}`);
      process.exit(3);
    } catch {
      console.error(`[claude] 状态检查异常（exit=${r.status}）:\n${out}\n${(r.stderr || "").trim()}`);
      process.exit(5);
    }
  }
  if (peer === "agy") {
    const r = runBin(info, ["models"], { encoding: "utf8", timeout: 15000 });
    if (r.status === 0) {
      console.log(`[agy] 就绪 | ${cfgInfo}`);
      return;
    }
    console.error(`[agy] 检查未通过（exit=${r.status}）。请确认已登录：${info.loginHint}\n${(r.stderr || "").trim()}`);
    process.exit(3);
  }
  if (peer === "codex") {
    const r = runBin(info, ["login", "status"], { encoding: "utf8", timeout: 15000 });
    const out = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
    if (r.status === 0 && /Logged in/i.test(out)) {
      console.log(`[codex] 就绪（${out.split(/\r?\n/)[0].trim()}）| ${cfgInfo}`);
      return;
    }
    console.error(`[codex] 未登录或状态异常。请运行：${info.loginHint}\n${out}`);
    process.exit(3);
  }
}

function getGitDirtyFiles(cwd) {
  const r = spawnSync("git", ["status", "--porcelain"], {
    cwd,
    encoding: "utf8",
    timeout: 10000,
    windowsHide: true,
  });
  if (r.status !== 0) return [];
  return (r.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}

function buildDiffContext(cwd, base, maxChars) {
  const statArgs = base ? ["diff", "--stat", `${base}...HEAD`] : ["diff", "--stat"];
  const diffArgs = base ? ["diff", `${base}...HEAD`] : ["diff"];
  const stat = spawnSync("git", statArgs, { cwd, encoding: "utf8", timeout: 15000, windowsHide: true });
  const diff = spawnSync("git", diffArgs, { cwd, encoding: "utf8", timeout: 15000, maxBuffer: 20 * 1024 * 1024, windowsHide: true });
  const statText = (stat.stdout || "").trim();
  let diffText = (diff.stdout || "").trim();
  if (!statText && !diffText) return "";
  if (diffText.length > maxChars) {
    diffText = `${diffText.slice(0, maxChars)}\n...（diff 超过 ${maxChars} 字符已截断，请按需定向查看上面 --stat 列出的文件）`;
  }
  return `\n\n## 改动概览（git diff --stat）\n\`\`\`\n${statText}\n\`\`\`\n\n## 改动内容（git diff）\n\`\`\`diff\n${diffText}\n\`\`\``;
}

function readPrompt(opts) {
  if (opts.promptFile) {
    if (!fs.existsSync(opts.promptFile)) {
      console.error(`提示词文件不存在: ${opts.promptFile}`);
      process.exit(2);
    }
    return fs.readFileSync(opts.promptFile, "utf8");
  }
  if (opts.prompt !== null) return opts.prompt;
  if (!process.stdin.isTTY) {
    const piped = fs.readFileSync(0, "utf8");
    if (piped.trim()) return piped;
  }
  if (opts.mode === "review") {
    return "";
  }
  console.error("缺少提示词：请使用 --prompt、--prompt-file 或管道传入 stdin。");
  process.exit(2);
}

function executeOnce(peer, mode, rawPrompt, opts, config, env) {
  const bins = defaultPeerBins();
  const info = bins[peer];
  if (!binExists(info.bin)) {
    return { code: 5, stdout: "", stderr: `[${peer}] 未找到可执行文件: ${info.bin}`, resolved: resolveModelAndEffort(peer, mode, opts, config, env) };
  }

  const resolved = resolveModelAndEffort(peer, mode, opts, config, env);
  const timeout = (opts.timeoutSec || config.timeoutsSec?.[mode] || 300) * 1000;

  const useNativeCodexReview = peer === "codex" && mode === "review" && !rawPrompt;
  let finalPrompt = "";
  if (!useNativeCodexReview) {
    const effectivePrompt = rawPrompt || (mode === "review" ? DEFAULT_REVIEW_PROMPT : "");
    finalPrompt = `${CONTEXT_SCOPING_HEADER}\n\n${effectivePrompt}`;
    if (opts.base) {
      finalPrompt += buildDiffContext(opts.cwd, opts.base, config.maxDiffChars || 48000);
    } else if (mode === "review") {
      finalPrompt += buildDiffContext(opts.cwd, null, config.maxDiffChars || 48000);
    }
  }

  const { args, stdinData } = buildInvocation(peer, mode, finalPrompt, opts, resolved);
  const res = runBin(info, args, {
    cwd: opts.cwd,
    env,
    input: stdinData,
    encoding: "utf8",
    timeout,
    maxBuffer: 20 * 1024 * 1024,
  });

  if (res.error) {
    const code = classifyFailure(1, res.error.message || "", res.error.code);
    const msg =
      res.error.code === "ETIMEDOUT"
        ? `[${peer}] 调用超时（>${Math.round(timeout / 1000)} 秒）。可用 --timeout-sec 调大或缩小范围。`
        : `[${peer}] 启动失败: ${res.error.message}`;
    return { code, stdout: "", stderr: msg, resolved };
  }

  const stdout = (res.stdout || "").trim();
  const stderr = (res.stderr || "").trim();
  const code = classifyFailure(res.status ?? 1, `${stdout}\n${stderr}`, null);
  return { code, stdout, stderr, resolved };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = loadConfig();

  if (opts.check) {
    checkPeer(opts.peer, config);
    return;
  }

  const currentHop = Number(process.env.PAIR_AGENT_HOP || "0");
  if (currentHop >= 1) {
    console.error("拒绝嵌套互调（PAIR_AGENT_HOP 已置位）：当前会话已被另一引擎调起，请直接完成本轮答复。");
    process.exit(6);
  }

  if (opts.mode === "delegate" && opts.paths.length > 0) {
    const dirty = getGitDirtyFiles(opts.cwd);
    const hits = findOverlappingPaths(dirty, opts.paths);
    if (hits.length > 0) {
      console.error(
        `拒绝派活（文件重叠，防并行冲突）：\n` +
          hits.map((h) => `  当前未提交改动 ${h.dirty} ↔ 拟派发路径 ${h.target}`).join("\n"),
      );
      process.exit(7);
    }
  }

  const rawPrompt = readPrompt(opts);
  const env = { ...process.env, PAIR_AGENT_HOP: String(currentHop + 1) };

  const first = executeOnce(opts.peer, opts.mode, rawPrompt, opts, config, env);
  if (first.code === 0) {
    console.log(`[pair-agent] target=${opts.peer} mode=${opts.mode} model=${first.resolved.model || "default"} effort=${first.resolved.effort}`);
    if (first.stdout) console.log(first.stdout);
    return;
  }

  const fb = pickFallbackPeer(opts.peer, opts);
  if (fb && [3, 4, 5].includes(first.code)) {
    const reasonTag = first.code === 3 ? "未登录/认证过期" : first.code === 4 ? "额度耗尽/限流" : "执行异常";
    const weakNote = fb.weak ? "（弱审：同引擎干净上下文）" : "（异构降级）";
    console.error(`[pair-agent] ${opts.peer} 不可用（code=${first.code}, ${reasonTag}）→ 自动改由 ${fb.peer} 兜底${weakNote}`);

    const second = executeOnce(fb.peer, opts.mode, rawPrompt, { ...opts, model: null }, config, env);
    if (second.code === 0) {
      console.log(
        `[pair-agent] target=${fb.peer} (fallback-from=${opts.peer}${fb.weak ? ", weak-same-engine" : ""}) mode=${opts.mode} model=${second.resolved.model || "default"} effort=${second.resolved.effort}`,
      );
      if (second.stdout) console.log(second.stdout);
      return;
    }
    console.error(`[pair-agent] 兜底引擎 ${fb.peer} 也失败（code=${second.code}）：\n${second.stderr || second.stdout}`);
    process.exit(second.code);
  }

  if (opts.mode === "delegate") {
    console.error(`[pair-agent] delegate 失败（code=${first.code}）。为防止半成品冲突，已禁止自动重派；请先检查目标分支与工作区现状后再决定是否接手。`);
  }
  if (first.stdout) console.log(first.stdout);
  if (first.stderr) console.error(first.stderr);
  process.exit(first.code);
}

const isMain =
  Boolean(process.argv[1]) &&
  fs.realpathSync(process.argv[1]).toLowerCase() ===
    fs.realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) main();

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const HOOK_SCRIPT = path.resolve("plugins/rule-keeper/hooks/agy-ledger.mjs");

function runHook(payload, extraEnv = {}) {
  const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
  assert.equal(res.status, 0, `hook exited with ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function getInjectedText(out) {
  return out?.injectSteps?.[0]?.systemMessage?.systemMessage || "";
}

test("SessionStart: completely silent in a project without active-context or state files", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-empty-"));
  try {
    fs.mkdirSync(path.join(tmp, ".git"));
    const out = runHook({
      hookEventName: "SessionStart",
      conversationId: uid("empty"),
      cwd: tmp,
      workspacePaths: [tmp],
    });
    assert.deepEqual(out, {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SessionStart: zero-config fallback injects short PROJECT_STATE.md directly", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-short-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "PROJECT_STATE.md"),
      "# 状态\n\n## 当前成果\n- 指标已达标\n\n## 待办\n- [ ] 复核边界条件\n",
      "utf8",
    );
    const out = runHook({
      hookEventName: "SessionStart",
      conversationId: uid("short"),
      cwd: tmp,
      workspacePaths: [tmp],
    });
    const text = getInjectedText(out);
    assert.match(text, /PROJECT_STATE\.md/);
    assert.match(text, /复核边界条件/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SessionStart: builds navigation card from active-context.local.txt and active-context.txt", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-multi-"));
  try {
    fs.mkdirSync(path.join(tmp, ".agents"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "work", "v3"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "docs"), { recursive: true });

    fs.writeFileSync(
      path.join(tmp, "work", "v3", "PLAYBOOK.md"),
      "# 防坑手册\n\n## 一、视频通道禁区\n- [×2] 禁传 Base64\n\n## 二、音频红线\n- 严禁正弦波\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmp, "docs", "CHECKLIST.md"),
      "# 总待办\n\n## 按 V3_MASTER_CHECKLIST.md 推进\n- [ ] 模块 2-0 调研\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmp, ".agents", "active-context.local.txt"),
      "# local pointers\nwork/v3/PLAYBOOK.md | 经验与防坑\nwork/v3/MISSING.md | 不存在应跳过\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmp, ".agents", "active-context.txt"),
      "docs/CHECKLIST.md | 阶段待办\nwork/v3/PLAYBOOK.md | 重复应去重\n",
      "utf8",
    );

    const out = runHook({
      hookEventName: "SessionStart",
      conversationId: uid("multi"),
      cwd: tmp,
      workspacePaths: [tmp],
    });
    const text = getInjectedText(out);
    assert.match(text, /项目必查导航卡/);
    assert.match(text, /work\/v3\/PLAYBOOK\.md（经验与防坑/);
    assert.match(text, /节纲：防坑手册 \/ 一、视频通道禁区 \/ 二、音频红线/);
    assert.match(text, /含达 2 次踩坑候选/);
    assert.match(text, /docs\/CHECKLIST\.md（阶段待办/);
    assert.match(text, /V3_MASTER_CHECKLIST\.md/);
    assert.doesNotMatch(text, /MISSING\.md/);
    assert.equal(text.match(/work\/v3\/PLAYBOOK\.md/g)?.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SessionStart: warns when .agents/STATE.md exceeds 80 lines", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-bloat-"));
  try {
    fs.mkdirSync(path.join(tmp, ".agents"), { recursive: true });
    const longLines = ["# 活台账", "## 待办", ...Array.from({ length: 85 }, (_, i) => `- item ${i}`)];
    fs.writeFileSync(path.join(tmp, ".agents", "STATE.md"), longLines.join("\n"), "utf8");

    const out = runHook({
      hookEventName: "SessionStart",
      conversationId: uid("bloat"),
      cwd: tmp,
      workspacePaths: [tmp],
    });
    const text = getInjectedText(out);
    assert.match(text, /超 80 行上限/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("PreInvocation: re-pins navigation card on plan/exec prompts with same-turn dedup and cooldown", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-repin-"));
  try {
    fs.mkdirSync(path.join(tmp, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".agents", "STATE.md"), "# 台账\n## 犯过的错\n- 别重踩\n", "utf8");
    const cid = uid("repin");

    // invocationNum < 3: silent (SessionStart just ran)
    assert.deepEqual(
      runHook({
        hookEventName: "PreInvocation",
        conversationId: cid,
        cwd: tmp,
        invocationNum: 2,
        lastUserInput: "帮我写实现方案",
      }),
      {},
    );

    // invocationNum = 3 with plan intent: triggers
    const hit1 = runHook({
      hookEventName: "PreInvocation",
      conversationId: cid,
      cwd: tmp,
      invocationNum: 3,
      lastUserInput: "帮我写实现方案",
    });
    assert.match(getInjectedText(hit1), /写方案\/开工前防漏查/);
    assert.match(getInjectedText(hit1), /\.agents\/STATE\.md/);

    // Same user input inside tool-call loop: silent
    assert.deepEqual(
      runHook({
        hookEventName: "PreInvocation",
        conversationId: cid,
        cwd: tmp,
        invocationNum: 4,
        lastUserInput: "帮我写实现方案",
      }),
      {},
    );

    // Different plan prompt still inside cooldown (< 5 invocations): silent
    assert.deepEqual(
      runHook({
        hookEventName: "PreInvocation",
        conversationId: cid,
        cwd: tmp,
        invocationNum: 6,
        lastUserInput: "那开始重构这一块吧",
      }),
      {},
    );

    // Casual non-plan question after cooldown: silent
    assert.deepEqual(
      runHook({
        hookEventName: "PreInvocation",
        conversationId: cid,
        cwd: tmp,
        invocationNum: 10,
        lastUserInput: "这个报错什么意思？",
      }),
      {},
    );

    // New plan prompt after cooldown: triggers again
    const hit2 = runHook({
      hookEventName: "PreInvocation",
      conversationId: cid,
      cwd: tmp,
      invocationNum: 11,
      lastUserInput: "接下来设计 Phase 2 方案",
    });
    assert.match(getInjectedText(hit2), /写方案\/开工前防漏查/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("PreInvocation: fires compact-guard watermark once per threshold based on transcript file size", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-wm-"));
  try {
    fs.mkdirSync(path.join(tmp, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".agents", "STATE.md"), "# 台账\n", "utf8");
    const transcript = path.join(tmp, "transcript.jsonl");
    const cid = uid("wm");
    const env = { RULE_KEEPER_WATERMARKS_MB: "0.001,0.003" }; // ~1 KB and ~3 KB

    // Below threshold: silent
    fs.writeFileSync(transcript, "a".repeat(500), "utf8");
    assert.deepEqual(
      runHook(
        {
          hookEventName: "PreInvocation",
          conversationId: cid,
          cwd: tmp,
          invocationNum: 2,
          lastUserInput: "继续",
          transcriptPath: transcript,
        },
        env,
      ),
      {},
    );

    // Cross tier 1 (~1.5 KB): fires once
    fs.writeFileSync(transcript, "a".repeat(1500), "utf8");
    const wm1 = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: cid,
        cwd: tmp,
        invocationNum: 3,
        lastUserInput: "继续",
        transcriptPath: transcript,
      },
      env,
    );
    assert.match(getInjectedText(wm1), /压缩前防失忆/);
    assert.match(getInjectedText(wm1), /\.agents\/STATE\.md/);

    // Same size on next turn: silent
    assert.deepEqual(
      runHook(
        {
          hookEventName: "PreInvocation",
          conversationId: cid,
          cwd: tmp,
          invocationNum: 4,
          lastUserInput: "继续",
          transcriptPath: transcript,
        },
        env,
      ),
      {},
    );

    // Cross tier 2 (~3.5 KB): fires once more
    fs.writeFileSync(transcript, "a".repeat(3500), "utf8");
    const wm2 = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: cid,
        cwd: tmp,
        invocationNum: 5,
        lastUserInput: "继续",
        transcriptPath: transcript,
      },
      env,
    );
    assert.match(getInjectedText(wm2), /压缩前防失忆/);

    // Still silent afterwards
    assert.deepEqual(
      runHook(
        {
          hookEventName: "PreInvocation",
          conversationId: cid,
          cwd: tmp,
          invocationNum: 6,
          lastUserInput: "继续",
          transcriptPath: transcript,
        },
        env,
      ),
      {},
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const HOOK_SCRIPT = path.resolve("plugins/rule-keeper/hooks/remind.mjs");

function runHook(payload, cwd = process.cwd()) {
  const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    cwd,
  });
  assert.equal(res.status, 0, `hook exited with ${res.status}: ${res.stderr}`);
  return res.stdout.trim();
}

function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

test("Claude Code: reminds once on CLAUDE.md and ignores normal code", () => {
  const sid = uid("claude");
  const ruleOut1 = runHook({
    session_id: sid,
    tool_input: { file_path: "C:/repo/CLAUDE.md" },
  });
  const parsed1 = JSON.parse(ruleOut1);
  assert.equal(parsed1.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.match(parsed1.hookSpecificOutput.additionalContext, /change-rules/);
  assert.match(parsed1.hookSpecificOutput.additionalContext, /Playbook/);
  assert.match(parsed1.hookSpecificOutput.additionalContext, /空话/);
  assert.match(parsed1.hookSpecificOutput.additionalContext, /Delta/);
  assert.match(parsed1.hookSpecificOutput.additionalContext, /晋升/);

  // Same file in same session should not repeat
  const ruleOut2 = runHook({
    session_id: sid,
    tool_input: { file_path: "C:/repo/CLAUDE.md" },
  });
  assert.equal(ruleOut2, "");

  // Normal file should produce empty stdout
  const codeOut = runHook({
    session_id: sid,
    tool_input: { file_path: "C:/repo/src/app.py" },
  });
  assert.equal(codeOut, "");
});

test("Antigravity: returns allow+reason once on GEMINI.md and Codex AGENTS.md, silent allow on normal file", () => {
  const cid = uid("agy");
  const out1 = runHook({
    conversationId: cid,
    workspacePaths: ["C:/repo"],
    toolCall: {
      id: "t1",
      name: "edit_file",
      args: { Path: "C:\\Users\\demo\\.gemini\\config\\GEMINI.md" },
    },
  });
  const p1 = JSON.parse(out1);
  assert.equal(p1.decision, "allow");
  assert.match(p1.reason, /GEMINI\.md/);
  assert.match(p1.reason, /三层|作用域/);
  assert.match(p1.reason, /Playbook/);
  assert.match(p1.reason, /空话/);
  assert.match(p1.reason, /Delta/);
  assert.match(p1.reason, /晋升/);

  // Second edit to same file returns allow without duplicate reason
  const out2 = runHook({
    conversationId: cid,
    workspacePaths: ["C:/repo"],
    toolCall: {
      id: "t2",
      name: "edit_file",
      args: { Path: "C:\\Users\\demo\\.gemini\\config\\GEMINI.md" },
    },
  });
  assert.deepEqual(JSON.parse(out2), { decision: "allow" });

  // Another assistant's global file should also trigger
  const out3 = runHook({
    conversationId: cid,
    workspacePaths: ["C:/repo"],
    toolCall: {
      id: "t3",
      name: "write_file",
      args: { Path: "C:\\Users\\demo\\.codex\\AGENTS.md" },
    },
  });
  const p3 = JSON.parse(out3);
  assert.equal(p3.decision, "allow");
  assert.match(p3.reason, /AGENTS\.md/);

  // Normal code file should return silent allow
  const codeOut = runHook({
    conversationId: cid,
    workspacePaths: ["C:/repo"],
    toolCall: {
      id: "t4",
      name: "edit_file",
      args: { Path: "C:\\repo\\src\\index.ts" },
    },
  });
  assert.deepEqual(JSON.parse(codeOut), { decision: "allow" });
});

test("Supports .agents/rules/ and .agents/rule-files.txt discovery", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rk-test-"));
  try {
    fs.mkdirSync(path.join(tmp, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".agents", "rule-files.txt"), "# custom\n规矩.md\n", "utf8");
    const target = path.join(tmp, "docs", "规矩.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });

    const cid = uid("agy-custom");
    const customOut = runHook({
      conversationId: cid,
      workspacePaths: [tmp],
      toolCall: { id: "t1", name: "edit_file", args: { Path: target } },
    });
    const parsed = JSON.parse(customOut);
    assert.equal(parsed.decision, "allow");
    assert.match(parsed.reason, /规矩\.md/);

    const rulesDirOut = runHook({
      conversationId: cid,
      workspacePaths: [tmp],
      toolCall: {
        id: "t2",
        name: "write_file",
        args: { Path: path.join(tmp, ".agents", "rules", "style.md") },
      },
    });
    const parsedDir = JSON.parse(rulesDirOut);
    assert.equal(parsedDir.decision, "allow");
    assert.match(parsedDir.reason, /style\.md/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Supports .agents/active-context.local.txt (with role suffix) and STATE.md", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rk-active-"));
  try {
    fs.mkdirSync(path.join(tmp, ".agents"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "work", "v3"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, ".agents", "active-context.local.txt"),
      "work/v3/PLAYBOOK.md | 经验与防坑\n",
      "utf8",
    );
    const playbook = path.join(tmp, "work", "v3", "PLAYBOOK.md");
    const stateFile = path.join(tmp, ".agents", "STATE.md");
    const cid = uid("agy-active");

    const out1 = runHook({
      conversationId: cid,
      workspacePaths: [tmp],
      toolCall: { id: "t1", name: "edit_file", args: { Path: playbook } },
    });
    const p1 = JSON.parse(out1);
    assert.equal(p1.decision, "allow");
    assert.match(p1.reason, /PLAYBOOK\.md/);

    const out2 = runHook({
      conversationId: cid,
      workspacePaths: [tmp],
      toolCall: { id: "t2", name: "edit_file", args: { Path: stateFile } },
    });
    const p2 = JSON.parse(out2);
    assert.equal(p2.decision, "allow");
    assert.match(p2.reason, /STATE\.md/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

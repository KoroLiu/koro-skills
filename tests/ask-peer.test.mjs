import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildInvocation,
  classifyFailure,
  findOverlappingPaths,
  loadConfig,
  pickFallbackPeer,
  resolveModelAndEffort,
} from "../skills/pair-agent/scripts/ask-peer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, "..", "skills", "pair-agent", "scripts", "ask-peer.mjs");

test("peer.config.json resolves effort by mode (consult=medium, review/delegate=high)", () => {
  const cfg = loadConfig();

  assert.deepEqual(resolveModelAndEffort("claude", "consult", {}, cfg, {}), {
    model: "opus",
    effort: "medium",
  });
  assert.deepEqual(resolveModelAndEffort("claude", "review", {}, cfg, {}), {
    model: "opus",
    effort: "high",
  });
  assert.deepEqual(resolveModelAndEffort("agy", "consult", {}, cfg, {}), {
    model: "gemini-4-neon-medium",
    effort: "medium",
  });
  assert.deepEqual(resolveModelAndEffort("agy", "delegate", {}, cfg, {}), {
    model: "gemini-4-neon-high",
    effort: "high",
  });
  assert.deepEqual(resolveModelAndEffort("codex", "review", {}, cfg, {}), {
    model: "gpt-6-astra",
    effort: "high",
  });

  assert.deepEqual(
    resolveModelAndEffort("codex", "consult", { effort: "high", model: "custom-m" }, cfg, {
      PAIR_AGENT_CODEX_MODEL: "env-m",
    }),
    { model: "custom-m", effort: "high" },
  );
});

test("buildInvocation builds correct CLI args for codex review, consult, delegate", () => {
  // Native codex review (no custom prompt -> uses --base without trailing '-')
  const revNative = buildInvocation(
    "codex",
    "review",
    "",
    { cwd: "/repo", base: "main" },
    { model: "gpt-6-astra", effort: "high" },
  );
  assert.deepEqual(revNative.args, [
    "exec",
    "review",
    "--ephemeral",
    "-m",
    "gpt-6-astra",
    "-c",
    'model_reasoning_effort="high"',
    "--base",
    "main",
  ]);
  assert.equal(revNative.stdinData, "");

  // Custom review prompt -> uses read-only codex exec with diff in stdin (avoids --base + [PROMPT] CLI conflict)
  const revCustom = buildInvocation(
    "codex",
    "review",
    "check bugs",
    { cwd: "/repo", base: "main" },
    { model: "gpt-6-astra", effort: "high" },
  );
  assert.deepEqual(revCustom.args, [
    "exec",
    "--ephemeral",
    "-m",
    "gpt-6-astra",
    "-c",
    'model_reasoning_effort="high"',
    "-s",
    "read-only",
    "-C",
    "/repo",
    "-",
  ]);
  assert.equal(revCustom.stdinData, "check bugs");

  const cons = buildInvocation(
    "codex",
    "consult",
    "question",
    { cwd: "/repo" },
    { model: "gpt-6-astra", effort: "medium" },
  );
  assert.ok(cons.args.includes("-s") && cons.args.includes("read-only"));

  const del = buildInvocation(
    "codex",
    "delegate",
    "add tests",
    { cwd: "/repo" },
    { model: "gpt-6-astra", effort: "high" },
  );
  assert.ok(del.args.includes("-s") && del.args.includes("workspace-write"));
});

test("classifyFailure maps auth (3), quota/rate-limit (4), and generic errors (5)", () => {
  assert.equal(classifyFailure(0, "Review mentions 429 rate limit and unauthorized", null), 0);
  assert.equal(classifyFailure(1, "OAuth session expired", null), 3);
  assert.equal(classifyFailure(1, "Error 429: rate limit exceeded", null), 4);
  assert.equal(classifyFailure(1, "You exceeded your current quota", null), 4);
  assert.equal(classifyFailure(1, "random crash", null), 5);
  assert.equal(classifyFailure(1, "", "ETIMEDOUT"), 5);
});

test("pickFallbackPeer auto-falls back for readonly modes only, never for delegate", () => {
  assert.deepEqual(pickFallbackPeer("codex", { mode: "review", caller: "agy" }), {
    peer: "claude",
    weak: false,
  });
  assert.deepEqual(pickFallbackPeer("codex", { mode: "consult", caller: "claude" }), {
    peer: "agy",
    weak: false,
  });
  assert.equal(pickFallbackPeer("codex", { mode: "delegate", caller: "agy" }), null);
  assert.equal(pickFallbackPeer("codex", { mode: "review", caller: "agy", noFallback: true }), null);
});

test("findOverlappingPaths catches exact match and parent/child folder overlap", () => {
  const hits = findOverlappingPaths(
    ["backend/core/credits/_ledger.py", "README.md"],
    ["backend/core/credits", "tests/modules/test_ops.py"],
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].dirty, "backend/core/credits/_ledger.py");
});

test("PAIR_AGENT_HOP blocks nested recursion with exit code 6", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "codex", "--mode", "consult", "--prompt", "hi"], {
    encoding: "utf8",
    env: { ...process.env, PAIR_AGENT_HOP: "1" },
  });
  assert.equal(res.status, 6);
  assert.match(res.stderr, /PAIR_AGENT_HOP/);
});

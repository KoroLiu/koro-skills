// sync-local 测试：用临时 HOME 和仓库副本跑，绝不碰本机真实目录和真实仓库。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const REPO_ONLY = "repo-only.txt";

function makeSandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "koro-sync-"));
  const repo = path.join(base, "repo");
  const home = path.join(base, "home");
  for (const dir of ["scripts", "plugins"]) {
    fs.cpSync(path.join(ROOT, dir), path.join(repo, dir), { recursive: true });
  }
  // 哨兵：同步不会复制它，所以仓库目录一旦被误删，它就回不来
  fs.writeFileSync(path.join(repo, "plugins", "rule-keeper", REPO_ONLY), "");
  const demoSkill = path.join(repo, "skills", "demo-skill");
  fs.mkdirSync(demoSkill, { recursive: true });
  fs.writeFileSync(path.join(demoSkill, "SKILL.md"), "---\nname: demo-skill\n---\n# Demo\n");
  fs.mkdirSync(home, { recursive: true });
  const run = (...args) =>
    spawnSync(process.execPath, [path.join(repo, "scripts", "sync-local.mjs"), ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
  return { base, repo, home, run };
}

test("sync copies skills and rule-keeper, then --check reports drift", () => {
  const sb = makeSandbox();
  try {
    assert.equal(sb.run("--check").status, 1, "empty home should be reported as missing");
    const sync = sb.run();
    assert.equal(sync.status, 0, sync.stderr);
    const skillFile = path.join(sb.home, ".claude", "skills", "demo-skill", "SKILL.md");
    assert.ok(fs.existsSync(skillFile));
    // change-rules 已退役：同步后本机不该再有它的提醒钩子和 skill
    assert.ok(!fs.existsSync(path.join(sb.home, ".gemini", "config", "plugins", "rule-keeper", "hooks", "remind.mjs")));
    assert.ok(!fs.existsSync(path.join(sb.home, ".gemini", "config", "plugins", "rule-keeper", "skills")));
    assert.ok(fs.existsSync(path.join(sb.home, ".gemini", "config", "plugins", "rule-keeper", "hooks", "agy-ledger.mjs")));
    assert.equal(sb.run("--check").status, 0);

    fs.appendFileSync(path.join(sb.repo, "skills", "demo-skill", "SKILL.md"), "\n改了一行\n");
    const drift = sb.run("--check");
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /SKILL\.md/);
  } finally {
    fs.rmSync(sb.base, { recursive: true, force: true });
  }
});

test("sync never deletes repo files reached through junctions", () => {
  const sb = makeSandbox();
  try {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.mkdirSync(path.join(sb.home, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(sb.home, ".gemini", "config"), { recursive: true });
    fs.symlinkSync(path.join(sb.repo, "skills"), path.join(sb.home, ".claude", "skills"), linkType);
    fs.symlinkSync(path.join(sb.repo, "plugins"), path.join(sb.home, ".gemini", "config", "plugins"), linkType);

    const res = sb.run();
    assert.equal(res.status, 1, "should refuse the rule-keeper target that is inside the repo");
    assert.match(res.stderr, /拒绝覆盖/);
    assert.ok(fs.existsSync(path.join(sb.repo, "skills", "demo-skill", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(sb.repo, "plugins", "rule-keeper", REPO_ONLY)));
  } finally {
    fs.rmSync(sb.base, { recursive: true, force: true });
  }
});

test("--check flags leftover files and junctioned skill folders", () => {
  const sb = makeSandbox();
  try {
    assert.equal(sb.run().status, 0);
    const installed = path.join(sb.home, ".claude", "skills", "demo-skill");
    fs.writeFileSync(path.join(installed, "old-script.mjs"), "old");
    const extra = sb.run("--check");
    assert.equal(extra.status, 1);
    assert.match(extra.stderr, /old-script\.mjs/);

    fs.rmSync(installed, { recursive: true, force: true });
    fs.symlinkSync(path.join(sb.repo, "skills", "demo-skill"), installed, process.platform === "win32" ? "junction" : "dir");
    const linked = sb.run("--check");
    assert.equal(linked.status, 1);
    assert.match(linked.stderr, /链接/);
  } finally {
    fs.rmSync(sb.base, { recursive: true, force: true });
  }
});

test("sync from a worktree refuses targets inside the main checkout", () => {
  const sb = makeSandbox();
  const git = (...args) => spawnSync("git", args, { cwd: sb.repo, encoding: "utf8" });
  try {
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    const wt = path.join(sb.base, "wt");
    assert.equal(git("worktree", "add", "-q", wt).status, 0);

    fs.mkdirSync(path.join(sb.home, ".gemini", "config"), { recursive: true });
    fs.symlinkSync(path.join(sb.repo, "plugins"), path.join(sb.home, ".gemini", "config", "plugins"), process.platform === "win32" ? "junction" : "dir");
    const res = spawnSync(process.execPath, [path.join(wt, "scripts", "sync-local.mjs")], {
      encoding: "utf8",
      env: { ...process.env, HOME: sb.home, USERPROFILE: sb.home },
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /拒绝覆盖/);
    assert.ok(fs.existsSync(path.join(sb.repo, "plugins", "rule-keeper", REPO_ONLY)));
  } finally {
    fs.rmSync(sb.base, { recursive: true, force: true });
  }
});

// sync-local 测试：用临时 HOME 和仓库副本跑，绝不碰本机真实目录和真实仓库。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeSandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "koro-sync-"));
  const repo = path.join(base, "repo");
  const home = path.join(base, "home");
  for (const dir of ["scripts", "skills", "plugins"]) {
    fs.cpSync(path.join(ROOT, dir), path.join(repo, dir), { recursive: true });
  }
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
    const skillFile = path.join(sb.home, ".claude", "skills", "pair-agent", "SKILL.md");
    assert.ok(fs.existsSync(skillFile));
    assert.ok(fs.existsSync(path.join(sb.home, ".gemini", "config", "plugins", "rule-keeper", "hooks", "remind.mjs")));
    assert.equal(sb.run("--check").status, 0);

    fs.appendFileSync(path.join(sb.repo, "skills", "pair-agent", "SKILL.md"), "\n改了一行\n");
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
    assert.ok(fs.existsSync(path.join(sb.repo, "skills", "pair-agent", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(sb.repo, "plugins", "rule-keeper", ".claude-plugin", "plugin.json")));
  } finally {
    fs.rmSync(sb.base, { recursive: true, force: true });
  }
});

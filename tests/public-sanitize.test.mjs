// 公开仓库脱敏硬检查：每次跑测试自动扫描全仓，防止本机个人路径、用户名、私钥或 API Key 混入公开库。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF = path.resolve(fileURLToPath(import.meta.url));
const SKIP_DIRS = new Set([".git", "node_modules"]);
const SKIP_PATHS = new Set([path.join(ROOT, ".claude", "worktrees")]);

const FORBIDDEN = [
  { name: "Windows personal user path", re: /[A-Za-z]:\\Users\\(?!demo\\|your-user\\)[^\\\s"'`]+/ },
  { name: "Unix personal home path", re: /\/(?:Users|home)\/(?!demo\/|your-user\/|runner\/)[^\/\s"'`]+/ },
  { name: "Hardcoded local drive path (D:-Z:)", re: /\b[D-Zd-z]:\\[^\\\s"'`]+/ },
  { name: "Private key header", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "API key or token literal", re: /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/ },
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (SKIP_PATHS.has(full)) continue;
    if (entry.isDirectory()) walk(full, out);
    else if (full !== SELF) out.push(full);
  }
  return out;
}

test("Public repo contains no personal paths or secret literals", () => {
  const files = walk(ROOT);
  const violations = [];

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    for (const rule of FORBIDDEN) {
      const match = content.match(rule.re);
      if (match) {
        violations.push(`${rel} 命中 [${rule.name}]: ${match[0]}`);
      }
    }
  }

  assert.deepEqual(violations, [], `公开仓库脱敏检查未通过:\n${violations.join("\n")}`);
});

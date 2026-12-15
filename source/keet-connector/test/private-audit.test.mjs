import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditStatus } from "../../../scripts/audit-dependencies.mjs";

const root = new URL("../../../", import.meta.url);
function fixture(level) {
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
  const vulnerabilities = {};
  if (level) {
    counts[level] = counts.total = 1;
    vulnerabilities.sensitive = { severity: level, name: "fixture-private-package", via: [{ title: "fixture-advisory" }] };
  }
  return JSON.stringify({ auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: counts } });
}

test("audit preserves the high severity threshold and rejects unusable reports", () => {
  for (const level of [null, "low", "moderate"]) assert.equal(auditStatus({ status: 0, stdout: fixture(level) }), "pass");
  for (const level of ["high", "critical"]) assert.equal(auditStatus({ status: 0, stdout: fixture(level) }), "blocked");
  for (const stdout of ["invalid", "{}", '{"error":"registry"}', fixture("high").replace('"high":1','"high":0')]) {
    assert.equal(auditStatus({ status: 0, stdout }), "error");
  }
  assert.equal(auditStatus({ status: 1, stdout: fixture(null) }), "error");
});

test("weekly audit has no issue publisher or report output", () => {
  const workflow = readFileSync(new URL(".github/workflows/dependency-audit.yml", root), "utf8");
  assert.doesNotMatch(workflow, /issues:|gh issue|GITHUB_STEP_SUMMARY|GITHUB_OUTPUT|upload-artifact/);
  assert.match(workflow, /node scripts\/audit-dependencies.mjs/);
});

test("audit CLI keeps findings, registry errors and malformed data out of logs", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-test-"));
  try {
    const mock = join(dir, "npm");
    writeFileSync(mock, '#!/bin/sh\necho fixture-private-error >&2\necho "$REPORT"\nexit "$CODE"\n');
    chmodSync(mock, 0o700);
    for (const [report, code, expected] of [[fixture(null), 0, 0], [fixture("critical"), 0, 1],
      ["fixture-private-malformed", 0, 1], [fixture(null), 1, 1]]) {
      const result = spawnSync(process.execPath, ["scripts/audit-dependencies.mjs"], {
        cwd: root, encoding: "utf8", env: { PATH: dir, REPORT: report, CODE: String(code) },
      });
      assert.equal(result.status, expected);
      assert.doesNotMatch(result.stdout + result.stderr, /fixture-|sensitive/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

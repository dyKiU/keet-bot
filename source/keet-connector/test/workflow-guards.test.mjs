import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classifyRelease } from "../../../compat/report.mjs";

const root = new URL("../../../", import.meta.url);

// Exercise the workflow shell directly with local substitutes for network calls.
function runStep(workflow, marker, mocks, env) {
  const yaml = readFileSync(new URL(`.github/workflows/${workflow}.yml`, root), "utf8");
  const block = yaml.split(marker)[1]?.split("        run: |\n")[1]?.split(/\n(?=\S| {1,8}\S)/)[0];
  assert.ok(block, `missing workflow step ${marker}`);
  const dir = mkdtempSync(join(tmpdir(), "workflow-test-"));
  try {
    const output = join(dir, "output");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", mocks + "\n" + block.replace(/^          /gm, "")], {
      cwd: root, encoding: "utf8",
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: "/dev/null", ...env },
    });
    assert.ifError(result.error);
    if (result.status === 0) result.outputs = readFileSync(output, "utf8");
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("pin PRs require the tested worker while discovery accepts a new build", () => {
  const pin = JSON.parse(readFileSync(new URL("compat/linux-x64.json", root)));
  const other = { ...pin, workerSha256: (pin.workerSha256 === "a".repeat(64) ? "b" : "a").repeat(64) };
  const check = (candidate, event = "pull_request") => runStep("upstream", "id: candidate",
    'bash() { echo "$REPORT"; }', {
      GITHUB_EVENT_NAME: event, GITHUB_HEAD_REF: "keet/pin-" + pin.archiveSha256,
      REPORT: JSON.stringify(classifyRelease(candidate, pin, pin)),
    });
  assert.equal(check(pin).status, 0);
  const mismatch = check(other);
  assert.match(mismatch.stdout, /::error::/);
  assert.equal(mismatch.status, 1);
  assert.equal(check(other, "schedule").status, 0);
});

test("audit distinguishes findings from operational errors and malformed responses", () => {
  const audit = (data, code = 0) => runStep("dependency-audit", "id: audit",
    'npm() { echo "$REPORT"; return "$CODE"; }', { REPORT: JSON.stringify(data), CODE: String(code) });
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
  const report = { auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: counts } };
  const clean = audit(report);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.outputs, /high_or_critical=0/);
  assert.notEqual(audit(report, 1).status, 0);
  assert.notEqual(audit({ error: "registry unavailable" }).status, 0);
  assert.notEqual(audit({ ...report, metadata: { vulnerabilities: {} } }).status, 0);
  counts.high = counts.total = 1;
  report.vulnerabilities.example = { severity: "high", name: "example" };
  const findings = audit(report);
  assert.equal(findings.status, 0, findings.stderr);
  assert.match(findings.outputs, /high_or_critical=2/);
});

test("audit alerts create or update the exact tracking issue and fail the job", () => {
  const alert = issues => runStep("dependency-audit", "name: Report high or critical vulnerabilities", `
    gh() {
      if [[ "$2" == list ]]; then
        [[ "$*" != *--arg* ]] || return 2
        echo "$ISSUES"
      else
        echo "$@"
      fi
    }`, {
    ISSUES: JSON.stringify(issues), MARKDOWN: "test", GITHUB_REPOSITORY: "example/test", GITHUB_RUN_ID: "1",
  });
  const issues = [{ number: 2, title: "Dependency vulnerability alert (old)" }];
  const created = alert(issues);
  assert.equal(created.status, 1);
  assert.match(created.stdout, /^issue create /);
  const updated = alert([...issues, { number: 3, title: "Dependency vulnerability alert" }]);
  assert.equal(updated.status, 1);
  assert.match(updated.stdout, /^issue comment 3 /);
});

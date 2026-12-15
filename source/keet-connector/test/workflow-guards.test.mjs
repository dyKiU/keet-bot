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
    'node() { echo "$REPORT"; }', {
      GITHUB_EVENT_NAME: event, GITHUB_HEAD_REF: "keet/pin-" + pin.archiveSha256,
      REPORT: JSON.stringify(classifyRelease(candidate, pin, pin)),
    });
  assert.equal(check(pin).status, 0);
  const mismatch = check(other);
  assert.match(mismatch.stdout, /::error::/);
  assert.equal(mismatch.status, 1);
  assert.equal(check(other, "schedule").status, 0);
});

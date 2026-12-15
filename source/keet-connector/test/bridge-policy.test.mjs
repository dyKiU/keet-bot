import test from "node:test";
import assert from "node:assert/strict";
import { bridgeChange, matchesRun } from "../../../scripts/bridge-policy.mjs";

const owner = { id: 127620445, login: "dyKiU" };
const agent = { id: 199161495, login: "cursoragent" };
const repo = { full_name: "dyKiU/keet-bot" };
const sha = "1".repeat(40);
const pr = { user: owner, state: "open", mergeable: true, commits: 1, changed_files: 1,
  head: { repo, ref: "cursor/repair", sha }, base: { repo, ref: "main" }, html_url: "https://github.com/dyKiU/keet-bot/pull/42" };
const file = { filename: "source/keet-connector/src/keet/adapter.ts", status: "modified" };
function check(user, verified, change = {}, f = file) {
  return bridgeChange(repo.full_name, { ...pr, ...change }, [{ sha, author: user, committer: user,
    parents: [{}], commit: { verification: { verified } } }], [f], sha);
}

test("bridge eligibility excludes untrusted actors, drafts, forks and configuration changes", () => {
  assert.equal(check(owner, false), "owner");
  assert.equal(check(agent, true), "cursor");
  assert.equal(check(agent, false), undefined);
  assert.equal(check({ ...agent, id: 1 }, true), undefined);
  assert.equal(check(agent, true, { user: agent }), undefined);
  assert.equal(check(owner, true, { draft: true }), undefined);
  assert.equal(check(owner, true, { head: { ...pr.head, repo: null } }), undefined);
  assert.equal(check(owner, true, {}, { ...file, filename: ".github/workflows/ci.yml" }), undefined);
});

test("a completed Cursor run must identify this repository, branch and PR", () => {
  const branch = { repoUrl: "github.com/dyKiU/keet-bot", branch: pr.head.ref, prUrl: pr.html_url };
  const run = { status: "FINISHED", git: { branches: [branch] } };
  assert.ok(matchesRun(run, pr));
  assert.ok(!matchesRun({ ...run, status: "RUNNING" }, pr));
  for (const field of Object.keys(branch)) {
    assert.ok(!matchesRun({ ...run, git: { branches: [{ ...branch, [field]: "other" }] } }, pr));
  }
});

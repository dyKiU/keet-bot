import test from "node:test";
import assert from "node:assert/strict";
import { classify } from "../../../scripts/verify-dependabot.mjs";

const user = { login: "dependabot[bot]", type: "Bot", id: 49699333 };
const repo = { full_name: "owner/repo" };
const sha = "1".repeat(40);
const head = { sha, repo, ref: "dependabot/npm_and_yarn/source/keet-connector/typescript-7" };
const pr = { user, head, state: "open", base: { repo, ref: "main" }, mergeable: true, commits: 1, changed_files: 1 };
const commit = { sha, author: user, committer: { login: "web-flow" }, parents: [{}], commit: { verification: { verified: true } } };
const file = { filename: "source/keet-connector/package-lock.json", status: "modified" };
const check = (p = pr, f = file, c = commit, expected = sha) => classify(repo.full_name, p, [c], [f], expected);

test("only signed Dependabot updates to the matching package are eligible", () => {
  assert.equal(check(), "npm");
  for (const change of [{ draft: true }, { commits: 2 }, { user: { ...user, id: 1 } },
    { head: { ...head, repo: { full_name: "fork/repo" } } }]) assert.equal(check({ ...pr, ...change }), undefined);
  assert.equal(check(pr, file, { ...commit, author: null }), undefined);
  assert.equal(check(pr, file, commit, "0".repeat(40)), undefined);
  assert.equal(check(pr, { ...file, filename: "source/bridge-framework/package.json" }), undefined);
});

test("Actions updates may only repin existing actions to full SHAs", () => {
  const update = { ...pr, head: { ...head, ref: "dependabot/github_actions/actions/checkout-5" } };
  const workflow = { ...file, filename: ".github/workflows/ci.yml", additions: 1, deletions: 1,
    patch: `-      - uses: actions/checkout@${sha}\n+      - uses: actions/checkout@${"2".repeat(40)}` };
  assert.equal(check(update, workflow), "actions");
  assert.equal(check(update, { ...workflow, patch: workflow.patch + "\n+  run: echo extra" }), undefined);
  assert.equal(check(update, { ...workflow, patch: workflow.patch.replace("checkout", "other") }), undefined);
});

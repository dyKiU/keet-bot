import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluatePinPullRequest,
  validateCheckRuns,
  validatePinFileDiff,
} from "../../../scripts/verify-pin-pr.mjs";

const REPO = "dyKiU/keet-bot";
const PIN_APP = "dykiu-keet-pin-updates[bot]";
const OLD_ARCHIVE = "1".repeat(64);
const NEW_ARCHIVE = "738462a9a7effddecd353efb03fdbe160d67f5e1e7d358c01f33d24c104073f1";
const OLD_WORKER = "2".repeat(64);
const NEW_WORKER = "276e145f3776c40a27aab097171e9e41ff53ce0be0a7476c5d22f60e85163823";
const HEAD_SHA = "48ec18b6047c5a5918f1165799471aa5cf1813c3";

const basePinObj = {
  appVersion: "4.27.1",
  archiveSha256: OLD_ARCHIVE,
  workerSha256: OLD_WORKER,
  coreVersion: "4.27.3",
  abi: 41,
  requiredMethods: 20,
};

const headPinObj = {
  ...basePinObj,
  appVersion: "4.27.2",
  archiveSha256: NEW_ARCHIVE,
  workerSha256: NEW_WORKER,
};

function makeFixture(overrides = {}) {
  return {
    repository: REPO,
    expectedAuthor: PIN_APP,
    expectedHeadSha: HEAD_SHA,
    pr: {
      number: 4,
      state: "open",
      draft: false,
      mergeable: true,
      user: { login: PIN_APP, type: "Bot" },
      base: { ref: "main", sha: "b".repeat(40), repo: { full_name: REPO } },
      head: { ref: `keet/pin-${NEW_ARCHIVE}`, sha: HEAD_SHA, repo: { full_name: REPO } },
    },
    commits: [{ sha: HEAD_SHA, parents: [{ sha: "b".repeat(40) }] }],
    files: [{ filename: "compat/linux-x64.json", status: "modified" }],
    fileContents: {
      "compat/linux-x64.json": {
        base: JSON.stringify(basePinObj, null, 2) + "\n",
        head: JSON.stringify(headPinObj, null, 2) + "\n",
      },
    },
    checkRuns: [
      { id: 1, name: "tests", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      { id: 2, name: "qualify", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      { id: 3, name: "pin-refresh", status: "completed", conclusion: "skipped", app: { slug: "github-actions" } },
      { id: 4, name: "repair", status: "completed", conclusion: "skipped", app: { slug: "github-actions" } },
    ],
    ...overrides,
  };
}

test("accepts a valid Linux x64 pin-update PR", () => {
  const verdict = evaluatePinPullRequest(makeFixture());
  assert.equal(verdict.eligible, true);
  assert.equal(verdict.prNumber, 4);
  assert.equal(verdict.headSha, HEAD_SHA);
  assert.deepEqual(verdict.changedFiles, ["compat/linux-x64.json"]);
});

test("Linux checks cannot qualify Apple Silicon or mixed pins", () => {
  const fixture = makeFixture();
  const filename = "compat/darwin-arm64.json";
  const apple = { filename, status: "modified" };
  fixture.fileContents[filename] = fixture.fileContents["compat/linux-x64.json"];
  for (const files of [[apple], [...fixture.files, apple]]) {
    assert.equal(evaluatePinPullRequest({ ...fixture, files }).eligible, false);
  }
});

test("rejects non-pin branches, forks, drafts, and non-main bases", () => {
  const base = makeFixture();

  assert.equal(
    evaluatePinPullRequest({ ...base, pr: { ...base.pr, head: { ...base.pr.head, ref: "keet/pin-short" } } }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({ ...base, pr: { ...base.pr, head: { ...base.pr.head, ref: "cursor/repair-rpc" } } }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({
      ...base,
      pr: { ...base.pr, head: { ...base.pr.head, repo: { full_name: "attacker/keet-bot" } } },
    }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({ ...base, pr: { ...base.pr, draft: true } }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({ ...base, pr: { ...base.pr, base: { ...base.pr.base, ref: "release" } } }).eligible,
    false,
  );
});

test("rejects human authors, other bots, and non-bot expectedAuthor configuration", () => {
  const base = makeFixture();

  assert.equal(
    evaluatePinPullRequest({ ...base, pr: { ...base.pr, user: { login: "dyKiU", type: "User" } } }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({
      ...base,
      pr: { ...base.pr, user: { login: "dependabot[bot]", type: "Bot" } },
    }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({ ...base, expectedAuthor: "dyKiU" }).eligible,
    false,
  );
});

test("rejects repair-agent PRs and any non-pin file changes", () => {
  const base = makeFixture();

  assert.equal(
    evaluatePinPullRequest({
      ...base,
      files: [
        { filename: "compat/linux-x64.json", status: "modified" },
        { filename: "source/keet-connector/src/keet/keet418-rpc.ts", status: "modified" },
      ],
    }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({
      ...base,
      files: [{ filename: "compat/linux-x64.json", status: "renamed", previous_filename: "compat/old.json" }],
    }).eligible,
    false,
  );
});

test("rejects pin diffs that change abi, requiredMethods, add keys, or mismatch branch digest", () => {
  const baseRaw = JSON.stringify(basePinObj, null, 2);

  assert.equal(
    validatePinFileDiff("compat/linux-x64.json", baseRaw, JSON.stringify({ ...headPinObj, abi: 42 })).ok,
    false,
  );
  assert.equal(
    validatePinFileDiff("compat/linux-x64.json", baseRaw, JSON.stringify({ ...headPinObj, requiredMethods: 21 })).ok,
    false,
  );
  assert.equal(
    validatePinFileDiff("compat/linux-x64.json", baseRaw, JSON.stringify({ ...headPinObj, extra: true })).ok,
    false,
  );
  assert.equal(
    validatePinFileDiff("compat/linux-x64.json", baseRaw, baseRaw).ok,
    false,
  );

  const mismatched = makeFixture({
    fileContents: {
      "compat/linux-x64.json": {
        base: baseRaw,
        head: JSON.stringify({ ...headPinObj, archiveSha256: "f".repeat(64) }),
      },
    },
  });
  assert.equal(evaluatePinPullRequest(mismatched).eligible, false);
});

test("rejects multi-commit PRs, merge commits, and moved head SHAs", () => {
  const base = makeFixture();

  assert.equal(
    evaluatePinPullRequest({
      ...base,
      commits: [
        { sha: "a".repeat(40), parents: [{ sha: "b".repeat(40) }] },
        { sha: HEAD_SHA, parents: [{ sha: "a".repeat(40) }] },
      ],
    }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({
      ...base,
      commits: [{ sha: HEAD_SHA, parents: [{ sha: "b".repeat(40) }, { sha: "c".repeat(40) }] }],
    }).eligible,
    false,
  );
  assert.equal(
    evaluatePinPullRequest({ ...base, expectedHeadSha: "d".repeat(40) }).eligible,
    false,
  );
});

test("requires both tests and qualify from github-actions and handles re-runs", () => {
  assert.equal(
    validateCheckRuns([
      { id: 1, name: "tests", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
    ]).ok,
    false,
  );
  assert.equal(
    validateCheckRuns([
      { id: 1, name: "tests", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      { id: 2, name: "qualify", status: "in_progress", conclusion: null, app: { slug: "github-actions" } },
    ]).ok,
    false,
  );
  assert.equal(
    validateCheckRuns([
      { id: 1, name: "tests", status: "completed", conclusion: "success", app: { slug: "third-party-app" } },
      { id: 2, name: "qualify", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
    ]).ok,
    false,
  );
  assert.equal(
    validateCheckRuns([
      { id: 1, name: "tests", status: "completed", conclusion: "failure", app: { slug: "github-actions" } },
      { id: 2, name: "qualify", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      { id: 3, name: "tests", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
    ]).ok,
    true,
  );
  assert.equal(
    validateCheckRuns([
      { id: 1, name: "tests", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      { id: 2, name: "qualify", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      { id: 3, name: "extra-check", status: "completed", conclusion: "failure", app: { slug: "github-actions" } },
    ]).ok,
    false,
  );
});

test("each native pin needs its own successful qualification on the PR head", () => {
  for (const platform of ["darwin-arm64", "win32-x64"]) {
    const fixture = makeFixture();
    const filename = `compat/${platform}.json`;
    fixture.files = [{ filename, status: "modified" }];
    fixture.fileContents[filename] = fixture.fileContents["compat/linux-x64.json"];
    const check = fixture.checkRuns[1];
    check.name = "qualify-" + platform;
    assert.equal(evaluatePinPullRequest(fixture).eligible, true);
    check.conclusion = "skipped";
    assert.equal(evaluatePinPullRequest(fixture).eligible, false);
  }
});

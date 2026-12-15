import assert from "node:assert/strict";
import test from "node:test";
import { confirmed, discover } from "../../../scripts/discover.mjs";
import { available, coordinate } from "../../../scripts/repair.mjs";

const failure = (digit = "a") => ({ status: "incompatible", reason: "rpc-contract",
  candidate: { appVersion: "5.1.0", archiveSha256: digit.repeat(64), workerSha256: "f".repeat(64) } });
const blocked = { status: "blocked", reason: "swarm" };
const evidence = digit => JSON.stringify([failure(digit), failure(digit)]);
const env = { GITHUB_REPOSITORY: "dyKiU/keet-bot", GITHUB_REF: "refs/heads/main", GITHUB_SHA: "main-tip",
  GITHUB_EVENT_NAME: "schedule", GITHUB_RUN_ATTEMPT: "1", ENABLED: "true", DAILY: "1", MONTHLY: "20",
  CONFIRMATIONS: "2", CURSOR_API_KEY: "mock", LINUX: evidence("a") };
const today = "2026-03-21T06:00:00Z";

test("only matching contract failures qualify, even after a transient retry", () => {
  const probe = (...reports) => () => reports.shift();
  assert.deepEqual(discover(probe(failure(), failure()), true).evidence, [failure(), failure()]);
  assert.equal(discover(probe(failure()), false).evidence, undefined);
  assert.equal(discover(probe(blocked, failure()), true).evidence, undefined);
  assert.throws(() => discover(probe(failure(), blocked), true));
  assert.throws(() => confirmed([failure(), failure("b")]));
  assert.throws(() => confirmed([blocked, blocked]));
  assert.throws(() => confirmed([failure()]));
  const changed = failure();
  changed.candidate.workerSha256 = "e".repeat(64);
  assert.throws(() => confirmed([failure(), changed]));
});

test("UTC daily and calendar limits count ambiguous and closed reservations", () => {
  const records = Array.from({ length: 20 }, (_, i) =>
    ({ created_at: new Date(Date.UTC(2026, 2, i + 1)).toISOString() }));
  assert.ok(available(env, records.slice(1), today));
  assert.ok(!available(env, records, today));
  assert.ok(available(env, records, "2026-04-01T00:00:00Z"));
  assert.ok(!available(env, [{ created_at: today }], today));
  for (const change of [{ DAILY: "2" }, { MONTHLY: "" }, { MONTHLY: "21" }, { CONFIRMATIONS: "1" }]) {
    assert.throws(() => available({ ...env, ...change }, [], today));
  }
});

function mock() {
  const user = { id: 41898282, login: "github-actions[bot]" };
  const issues = [], comments = [], sent = [], pulls = [];
  function api(path, body) {
    if (path === "git/ref/heads/main") return { object: { sha: env.GITHUB_SHA } };
    if (path.startsWith("issues?")) return issues.slice();
    if (path.startsWith("issues/comments?")) return comments;
    if (path.startsWith("pulls?")) return pulls;
    if (path === "issues") {
      const number = issues.length + 1;
      issues.push({ ...body, user, state: "open", number, url: "issues/" + number });
      return issues.at(-1);
    }
    assert.match(path, /^issues\/\d+\/comments$/);
    comments.push({ ...body, user, issue_url: path.split("/comments")[0], created_at: today });
    return comments.at(-1);
  }
  const run = (changes = {}, send = payload => sent.push(payload), time = today) =>
    coordinate({ ...env, ...changes }, api, send, time);
  return { issues, comments, sent, pulls, run };
}

test("all platforms share a reservation across schedules and manual dispatch", async () => {
  const { issues, comments, sent, run } = mock();
  comments.push({ user: { id: 1 }, body: "<!-- keet-reserved:fake" });
  await run({ LINUX: "", MAC: evidence("b"), WINDOWS: evidence("c") });
  assert.equal(issues.length, 2);
  assert.match(sent[0].prompt.text, /darwin-arm64/);
  assert.match(sent[0].agentId, /^bc-[a-f0-9-]{36}$/);
  await run({}, undefined, "2026-04-01T06:00:00Z");
  issues[0].state = "closed";
  await run({ GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR_ID: "127620445" });
  assert.equal(sent.length, 1);
});

test("failed requests remain reserved and cannot relaunch", async () => {
  const { issues, comments, sent, run } = mock();
  await assert.rejects(run({}, () => {
    assert.equal(comments.length, 1);
    throw Error("lost reply");
  }), /lost reply/);
  assert.match(comments[1].body, /investigation/);
  issues[0].state = "closed";
  await run({}, undefined, "2026-04-01T06:00:00Z");
  assert.equal(issues.length, 1);
  assert.equal(sent.length, 0);
});

test("untrusted, stale, malformed, disabled and busy runs cannot spend", async () => {
  const { issues, sent, pulls, run } = mock();
  for (const changes of [{ GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_REF: "refs/heads/other" },
    { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_SHA: "old" }, { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { LINUX: JSON.stringify([blocked, blocked]) }]) await assert.rejects(run(changes));
  assert.equal(issues.length, 0);
  await run({ ENABLED: "false" });
  assert.equal(issues.length, 1);
  pulls.push({ head: { ref: "cursor/existing" } });
  await run();
  assert.equal(sent.length, 0);
});

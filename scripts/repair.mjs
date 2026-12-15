import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { confirmed } from "./discover.mjs";

const repo = "dyKiU/keet-bot";
const bot = item => item.user?.id === 41898282 && item.user.login === "github-actions[bot]";
const marker = "<!-- keet-repair:";
const reservation = "<!-- keet-reserved:";
const digestOf = body => body.slice(reservation.length, reservation.length + 64);

function github(path, body) {
  const args = ["api", "repos/" + repo + "/" + path];
  if (body) args.push("--method", "POST", "--input", "-");
  else if (path.includes("?")) args.push("--paginate", "--slurp");
  const { PATH, HOME, GH_TOKEN } = process.env;
  const data = JSON.parse(execFileSync("gh", args, {
    input: body && JSON.stringify(body), encoding: "utf8", env: { PATH, HOME, GH_TOKEN },
    maxBuffer: 32 * 1024 * 1024, timeout: 45000,
  }));
  if (body || !path.includes("?")) return data;
  if (!data.length || !data.every(Array.isArray)) throw Error("Incomplete GitHub listing");
  return data.flat();
}

export function available(env, records, now) {
  if (env.DAILY !== "1" || !/^([1-9]|1\d|20)$/.test(env.MONTHLY) || env.CONFIRMATIONS !== "2") {
    throw Error("Invalid repair limits");
  }
  const dates = records.map(record => new Date(record.created_at).toISOString());
  return !dates.some(date => date >= now.slice(0, 10)) &&
    dates.filter(date => date.startsWith(now.slice(0, 7))).length < Number(env.MONTHLY);
}

// Keep the original URL-namespace UUIDv5 so a lost response cannot create a second agent.
function agentId(digest) {
  const bytes = createHash("sha1").update(Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex"))
    .update("https://github.com/" + repo + "/" + digest).digest();
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  return "bc-" + [0, 4, 6, 8, 10].map((start, i) =>
    bytes.toString("hex", start, [4, 6, 8, 10, 16][i])).join("-");
}

async function launch(payload, key) {
  const response = await fetch("https://api.cursor.com/v1/agents", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(45000),
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw Error("Repair request returned HTTP " + response.status);
}

export async function coordinate(env, api = github, send = launch, now = new Date().toISOString()) {
  if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_RUN_ATTEMPT !== "1" || !(env.GITHUB_EVENT_NAME === "schedule" ||
      (env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_ACTOR_ID === "127620445"))) {
    throw Error("Untrusted repair trigger");
  }
  const targets = { "linux-x64": env.LINUX, "darwin-arm64": env.MAC, "win32-x64": env.WINDOWS };
  const incidents = Object.entries(targets).filter(([, value]) => value).map(([target, value]) =>
    ({ target, ...confirmed(JSON.parse(value)) }));
  if (!incidents.length) return;
  const current = () => api("git/ref/heads/main").object.sha === env.GITHUB_SHA;
  if (!current()) throw Error("Stale compatibility run");
  const issues = api("issues?state=all&per_page=100").filter(i => !i.pull_request && bot(i));
  for (const item of incidents) {
    const { target, appVersion, archiveSha256, workerSha256 } = item;
    const tag = marker + archiveSha256 + " -->";
    let issue = issues.find(i => i.body?.startsWith(tag));
    if (!issue) {
      issue = api("issues", {
        title: "Compatibility failure for Keet " + appVersion + " " + target + " (" + archiveSha256.slice(0, 12) + ")",
        body: tag + "\nRepeated contract mismatch. Archive SHA-256 " + archiveSha256 +
          ". Worker SHA-256 " + workerSha256 + ".\nhttps://github.com/" + repo + "/actions/runs/" + env.GITHUB_RUN_ID,
      });
      issues.push(issue);
    }
    item.issue = issue;
  }
  if (env.ENABLED !== "true") return;
  if (!env.CURSOR_API_KEY) throw Error("Missing repair credentials");
  const records = api("issues/comments?per_page=100").filter(c => bot(c) && c.body?.startsWith(reservation));
  for (const record of records) {
    const issue = issues.find(i => i.url === record.issue_url);
    if (!issue || !/^[a-f0-9]{64}$/.test(digestOf(record.body)) ||
        !issue.body?.startsWith(marker + digestOf(record.body) + " -->")) throw Error("Invalid repair record");
    // Open reservations include running agents, pending PRs and failures awaiting human resolution.
    if (issue.state !== "closed") return console.log("Outstanding repair requires resolution");
  }
  if (!available(env, records, now)) return console.log("Repair budget exhausted");
  const next = incidents.find(item => item.issue.state === "open" &&
    !records.some(c => digestOf(c.body) === item.archiveSha256));
  if (!next || api("pulls?state=open&per_page=100").some(p => p.head.ref.startsWith("cursor/"))) return;
  const { target, appVersion, archiveSha256, workerSha256, issue } = next;
  const prompt = "Repair the Keet " + target + " contract regression for " + appVersion +
    ". Archive SHA-256 " + archiveSha256 + ", worker SHA-256 " + workerSha256 +
    ". Reproduce with node scripts/discover.mjs " + target +
    " on a matching runner. Stop and request human assistance if the bytes or platform are unavailable. " +
    "Add a failing synthetic regression, minimally fix the connector and rerun tests and qualification. " +
    "Change only connector src and test files. Preserve checks and pins. Open a ready PR with evidence, " +
    "the agent run link and Fixes #" + issue.number + ".";
  if (!current()) throw Error("Stale compatibility run");
  const path = "issues/" + issue.number + "/comments";
  const record = api(path, { body: reservation + archiveSha256 + " -->\nRepair reserved. " +
    "If no passing PR follows, maintainer review is required. Automatic retries are disabled." });
  if (!bot(record) || record.created_at.slice(0, 10) !== now.slice(0, 10)) {
    throw Error("Unconfirmed repair reservation");
  }
  try {
    await send({ agentId: agentId(archiveSha256), prompt: { text: prompt },
      repos: [{ url: "https://github.com/" + repo, startingRef: "main" }],
      autoCreatePR: true, workOnCurrentBranch: false }, env.CURSOR_API_KEY);
  } catch (error) {
    api(path, { body: "Repair request failed or outcome unknown. Maintainer investigation required." });
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await coordinate(process.env);

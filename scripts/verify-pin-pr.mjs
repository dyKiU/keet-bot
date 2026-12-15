import { fileURLToPath } from "node:url";
import { releaseMetadata, smokeMetadata } from "../compat/report.mjs";
import { scan } from "./publication-check.mjs";

export const PIN_BRANCH_RE = /^keet\/pin-([a-f0-9]{64})$/;
export const BOT_LOGIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\[bot\]$/i;
export const ALLOWED_PIN_FILES = new Set([
  "compat/linux-x64.json",
  "compat/darwin-arm64.json",
]);
const PIN_KEYS = [
  "appVersion",
  "archiveSha256",
  "workerSha256",
  "coreVersion",
  "abi",
  "requiredMethods",
];
const MUTABLE_PIN_KEYS = new Set([
  "appVersion",
  "archiveSha256",
  "workerSha256",
  "coreVersion",
]);
const IMMUTABLE_PIN_KEYS = ["abi", "requiredMethods"];
export const REQUIRED_CHECK_NAMES = ["tests", "qualify"];
const FAILING_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "action_required",
  "cancelled",
  "stale",
]);
const IGNORED_CHECK_NAMES = new Set(["auto-merge"]);

function reject(reason, extra = {}) {
  return { eligible: false, reason, ...extra };
}

function parsePinDocument(path, rawText) {
  if (typeof rawText !== "string") {
    throw new Error(`${path}: missing text content`);
  }
  const issue = scan(path, Buffer.from(rawText, "utf8"));
  if (issue) {
    throw new Error(`${path}: publication check failed (${issue})`);
  }
  const parsed = JSON.parse(rawText);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path}: root value must be a JSON object`);
  }
  const keys = Object.keys(parsed).sort();
  const expected = [...PIN_KEYS].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new Error(`${path}: unexpected JSON keys (${keys.join(", ")})`);
  }
  const normalized = { ...releaseMetadata(parsed), ...smokeMetadata(parsed) };
  for (const key of PIN_KEYS) {
    if (parsed[key] !== normalized[key]) {
      throw new Error(`${path}: invalid field ${key}`);
    }
  }
  return normalized;
}

export function validatePinFileDiff(path, baseRaw, headRaw) {
  if (!ALLOWED_PIN_FILES.has(path)) {
    return { ok: false, reason: `disallowed file: ${path}` };
  }
  let basePin;
  let headPin;
  try {
    basePin = parsePinDocument(path, baseRaw);
    headPin = parsePinDocument(path, headRaw);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : `invalid pin JSON in ${path}` };
  }

  for (const key of IMMUTABLE_PIN_KEYS) {
    if (basePin[key] !== headPin[key]) {
      return {
        ok: false,
        reason: `${path}: immutable field ${key} changed (${basePin[key]} -> ${headPin[key]})`,
      };
    }
  }

  const changedFields = [];
  for (const key of PIN_KEYS) {
    if (basePin[key] !== headPin[key]) {
      if (!MUTABLE_PIN_KEYS.has(key)) {
        return { ok: false, reason: `${path}: field ${key} is not allowed to change` };
      }
      changedFields.push(key);
    }
  }
  if (changedFields.length === 0) {
    return { ok: false, reason: `${path}: no version or hash fields changed` };
  }
  return { ok: true, basePin, headPin, changedFields };
}

export function validateCheckRuns(checkRuns) {
  if (!Array.isArray(checkRuns)) {
    return { ok: false, reason: "check runs payload is not an array" };
  }
  // Keep the latest check run per (app.slug, name) by numeric id so re-runs supersede stale failures.
  const latestByKey = new Map();
  for (const run of checkRuns) {
    const appSlug = run?.app?.slug ?? "";
    const name = run?.name ?? "";
    if (!name) continue;
    const key = `${appSlug}:${name}`;
    const existing = latestByKey.get(key);
    if (!existing || (Number(run.id) || 0) > (Number(existing.id) || 0)) {
      latestByKey.set(key, run);
    }
  }

  for (const requiredName of REQUIRED_CHECK_NAMES) {
    const run = latestByKey.get(`github-actions:${requiredName}`);
    if (!run) {
      return { ok: false, reason: `required check '${requiredName}' from github-actions has not reported` };
    }
    if (run.status !== "completed") {
      return { ok: false, reason: `required check '${requiredName}' is still ${run.status}` };
    }
    if (run.conclusion !== "success") {
      return { ok: false, reason: `required check '${requiredName}' concluded '${run.conclusion}'` };
    }
  }

  for (const run of latestByKey.values()) {
    if (IGNORED_CHECK_NAMES.has(run.name)) continue;
    if (run.status !== "completed") {
      return { ok: false, reason: `check '${run.name}' is still ${run.status}` };
    }
    if (FAILING_CONCLUSIONS.has(run.conclusion)) {
      return { ok: false, reason: `check '${run.name}' concluded '${run.conclusion}'` };
    }
  }

  return { ok: true };
}

export function evaluatePinPullRequest({
  repository,
  expectedAuthor,
  expectedHeadSha,
  pr,
  commits,
  files,
  fileContents,
  checkRuns,
}) {
  if (!expectedAuthor || !BOT_LOGIN_RE.test(expectedAuthor)) {
    return reject("expectedAuthor must be a GitHub App bot login ending in [bot]");
  }
  if (!pr || typeof pr !== "object") {
    return reject("pull request payload missing");
  }
  if (pr.state !== "open") {
    return reject(`pull request is not open (state: ${pr.state})`);
  }
  if (pr.draft) {
    return reject("pull request is a draft");
  }
  if (pr.base?.ref !== "main") {
    return reject(`base branch must be main (found: ${pr.base?.ref})`);
  }
  if (pr.base?.repo?.full_name !== repository) {
    return reject(`base repository mismatch (${pr.base?.repo?.full_name})`);
  }
  if (!pr.head?.repo || pr.head.repo.full_name !== repository) {
    return reject(`fork pull requests are not eligible (${pr.head?.repo?.full_name ?? "unknown"})`);
  }
  if (pr.mergeable === false) {
    return reject("pull request has merge conflicts");
  }

  const branch = pr.head?.ref ?? "";
  const branchMatch = PIN_BRANCH_RE.exec(branch);
  if (!branchMatch) {
    return reject(`head branch '${branch}' does not match keet/pin-<64 hex>`);
  }
  const branchDigest = branchMatch[1];

  const headSha = pr.head?.sha ?? "";
  if (!/^[a-f0-9]{40}$/.test(headSha)) {
    return reject("invalid head commit SHA");
  }
  if (expectedHeadSha && headSha !== expectedHeadSha) {
    return reject(`PR head SHA (${headSha}) does not match workflow run head SHA (${expectedHeadSha})`);
  }

  if (pr.user?.type !== "Bot" || pr.user?.login !== expectedAuthor) {
    return reject(`PR author '${pr.user?.login ?? "unknown"}' (${pr.user?.type ?? "unknown"}) is not ${expectedAuthor}`);
  }

  if (!Array.isArray(commits) || commits.length !== 1) {
    return reject(`pin PR must contain exactly 1 commit (found: ${Array.isArray(commits) ? commits.length : "none"})`);
  }
  const [commit] = commits;
  if (commit?.sha !== headSha) {
    return reject("commit SHA does not match PR head SHA");
  }
  if (!Array.isArray(commit?.parents) || commit.parents.length !== 1) {
    return reject("merge commits are not allowed in pin PRs");
  }

  if (!Array.isArray(files) || files.length === 0) {
    return reject("PR changes no files");
  }
  const changedFiles = [];
  for (const file of files) {
    const filename = file?.filename;
    if (!ALLOWED_PIN_FILES.has(filename)) {
      return reject(`disallowed file changed: ${filename}`);
    }
    if (file.status !== "modified" || file.previous_filename) {
      return reject(`pin file ${filename} must be modified in place (status: ${file.status})`);
    }
    changedFiles.push(filename);
  }

  const validatedPins = new Map();
  for (const filename of changedFiles) {
    const pair = fileContents?.[filename];
    if (!pair) {
      return reject(`missing base/head contents for ${filename}`);
    }
    const diffCheck = validatePinFileDiff(filename, pair.base, pair.head);
    if (!diffCheck.ok) {
      return reject(diffCheck.reason);
    }
    validatedPins.set(filename, diffCheck);
  }

  const digestSource = validatedPins.get("compat/linux-x64.json") ?? validatedPins.get("compat/darwin-arm64.json");
  if (!digestSource || digestSource.headPin.archiveSha256 !== branchDigest) {
    return reject("branch digest does not match updated archiveSha256");
  }

  const checksResult = validateCheckRuns(checkRuns);
  if (!checksResult.ok) {
    return reject(checksResult.reason);
  }

  return {
    eligible: true,
    reason: "all pin auto-merge guardrails passed",
    prNumber: pr.number,
    headSha,
    branch,
    changedFiles,
  };
}

async function githubApi(path, token) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "keet-bot-pin-auto-merge",
    },
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`GitHub API ${path} failed with HTTP ${response.status}: ${body.slice(0, 300)}`);
  }
  return response.json();
}

async function fetchPaginatedArray(path, token, limit = 10) {
  const items = [];
  for (let page = 1; page <= limit; page++) {
    const separator = path.includes("?") ? "&" : "?";
    const batch = await githubApi(`${path}${separator}per_page=100&page=${page}`, token);
    if (!Array.isArray(batch)) {
      throw new Error(`Expected array from ${path}`);
    }
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

async function fetchCheckRuns(repository, ref, token) {
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const payload = await githubApi(
      `/repos/${repository}/commits/${ref}/check-runs?per_page=100&page=${page}`,
      token,
    );
    const batch = payload?.check_runs ?? [];
    runs.push(...batch);
    if (batch.length < 100 || runs.length >= (payload?.total_count ?? 0)) break;
  }
  return runs;
}

async function fetchBlobText(repository, filePath, ref, token) {
  const payload = await githubApi(
    `/repos/${repository}/contents/${encodeURIComponent(filePath).replace(/%2F/g, "/")}?ref=${encodeURIComponent(ref)}`,
    token,
  );
  if (payload?.encoding !== "base64" || typeof payload?.content !== "string") {
    throw new Error(`Unexpected content encoding for ${filePath}@${ref}`);
  }
  return Buffer.from(payload.content, "base64").toString("utf8");
}

async function resolvePullRequest({ repository, prNumber, headBranch, token }) {
  if (prNumber) {
    return githubApi(`/repos/${repository}/pulls/${prNumber}`, token);
  }
  if (!headBranch) {
    return null;
  }
  const [owner] = repository.split("/");
  const matches = await githubApi(
    `/repos/${repository}/pulls?state=open&base=main&head=${encodeURIComponent(`${owner}:${headBranch}`)}&per_page=10`,
    token,
  );
  if (!Array.isArray(matches) || matches.length !== 1) {
    return null;
  }
  return githubApi(`/repos/${repository}/pulls/${matches[0].number}`, token);
}

async function main() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  const expectedAuthor = (process.env.KEET_PIN_APP_LOGIN || "").trim();
  const expectedHeadSha = (process.env.EXPECTED_HEAD_SHA || "").trim();
  const headBranch = (process.env.HEAD_BRANCH || "").trim();
  const rawPrNumber = (process.env.PR_NUMBER || "").trim();
  const prNumber = rawPrNumber ? Number(rawPrNumber) : null;

  if (!token || !repository) {
    throw new Error("GH_TOKEN (or GITHUB_TOKEN) and GITHUB_REPOSITORY are required");
  }
  if (rawPrNumber && (!Number.isSafeInteger(prNumber) || prNumber < 1)) {
    throw new Error(`Invalid PR_NUMBER: ${rawPrNumber}`);
  }

  const pr = await resolvePullRequest({ repository, prNumber, headBranch, token });
  if (!pr) {
    console.log(JSON.stringify(reject("no single open pull request found for target")));
    return;
  }

  const [commits, files, checkRuns] = await Promise.all([
    fetchPaginatedArray(`/repos/${repository}/pulls/${pr.number}/commits`, token, 2),
    fetchPaginatedArray(`/repos/${repository}/pulls/${pr.number}/files`, token, 2),
    fetchCheckRuns(repository, pr.head.sha, token),
  ]);

  const fileContents = {};
  for (const file of files) {
    if (ALLOWED_PIN_FILES.has(file.filename) && file.status === "modified") {
      const [base, head] = await Promise.all([
        fetchBlobText(repository, file.filename, pr.base.sha, token),
        fetchBlobText(repository, file.filename, pr.head.sha, token),
      ]);
      fileContents[file.filename] = { base, head };
    }
  }

  const verdict = evaluatePinPullRequest({
    repository,
    expectedAuthor,
    expectedHeadSha: expectedHeadSha || undefined,
    pr,
    commits,
    files,
    fileContents,
    checkRuns,
  });

  console.log(JSON.stringify(verdict));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

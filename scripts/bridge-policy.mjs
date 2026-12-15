const owner = user => user?.id === 127620445 && user.login === "dyKiU";
const cursor = user => user?.id === 199161495 && user.login === "cursoragent";

export function bridgeChange(repo, pr, commits, files, expected) {
  if (repo !== "dyKiU/keet-bot" || pr.base.repo.full_name !== repo || pr.head.repo?.full_name !== repo ||
      !owner(pr.user) || pr.base.ref !== "main" || pr.state !== "open" || pr.draft || !pr.mergeable ||
      !/^[a-f0-9]{40}$/.test(expected) || expected !== pr.head.sha ||
      !files.length || files.length !== pr.changed_files ||
      !commits.length || commits.length !== pr.commits || commits.at(-1).sha !== expected) return;
  if (!files.every(f => /^(added|modified)$/.test(f.status) && !f.previous_filename &&
    /^source\/(bridge-framework|keet-connector)\/(src|test)\/[\w./-]+\.(ts|mjs)$/.test(f.filename))) return;
  if (commits.some(c => c.parents.length !== 1)) return;
  if (commits.every(c => owner(c.author) && (owner(c.committer) ||
    (c.committer?.login === "web-flow" && c.commit.verification.verified)))) return "owner";
  if (pr.head.ref.startsWith("cursor/") && commits.every(c => cursor(c.author) && cursor(c.committer) &&
    c.commit.verification.verified)) return "cursor";
}

export function matchesRun(run, pr) {
  return run.status === "FINISHED" && run.git?.branches?.some(b =>
    b.repoUrl === "github.com/dyKiU/keet-bot" && b.branch === pr.head.ref && b.prUrl === pr.html_url);
}

async function cursorGet(path) {
  const key = process.env.CURSOR_API_KEY;
  if (!key) throw Error("CURSOR_API_KEY is missing");
  const response = await fetch("https://api.cursor.com/v1/agents" + path, {
    headers: { Authorization: "Bearer " + key }, redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error("Cursor API returned HTTP " + response.status);
  return response.json();
}

export async function verifyCursor(pr) {
  if (!pr) {
    const data = await cursorGet("?limit=1");
    if (!Array.isArray(data.items)) throw Error("Unexpected agent list response");
    console.log("Cursor agent list accessible");
    return;
  }
  // The PR footer is a lookup hint only. Trust the account-scoped API response.
  const id = pr.body?.match(/https:\/\/cursor\.com\/agents\/(bc-[a-f0-9-]{36})\b/i)?.[1];
  if (!id) throw Error("Missing Cursor agent reference");
  const agent = await cursorGet("/" + id);
  if (agent.id !== id || !/^run-[\w-]+$/.test(agent.latestRunId)) throw Error("Unknown Cursor run");
  const run = await cursorGet("/" + id + "/runs/" + agent.latestRunId);
  if (run.agentId !== id || run.id !== agent.latestRunId || !matchesRun(run, pr)) {
    throw Error("No matching completed Cursor run");
  }
}

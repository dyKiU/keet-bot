import { bridgeChange, verifyCursor } from "./bridge-policy.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateCheckRuns } from "./verify-pin-pr.mjs";

const bot = user => user?.login === "dependabot[bot]" && user.id === 49699333 && user.type === "Bot";
const action = /^([ ]*- uses: actions\/[\w-]+)@([a-f0-9]{40})(?: +# v[\d.]+)?$/;

function actionOnly(file) {
  if (!/^\.github\/workflows\/[\w-]+\.ya?ml$/.test(file.filename) || !file.patch) return false;
  const lines = file.patch.split("\n");
  const refs = sign => lines.filter(line => line.startsWith(sign)).map(line => action.exec(line.slice(1)));
  const before = refs("-");
  const after = refs("+");
  return before.length > 0 && before.length === after.length &&
    before.length === file.deletions && after.length === file.additions &&
    before.every((ref, i) => ref && ref[1] === after[i]?.[1] && ref[2] !== after[i][2]);
}

export function classify(repo, pr, commits, files, expected) {
  if (!bot(pr.user) || pr.state !== "open" || pr.draft || !pr.mergeable ||
      pr.base.ref !== "main" || pr.base.repo.full_name !== repo || pr.head.repo?.full_name !== repo ||
      !/^[0-9a-f]{40}$/.test(pr.head.sha) || (expected && expected !== pr.head.sha)) return;
  const [commit] = commits;
  if (pr.commits !== 1 || commits.length !== 1 || commit.sha !== pr.head.sha ||
      !bot(commit.author) || commit.committer?.login !== "web-flow" ||
      !commit.commit.verification.verified || commit.parents.length !== 1) return;
  if (!files.length || files.length !== pr.changed_files ||
      files.some(f => f.status !== "modified" || f.previous_filename)) return;
  const npm = /^dependabot\/npm_and_yarn\/source\/(bridge-framework|keet-connector)\//.exec(pr.head.ref);
  if (npm && files.every(f => ["package.json", "package-lock.json"].some(name =>
    f.filename === `source/${npm[1]}/${name}`))) return "npm";
  if (pr.head.ref.startsWith("dependabot/github_actions/") && files.every(actionOnly)) return "actions";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_REPOSITORY: repo, HEAD_BRANCH, EXPECTED_HEAD_SHA, PR_NUMBER } = process.env;
  const get = path => JSON.parse(execFileSync("gh", ["api", `repos/${repo}/${path}`], { encoding: "utf8", maxBuffer: 8e6 }));
  let number = PR_NUMBER;
  if (!number && HEAD_BRANCH && EXPECTED_HEAD_SHA) {
    const head = encodeURIComponent(repo.split("/")[0] + ":" + HEAD_BRANCH);
    const matches = get(`pulls?state=open&base=main&head=${head}`);
    if (matches.length !== 1) process.exit(0);
    number = matches[0].number;
  }
  if (!/^[1-9]\d*$/.test(number)) throw Error("Invalid PR number");
  const path = "pulls/" + number;
  let pr = get(path);
  for (let i = 0; i < 4 && pr.mergeable === null; i++) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    pr = get(path);
  }
  const files = get(path + "/files?per_page=100");
  const bridge = process.env.POLICY === "bridge";
  const commits = get(path + "/commits?per_page=100");
  const kind = (bridge ? bridgeChange : classify)(repo, pr, commits, files, EXPECTED_HEAD_SHA);
  if (!kind) {
    console.error("Skipping PR outside the verified merge policy");
    process.exit(0);
  }
  const sha = pr.head.sha;
  const checks = get(`commits/${sha}/check-runs?per_page=100`);
  const required = ["tests"];
  if (kind !== "actions" || files.some(f => f.filename === ".github/workflows/upstream.yml")) required.push("qualify");
  if (kind !== "actions" || files.some(f => f.filename === ".github/workflows/native.yml")) {
    required.push("qualify-darwin-arm64", "qualify-win32-x64");
  }
  const result = validateCheckRuns(checks.check_runs, required);
  if (!result.ok || checks.total_count !== checks.check_runs.length) {
    console.error(result.reason || "Incomplete checks");
    process.exit(0);
  }
  const reviews = get(path + "/reviews?per_page=100");
  if (reviews.length >= 100 || reviews.some(r => r.state === "CHANGES_REQUESTED")) {
    console.error("Manual review needed");
    process.exit(0);
  }
  if (bridge) {
    const runs = get(`actions/runs?event=pull_request&head_sha=${sha}&per_page=100`);
    for (const file of ["ci.yml", "upstream.yml", "native.yml"]) {
      const run = runs.workflow_runs.find(r => r.path === ".github/workflows/" + file &&
        r.head_branch === pr.head.ref && r.head_sha === sha && r.head_repository?.full_name === repo);
      if (run?.actor?.id !== 127620445 || run.conclusion !== "success") {
        console.error("Missing successful owner-triggered run for " + file);
        process.exit(0);
      }
    }
    if (kind === "cursor") await verifyCursor(pr);
  }
  const approved = reviews.some(r => r.commit_id === sha && r.state === "APPROVED" &&
    r.user.login === "dykiu-keet-pin-merge[bot]");
  console.log(`number=${number}\nsha=${sha}\nkind=${kind}\napproved=${approved}`);
}

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { result } from "../compat/report.mjs";

const clean = ({ status, reason, candidate }) => result(status, reason, candidate);

export function confirmed(reports) {
  if (!Array.isArray(reports) || reports.length !== 2) throw Error("Expected two reports");
  const [first, second] = reports.map(clean);
  if (first.status !== "incompatible" || JSON.stringify(first) !== JSON.stringify(second)) {
    throw Error("No reproducible contract mismatch");
  }
  return first.candidate;
}

export function discover(probe, retry) {
  const first = clean(probe());
  if (!retry || !["incompatible", "blocked"].includes(first.status)) return { report: first };
  const second = clean(probe());
  if (first.status === "blocked") return { report: second };
  const evidence = [first, second];
  confirmed(evidence);
  return { report: first, evidence };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  const linux = target === "linux-x64";
  const env = process.env;
  const { report, evidence } = discover(() => {
    const raw = linux
      ? execFileSync("bash", ["scripts/qualify-linux.sh"], { encoding: "utf8" })
      : execFileSync(process.execPath, ["scripts/qualify-native.mjs", target], { encoding: "utf8" });
    return JSON.parse(raw);
  }, env.GITHUB_REF === "refs/heads/main" && ["schedule", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME));
  const json = JSON.stringify(report);
  if (evidence && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "repair-" + target + "=" + JSON.stringify(evidence) + "\n");
  console.log(json);
  if (!linux) {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "### " + target + "\n\n    " + json + "\n");
    if (!["unchanged", "qualified"].includes(report.status)) throw Error("Native qualification failed");
    if (env.GITHUB_EVENT_NAME === "pull_request" && env.GITHUB_HEAD_REF.startsWith("keet/pin-") &&
        report.status !== "unchanged") throw Error("Tested build differs from the proposed pin");
    if (report.status === "qualified" && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, target + "=" + json + "\n");
  }
}

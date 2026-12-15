import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Keep raw npm responses in memory. Public CI gets only a generic result.
export function auditStatus({ status, stdout }) {
  if (status !== 0) return "error";
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    return "error";
  }
  const counts = report?.metadata?.vulnerabilities;
  const levels = ["info", "low", "moderate", "high", "critical"];
  if (report?.error || report?.auditReportVersion !== 2 ||
      !report.vulnerabilities || typeof report.vulnerabilities !== "object" ||
      Array.isArray(report.vulnerabilities) ||
      ![...levels, "total"].every(key => Number.isSafeInteger(counts?.[key]) && counts[key] >= 0) ||
      levels.reduce((sum, key) => sum + counts[key], 0) !== counts.total) return "error";
  const findings = Object.values(report.vulnerabilities);
  if (findings.length !== counts.total ||
      levels.some(level => findings.filter(v => v?.severity === level).length !== counts[level])) return "error";
  return counts.high || counts.critical ? "blocked" : "pass";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const results = ["bridge-framework", "keet-connector"].map(pkg =>
    auditStatus(spawnSync("npm", ["audit", "--json", "--audit-level=none"], {
      cwd: new URL(`../source/${pkg}/`, import.meta.url),
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    })));
  if (results.includes("error")) {
    console.error("Dependency audit incomplete. Check the registry and lockfiles locally.");
    process.exitCode = 1;
  } else if (results.includes("blocked")) {
    console.error("Dependency policy check failed. Review private alerts and run npm audit locally.");
    process.exitCode = 1;
  }
}

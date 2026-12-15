import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root });
const allowed = /^(?:\.gitignore|README\.md|compat\/[a-z][\w-]*\.(?:json|mjs)|scripts\/[a-z][\w-]*\.(?:mjs|sh)|\.github\/(?:dependabot\.yml|workflows\/[a-z][\w-]*\.yml)|source\/(?:bridge-framework|keet-connector)\/(?:\.gitignore|LICENSE|NOTICE|README\.md|package(?:-lock)?\.json|tsconfig\.json|(?:src|test|scripts|cli)\/(?:[\w-]+\/)*[\w.-]+\.(?:mjs|ts)))$/;
const forbidden = [
  ["credential", /gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?:proj-)?[A-Za-z0-9_-]{35,}|-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----/],
  ["invite or private link", /keet:\/\/[A-Za-z0-9_-]{16,}|pear:\/\/[A-Za-z0-9_-]{32,}|https:\/\/(?:keet\.io|link\.keet\.io)\/(?:invite|join)\/[A-Za-z0-9_-]{8,}/i],
  ["personal path", /\/(?:Users|home)\/[A-Za-z0-9_][A-Za-z0-9_.-]*\//],
  ["room or peer identifier", /(?:roomId|peerKey|seedPhrase)\s*[:=]\s*["'][A-Za-z0-9_-]{32,}["']/i],
];

export function scan(path, contents) {
  if (!allowed.test(path)) return "unapproved path";
  if (contents.includes(0) || Buffer.from(contents.toString("utf8")).compare(contents) !== 0) return "binary data";
  return forbidden.find(([, pattern]) => pattern.test(contents.toString("utf8")))?.[0];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let rejected = 0;
  let checked = 0;
  for (const entry of git("ls-files", "--stage", "-z").toString().split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, oid, stage] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    const issue = stage !== "0" || !/^100(?:644|755)$/.test(mode)
      ? "unexpected file mode or index stage"
      : scan(path, git("cat-file", "blob", oid));
    checked++;
    if (issue) {
      rejected++;
      console.error(JSON.stringify(path) + " " + issue);
    }
  }
  if (rejected || !checked) process.exitCode = 1;
  else console.log(`Publication checks passed for ${checked} indexed files.`);
}

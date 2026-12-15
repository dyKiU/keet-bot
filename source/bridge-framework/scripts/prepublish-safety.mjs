import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const forbidden = /^(?:src\/keet\/|private\/|private-keet-connector\/|node_modules\/|\.run\/|backups\/)|(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|core-worker\.bundle|id_rsa|id_ed25519)$|\.(?:pem|key|db|sqlite|log)$/;
const engine = new RegExp("core-" + "worker\\.bundle|METHOD_IDS_" + "4|@holepunchto/" + "keet-|api[.]core[.]");
const findings = files.filter(file => forbidden.test(file) || (
  /^(src|cli)\//.test(file) && existsSync(file) && engine.test(readFileSync(file, "utf8"))
));
if (findings.length) { console.error(`Publication boundary failed: ${findings.join(", ")}`); process.exitCode = 1; }
else console.log("Publication boundary passed. Content/history secret scanning is still required before release.");

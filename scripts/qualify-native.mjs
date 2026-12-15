import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { result } from "../compat/report.mjs";

const target = process.argv[2];
if (target !== process.platform + "-" + process.arch || !["darwin-arm64", "win32-x64"].includes(target)) {
  throw Error("Runner does not match target " + target);
}
const win = process.platform === "win32";
const dir = await mkdtemp(path.join(await realpath(tmpdir()), "keet-"));
const mount = path.join(dir, "app");
const name = win ? "Keet.msix" : "Keet.dmg";
const archive = path.join(dir, name);
const run = (cmd, args) => execFileSync(cmd, args, { timeout: 240000, stdio: ["ignore", "ignore", "inherit"] });
let mounted = false;
try {
  console.error("Downloading " + name);
  run(win ? "curl.exe" : "curl", ["--proto", "=https", "-fsS", "--retry", "2", "--max-filesize", "500000000",
    "-o", archive, "https://static.keet.io/downloads/latest/" + name]);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  const digest = hash.digest("hex");
  await mkdir(mount);
  console.error("Extracting " + digest);
  if (win) {
    run("tar.exe", ["-xf", archive, "-C", mount]);
  } else {
    run("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, archive]);
    mounted = true;
  }
  const workers = (await readdir(mount, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name === "core-worker.bundle");
  if (workers.length !== 1) throw Error("Expected one worker, found " + workers.length);
  const home = path.join(dir, "home");
  await mkdir(home);
  const env = { HOME: home, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH };
  if (win) Object.assign(env, { SystemRoot: process.env.SystemRoot, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home });
  console.error("Checking worker, RPC, swarm and connector");
  const raw = execFileSync(process.execPath, ["--import", "tsx", "scripts/qualify.mjs",
    workers[0].parentPath, digest, path.resolve("compat", target + ".json")], {
    cwd: "source/keet-connector", env, timeout: 120000, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  const { status, reason, candidate } = JSON.parse(raw);
  const report = JSON.stringify(result(status, reason, candidate));
  console.log(report);
} finally {
  if (mounted) run("hdiutil", ["detach", mount]);
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}

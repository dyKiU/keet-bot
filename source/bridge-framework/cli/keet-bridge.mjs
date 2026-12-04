#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const [command = "help", ...args] = process.argv.slice(2);
if (["help", "--help", "-h"].includes(command)) {
  console.log("V2 bridge framework\n\nkeet-bridge demo\nkeet-bridge bot --socket /absolute/private-dir/connector.sock --room-id <room> --base-url <backend> --model <model>\n\nApplication connectors are supplied separately. This package contains no application engine.");
} else if (["version", "--version", "-v"].includes(command)) {
  console.log(`keet-bridge ${JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version}`);
} else if (["demo", "bot"].includes(command)) {
  const script = command === "demo" ? "demo.mjs" : "bridge-bot.mjs";
  const result = spawnSync(process.execPath, ["--import", "tsx", path.join(root, "scripts", script), ...args], { stdio: "inherit" });
  process.exit(result.status ?? 1);
} else {
  console.error("Unknown framework command. Use --help."); process.exit(1);
}

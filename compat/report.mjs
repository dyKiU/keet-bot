const digest = /^[a-f0-9]{64}$/;
const version = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const statuses = new Set(["unchanged", "qualified", "incompatible", "blocked"]);
const reasons = new Set(["smoke", "rpc-contract", "runtime", "swarm", "download-or-layout"]);

export function releaseMetadata(value) {
  if (typeof value?.appVersion !== "string" || !version.test(value.appVersion)
    || typeof value?.archiveSha256 !== "string" || !digest.test(value.archiveSha256)
    || typeof value?.workerSha256 !== "string" || !digest.test(value.workerSha256)) {
    throw new Error("Invalid candidate metadata");
  }
  return { appVersion: value.appVersion, archiveSha256: value.archiveSha256, workerSha256: value.workerSha256 };
}

export function smokeMetadata(value) {
  if (typeof value?.coreVersion !== "string" || !version.test(value.coreVersion)
    || !Number.isSafeInteger(value.abi) || value.abi < 1
    || !Number.isSafeInteger(value.requiredMethods) || value.requiredMethods < 1) {
    throw new Error("Invalid smoke metadata");
  }
  return { coreVersion: value.coreVersion, abi: value.abi, requiredMethods: value.requiredMethods };
}

export function result(status, reason, candidate) {
  if (!statuses.has(status) || !reasons.has(reason)
    || (["qualified", "unchanged"].includes(status) && reason !== "smoke")
    || (status === "incompatible" && reason !== "rpc-contract")
    || (status === "blocked" && !["runtime", "swarm", "download-or-layout"].includes(reason))) {
    throw new Error("Invalid compatibility outcome");
  }
  const report = { status, reason };
  if (candidate || status !== "blocked") {
    report.candidate = releaseMetadata(candidate);
    if (["qualified", "unchanged"].includes(status)) Object.assign(report.candidate, smokeMetadata(candidate));
  }
  return report;
}

export function classifyRelease(candidate, pin, smoke) {
  const release = releaseMetadata(candidate);
  const qualified = { ...release, ...smokeMetadata(smoke) };
  const unchanged = Object.keys(qualified).every(key => qualified[key] === pin[key]);
  return result(unchanged ? "unchanged" : "qualified", "smoke", qualified);
}

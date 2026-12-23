// Optional recovery for a failed SwiftPM binary download. Use only the pinned
// manifests in this build's scratch directory and verify every file before use.
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, readdirSync, existsSync, renameSync, rmSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
const root = process.env.SPACEGLANCE_AUTH_SCRATCH_DIR;
if (!root || !isAbsolute(root)) throw new Error("Use the same absolute SPACEGLANCE_AUTH_SCRATCH_DIR as the failed build.");
const packages = join(root, "build/checkouts");
const cache = join(root, "cache/artifacts");
mkdirSync(cache, { recursive: true });
const valid = (file, digest) => existsSync(file) && createHash("sha256").update(readFileSync(file)).digest("hex") === digest;
let count = 0;
for (const name of readdirSync(packages)) {
  const path = join(packages, name, "Package.swift");
  if (!existsSync(path)) continue;
  const manifest = readFileSync(path, "utf8");
  const pattern = /url:\s*"(https:\/\/dl\.google\.com\/firebase\/ios\/[\w./-]+\.zip)",\s*checksum:\s*"([a-f0-9]{64})"/g;
  for (const [, url, checksum] of manifest.matchAll(pattern)) {
    const file = join(cache, url.replace(/[^A-Za-z0-9_]/g, "_"));
    if (!valid(file, checksum)) {
      const temp = file + "." + process.pid;
      try {
        execFileSync("curl", ["--proto", "=https", "--proto-redir", "=https", "-fSL", "--retry", "2",
          "-o", temp, url.replace("dl.google.com/", "redirector.gvt1.com/edgedl/")], { stdio: "inherit" });
        if (!valid(temp, checksum)) throw new Error("SDK checksum mismatch for " + url);
        renameSync(temp, file);
      } finally { rmSync(temp, { force: true }); }
    }
    count++;
  }
}
if (!count) throw new Error("No pinned Firebase archives found.");
console.log("Verified Firebase SDK archives", count);

// Writes down which firmware belongs to this version of the site, so a scanner's page can say if
// the board is up to date. Runs before every build. firmware/version.py names the board's code in
// the same way.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const git = (...args) => execFileSync("git", ["-C", path("../../firmware"), ...args], { maxBuffer: 1e8 });

let latest = null;
try {
  const files = readFileSync(path("../../shared/firmware-files.txt"), "utf8").split(/\s+/).filter(Boolean);
  const id = createHash("sha256").update(git("ls-tree", "-r", "HEAD", "--", ...files)).digest("hex").slice(0, 8);
  latest = { id, date: Number(git("log", "-1", "--format=%ct", "HEAD")) };
} catch (e) {
  console.warn(`No firmware version, so the site won't say if scanners are up to date: ${e.message}`);
}
writeFileSync(
  path("../src/latest-firmware.ts"),
  `// Written by scripts/firmware-version.mjs. Not in git.\nexport const LATEST: { id: string; date: number } | null = ${JSON.stringify(latest)};\n`,
);
console.log("Latest firmware:", latest?.id ?? "unknown");

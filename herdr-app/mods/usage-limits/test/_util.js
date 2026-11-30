import { after } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const MOD = join(HERE, "..");
export const NOW = 1793779000;

// A fixture as the helper prints it: one compact JSON line.
export function read(name) {
  return JSON.stringify(JSON.parse(readFileSync(join(HERE, "fixtures", name), "utf8")));
}

export function claudeReply(rateLimits, extra = {}) {
  return JSON.stringify({
    type: "control_response",
    response: { subtype: "success", request_id: "t", response: { subscription_type: "max", rate_limits: rateLimits, ...extra } },
  });
}

// A temp folder that is removed when the test file finishes.
const made = [];
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

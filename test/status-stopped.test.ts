import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const session = `swarm-stopped-${process.pid}`;
const file = `/tmp/agentswarm-${session}-status.json`;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-status-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(file, { force: true });
});

/** Run `agentswarm status` with a stand-in tmux that says whether the session is there. */
function status(vpStatus: string, sessionIsThere: boolean) {
  writeFileSync(join(dir, "tmux"), `#!/bin/sh\nexit ${sessionIsThere ? 0 : 1}\n`, { mode: 0o755 });
  writeFileSync(file, JSON.stringify({
    timestamp: "2026-01-01T00:00:00Z", session, swarmName: "x", pollCount: 1, allDone: vpStatus === "done", elapsedMs: 0,
    vps: [{ role: "Alpha", pane: 0, status: vpStatus }],
  }));
  return spawnSync(process.execPath, ["--import", "tsx", "src/ceo.ts", "status", session], {
    cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
}

describe("agentswarm status", () => {
  it("does not show a stopped swarm as running", () => {
    const res = status("running", false);
    expect(res.stdout).not.toContain("RUNNING");
    expect(res.stderr).toContain("is not running");
    expect(res.status).toBe(1);
  }, 20_000);

  it("still shows a live swarm, and a finished one after its session ended", () => {
    expect(status("running", true).stdout).toContain("RUNNING");
    expect(status("done", false).stdout).toContain("DONE");
  }, 20_000);
});

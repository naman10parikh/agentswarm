import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;
const files: string[] = [];
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-status-quote-"));
  // A stand-in tmux: every session it is asked about is open.
  writeFileSync(join(dir, "tmux"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const file of files) rmSync(file, { force: true });
});

const status = (session: string) => {
  const file = `/tmp/agentswarm-${session}-status.json`;
  files.push(file);
  writeFileSync(file, JSON.stringify({ timestamp: "now", vps: [{ role: "Only", status: "done", pane: 1 }] }));
  return spawnSync("bash", ["src/cli.sh", "status", session], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, MARK: join(dir, "ran") },
  });
};

describe("agentswarm-sh status, a session name with an apostrophe", () => {
  it("shows the status", () => {
    const res = status(`naman's-swarm-${process.pid}`);
    expect(res.stdout + res.stderr).toContain("Progress: 1/1 VPs complete");
    expect(res.status).toBe(0);
  }, 60_000);

  it("never runs the name as Python", () => {
    status(`x${process.pid}'+str(__import__('os').system('touch \$MARK'))+'`);
    expect(existsSync(join(dir, "ran"))).toBe(false);
  }, 60_000);
});

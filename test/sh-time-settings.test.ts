import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;
const session = `agentswarm-test-time-${process.pid}`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-test-"));
  // A stand-in tmux, so no real session is opened. Every pane it shows holds the finish line.
  mkdirSync(join(dir, "bin"));
  writeFileSync(
    join(dir, "bin", "tmux"),
    '#!/bin/sh\ncase "$1" in capture-pane) echo "Only: DONE" ;; has-session) exit 1 ;; esac\nexit 0\n',
    { mode: 0o755 },
  );
  // The configs below are JSON, which is also YAML, so this stand-in lets the bash runner read them without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`/tmp/agentswarm-${session}-status.json`, { force: true });
});

const sh = (command: string, setting: Record<string, unknown>) => {
  const file = join(dir, "swarm.yaml");
  writeFileSync(
    file,
    JSON.stringify({
      swarm: { name: "n", session, ...setting },
      ceo: { prompt: "hi" },
      vps: [{ role: "Only", prompt: "do it" }],
    }),
  );
  return spawnSync("bash", ["src/cli.sh", command, file], {
    encoding: "utf8",
    timeout: 50_000,
    env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, PYTHONPATH: dir },
  });
};

describe("agentswarm-sh time settings", () => {
  it("rejects a time setting that is not a number above 0, so none reaches bash arithmetic", () => {
    const command = sh("validate", { max_runtime: "a[$(touch pwned)]" });
    expect(command.status).toBe(1);
    expect(command.stdout).toContain("swarm.max_runtime must be a number above 0");
    for (const poll_interval of ["2m", 0]) {
      const res = sh("validate", { poll_interval });
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("swarm.poll_interval must be a number above 0");
    }
  }, 60_000);

  it("rejects a poll_interval over 24 days, as the TypeScript CLI does: it was meant as milliseconds", () => {
    const res = sh("validate", { poll_interval: 3600000 });
    expect(res.stdout).toContain("swarm.poll_interval is in seconds and can be at most 2147483");
    expect(res.status).toBe(1);
  }, 60_000);

  it("runs to the end with fractions in the time settings", () => {
    const res = sh("run", { max_runtime: 1.5, idle_timeout: 2.5 });
    expect(res.stdout, res.stderr).toContain("All VPs complete! Swarm finished.");
    expect(res.status).toBe(0);
  }, 60_000);
});

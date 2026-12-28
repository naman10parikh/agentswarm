import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const session = `swarm-bash-status-${process.pid}`;
const hasPython = spawnSync("python3", ["-c", ""]).status === 0;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-bash-status-"));
  // A stand-in tmux: it starts nothing, and its pane shows the finish line, so the run ends by itself.
  writeFileSync(join(dir, "tmux"), '#!/bin/sh\ncase "$1" in capture-pane) echo "Only: DONE" ;; has-session) exit 1 ;; esac\nexit 0\n', {
    mode: 0o755,
  });
  // The config is JSON, which is also YAML, so the bash runner can read it without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`/tmp/agentswarm-${session}-status.json`, { force: true });
});

describe("the bash runner's status file", () => {
  it("is valid JSON when a role and the session hold a quote or a backslash", () => {
    const out = join(dir, "status.json");
    const role = 'QA "v2" \\d';
    const script = 'source "$1"; tmux() { echo working; }; write_status_json "$2" "$3" 300 "$4:0"';
    spawnSync("bash", ["-c", script, "bash", join(ROOT, "src/status.sh"), 's"1', out, role], { encoding: "utf8" });
    const data = JSON.parse(readFileSync(out, "utf8"));
    expect(data.session).toBe('s"1');
    expect(data.vps).toEqual([{ role, pane: 0, status: "running" }]);
    expect(data.allDone).toBe(false);
  });

  it.skipIf(!hasPython)("holds every field that agentswarm status prints", () => {
    const config = join(dir, "swarm.yaml");
    writeFileSync(
      config,
      JSON.stringify({
        swarm: { name: "named", session, poll_interval: 1, max_runtime: 5 },
        ceo: { prompt: "hi" },
        vps: [{ role: "Only", prompt: "do it" }],
      }),
    );
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, PYTHONPATH: dir };
    const run = spawnSync("bash", ["src/cli.sh", "run", config], { cwd: ROOT, encoding: "utf8", timeout: 30_000, env });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    const status = spawnSync(process.execPath, ["--import", "tsx", "src/ceo.ts", "status", session], {
      cwd: ROOT, encoding: "utf8", env,
    });
    expect(status.stdout).toContain("Swarm: named | Polls: 1 | 0m");
    expect(status.stdout).not.toMatch(/undefined|NaN/);
    expect(status.stdout).toContain("All done!");
  }, 60_000);
});

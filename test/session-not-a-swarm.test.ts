import { afterAll, beforeAll, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const session = `swarm-not-ours-${process.pid}`;
const statusFile = `/tmp/agentswarm-${session}-status.json`;
const hasPython = spawnSync("python3", ["-c", ""]).status === 0;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-not-ours-"));
  // A stand-in tmux with one open session. It writes down each call, and its pane shows the DONE line.
  const tmux = '#!/bin/sh\necho "$1" >> "$CALLS"\ncase "$*" in capture-pane*) echo "Only: DONE" ;; display-message*@agentswarm*) echo "$OWNER" ;; esac\nexit 0\n';
  writeFileSync(join(dir, "tmux"), tmux, { mode: 0o755 });
  // The config is JSON, which is also YAML, so the bash runner can read it without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
  writeFileSync(
    join(dir, "swarm.yaml"),
    JSON.stringify({
      swarm: { name: "n", session, poll_interval: 1 },
      ceo: { prompt: "hi" },
      vps: [{ role: "Only", prompt: "do it" }],
    }),
  );
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(statusFile, { force: true });
});

it.each([
  ["agentswarm", process.execPath, ["--import", "tsx", "src/ceo.ts"]],
  ["agentswarm-sh", "bash", ["src/cli.sh"]],
])("%s run closes an open session of the same name only when it was a swarm's", (name, command, args) => {
  if (name === "agentswarm-sh" && !hasPython) return;
  const calls = join(dir, "calls");
  const run = (owner: string) => {
    writeFileSync(calls, "");
    const env = { ...process.env, OWNER: owner, CALLS: calls, PATH: `${dir}:${process.env.PATH}`, PYTHONPATH: dir };
    const res = spawnSync(command, [...args, "run", join(dir, "swarm.yaml")], { cwd: ROOT, encoding: "utf8", timeout: 50_000, env });
    return { ...res, calls: readFileSync(calls, "utf8") };
  };

  writeFileSync(statusFile, "{}"); // an earlier run's file: it says nothing about who opened this session
  const own = run("");
  expect(own.calls).not.toMatch(/kill-session|send-keys/);
  expect(own.stderr).toContain("Nothing was deployed");
  expect(own.status).toBe(1);

  const swarm = run(join(dir, "swarm.yaml"));
  expect(swarm.calls).toContain("kill-session");
  expect(swarm.status, swarm.stderr).toBe(0);
}, 120_000);

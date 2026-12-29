import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const session = `agentswarm-stale-test-${process.pid}`;
const statusFile = `/tmp/agentswarm-${session}-status.json`;
const hasPython = spawnSync("python3", ["-c", ""]).status === 0;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-stale-"));
  // A stand-in tmux, first on PATH. It starts nothing. At new-session it notes whether the old status file is there,
  // and its pane always shows the DONE line, so the run ends by itself.
  writeFileSync(
    join(dir, "tmux"),
    `#!/bin/sh
case "$1" in
  new-session)
    touch "$AS_CREATED"
    if [ -e "$AS_STATUS" ]; then touch "$AS_STALE"; fi ;;
  capture-pane) echo "Only: DONE" ;;
  display-message) case "$*" in *@agentswarm*) echo "$AS_OWNER" ;; esac ;;
esac
exit 0
`,
  );
  chmodSync(join(dir, "tmux"), 0o755);
  // The config below is JSON, which is also YAML, so this stand-in lets the bash runner read it without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(statusFile, { force: true });
});

function expectOldStatusRemoved(command: string, args: string[]): void {
  const config = join(dir, "swarm.yaml");
  writeFileSync(
    config,
    JSON.stringify({
      swarm: { name: "stale", session, poll_interval: 1, max_runtime: 5 },
      ceo: { prompt: "hi" },
      vps: [{ role: "Only", prompt: "do it" }],
    }),
  );
  writeFileSync(statusFile, JSON.stringify({ allDone: true, vps: [{ role: "Only", pane: 0, status: "done" }] }));
  const res = spawnSync(command, [...args, "run", config], {
    encoding: "utf8",
    timeout: 50_000,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      PYTHONPATH: dir,
      AS_STATUS: statusFile,
      AS_OWNER: config,
      AS_CREATED: join(dir, "created"),
      AS_STALE: join(dir, "stale"),
    },
  });
  expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  expect(existsSync(join(dir, "created"))).toBe(true);
  expect(existsSync(join(dir, "stale"))).toBe(false);
}

describe("a swarm that is run a second time", () => {
  it("agentswarm removes the last run's status file before it creates the new session", () => {
    expectOldStatusRemoved(process.execPath, ["node_modules/tsx/dist/cli.mjs", "src/ceo.ts"]);
  }, 60_000);

  it.skipIf(!hasPython)("agentswarm-sh removes it too", () => {
    expectOldStatusRemoved("bash", ["src/cli.sh"]);
  }, 60_000);
});

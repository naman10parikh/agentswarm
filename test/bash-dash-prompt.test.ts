import { afterAll, beforeAll, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { vpLaunchCommand } from "../src/vp.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const session = `swarm-dash-${process.pid}`;
const hasPython = spawnSync("python3", ["-c", ""]).status === 0;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-dash-"));
  // A stand-in tmux: it records what it is asked to type, and its pane shows both finish lines.
  writeFileSync(
    join(dir, "tmux"),
    [
      "#!/bin/sh",
      'case "$1" in',
      "  has-session) exit 1 ;;",
      '  send-keys) echo "$4" >> "$FAKE/typed" ;;',
      '  capture-pane) echo "List: DONE"; echo "Plain: DONE" ;;',
      "esac",
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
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

it("agentswarm passes a prompt that starts with a dash after --, and after the model flag", () => {
  expect(vpLaunchCommand("- Read the docs\n- Write the summary")).toBe(
    "claude --dangerously-skip-permissions -- '- Read the docs - Write the summary'",
  );
  expect(vpLaunchCommand("- Read", "m")).toBe("claude --dangerously-skip-permissions --model 'm' -- '- Read'");
  expect(vpLaunchCommand("Read the docs")).toBe("claude --dangerously-skip-permissions 'Read the docs'");
});

it.skipIf(!hasPython)("agentswarm-sh passes a prompt that starts with a dash after --, so it is not an option", () => {
  const config = join(dir, "swarm.yaml");
  writeFileSync(
    config,
    JSON.stringify({
      swarm: { name: "n", session, poll_interval: 1, max_runtime: 5 },
      ceo: { prompt: "hi" },
      vps: [
        { role: "List", prompt: "- Read the docs\n- Write the summary" },
        { role: "Plain", prompt: "Read the docs" },
      ],
    }),
  );
  const res = spawnSync("bash", ["src/cli.sh", "run", config], {
    cwd: ROOT, encoding: "utf8", timeout: 30_000,
    env: { ...process.env, FAKE: dir, PATH: `${dir}:${process.env.PATH}`, PYTHONPATH: dir },
  });
  expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  expect(readFileSync(join(dir, "typed"), "utf8").trim().split("\n")).toEqual([
    "claude --dangerously-skip-permissions -- '- Read the docs - Write the summary'",
    "claude --dangerously-skip-permissions 'Read the docs'",
  ]);
}, 40_000);

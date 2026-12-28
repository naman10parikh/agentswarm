import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const session = `swarm-exact-pane-${process.pid}`;
const hasPython = spawnSync("python3", ["-c", ""]).status === 0;
let dir: string;

// A stand-in tmux. The swarm's session is stopped right after its first launch, and a session with a longer name is
// still there. As in tmux, a target with `=` is exact, and a bare name also matches the longer one.
const FAKE_TMUX = [
  "#!/bin/sh",
  'case "$1" in',
  "  has-session) exit 1 ;;",
  '  display-message) if [ -e "$FAKE/stopped" ]; then exit 1; fi; echo "1 one" ;;',
  "  send-keys)",
  '    if [ ! -e "$FAKE/stopped" ]; then : > "$FAKE/stopped"; exit 0; fi',
  '    case "$3" in =*) exit 1 ;; esac',
  '    : > "$FAKE/typed-into-other" ;;',
  "  capture-pane)",
  '    case "$3" in =*) exit 1 ;; esac',
  '    echo "One: DONE"; echo "Two: DONE" ;;',
  "esac",
  "exit 0",
  "",
].join("\n");

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-exact-pane-"));
  writeFileSync(join(dir, "tmux"), FAKE_TMUX, { mode: 0o755 });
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

describe("the bash runner after its session is stopped", () => {
  it.skipIf(!hasPython)("types nothing into a session whose name only starts the same way", () => {
    const config = join(dir, "swarm.yaml");
    writeFileSync(
      config,
      JSON.stringify({
        swarm: { name: "n", session, poll_interval: 1, max_runtime: 5 },
        ceo: { prompt: "hi" },
        vps: [{ role: "One", prompt: "a" }, { role: "Two", prompt: "b" }],
      }),
    );
    const res = spawnSync("bash", ["src/cli.sh", "run", config], {
      cwd: ROOT, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, FAKE: dir, PATH: `${dir}:${process.env.PATH}`, PYTHONPATH: dir },
    });
    expect(existsSync(join(dir, "stopped")), `${res.stdout}\n${res.stderr}`).toBe(true);
    expect(existsSync(join(dir, "typed-into-other"))).toBe(false);
    expect(res.status).toBe(1);
  }, 40_000);

  it("does not take a finish line from that other session", () => {
    const script =
      'source "$1"; tmux() { case "$3" in =*) return 1 ;; esac; echo "Alpha: DONE"; }; check_pane_done s 0 Alpha';
    const res = spawnSync("bash", ["-c", script, "bash", join(ROOT, "src/status.sh")], { encoding: "utf8" });
    expect(res.status).toBe(1);
  });
});

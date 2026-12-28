import { afterAll, beforeAll, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-bash-long-"));
  // The config below is JSON, which is also YAML, so this stand-in lets the bash runner read it without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
  // A stand-in tmux. Like the real one, it refuses a command over 16 KB and drops a final ; that is not escaped. It
  // keeps what is typed, and its pane shows the DONE line, so the run ends by itself. No real server is touched.
  const tmux = [
    "#!/bin/bash",
    'all="$*"',
    'if [ "${#all}" -gt 16000 ]; then echo "command too long" >&2; exit 1; fi',
    'if [ "$1" = capture-pane ]; then echo "Only: DONE"; exit 0; fi',
    'if [ "$1" = has-session ]; then exit 1; fi',
    'if [ "$1" != send-keys ]; then exit 0; fi',
    "shift 3",
    'if [ "$1" = Enter ]; then echo >> "$TYPED"; exit 0; fi',
    'if [ "$1" != -l ]; then printf \'%s\\n\' "$1" >> "$TYPED"; exit 0; fi',
    'case "$3" in',
    "  *'\\;') printf '%s;' \"${3%??}\" ;;",
    "  *';') printf '%s' \"${3%?}\" ;;",
    "  *) printf '%s' \"$3\" ;;",
    'esac >> "$TYPED"',
    "",
  ].join("\n");
  writeFileSync(join(dir, "tmux"), tmux, { mode: 0o755 });
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("the bash runner types all of a prompt that is over tmux's command limit, with one Enter at the end", () => {
  const session = `agentswarm-bash-long-${process.pid}`;
  const config = join(dir, "swarm.yaml");
  const typed = join(dir, "typed");
  const prompt = `${"it holds; a dash - and a ;".repeat(800)} end`;
  writeFileSync(
    config,
    JSON.stringify({
      swarm: { name: "long", session, poll_interval: 1, max_runtime: 1 },
      ceo: { prompt: "hi" },
      vps: [{ role: "Only", prompt }],
    }),
  );
  const res = spawnSync("bash", ["src/cli.sh", "run", config], {
    encoding: "utf8",
    timeout: 50_000,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PYTHONPATH: dir, TYPED: typed },
  });
  rmSync(`/tmp/agentswarm-${session}-status.json`, { force: true });
  expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  expect(readFileSync(typed, "utf8")).toBe(`claude --dangerously-skip-permissions '${prompt}'\n`);
}, 60_000);

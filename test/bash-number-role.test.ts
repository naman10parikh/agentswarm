import { afterAll, beforeAll, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.sh", import.meta.url));
const hasPython = spawnSync("python3", ["-c", ""]).status === 0;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-number-role-"));
  // The config is JSON, which is also YAML, so the bash CLI can read it without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n" +
      "\n\nBaseLoader = None\n\n\ndef load(f, Loader):\n    return json.load(f, parse_int=str, parse_float=str)\n",
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it.skipIf(!hasPython)("agentswarm-sh plans a swarm whose role names are numbers", () => {
  const config = join(dir, "swarm.yaml");
  writeFileSync(
    config,
    JSON.stringify({
      swarm: { name: "n", session: "swarm-numbers" },
      ceo: { prompt: "hi" },
      vps: [
        { role: 1, prompt: "a" },
        { role: 2, prompt: "b", depends_on: [1] },
      ],
    }),
  );
  // A dry run opens no tmux session.
  const res = spawnSync("bash", [CLI, "run", "--dry", config], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: dir },
  });
  expect(res.stdout, res.stderr).toContain("Pane 2: 2 (model: default, depends: 1)");
  expect(res.status, res.stderr).toBe(0);
});

it.skipIf(!hasPython)("agentswarm-sh keeps a role such as 1.10 as the file writes it", () => {
  const config = join(dir, "decimal.yaml");
  const vps = '[{"role": 1.10, "prompt": "a"}, {"role": 2.0, "prompt": "b", "depends_on": [1.10]}]';
  writeFileSync(config, `{"swarm": {"name": "n", "session": "swarm-numbers"}, "ceo": {"prompt": "hi"}, "vps": ${vps}}`);
  const res = spawnSync("bash", [CLI, "run", "--dry", config], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: dir },
  });
  expect(res.stdout, res.stderr).toContain("Pane 1: 1.10 (");
  expect(res.stdout).toContain("Pane 2: 2.0 (model: default, depends: 1.10)");
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-it's-mine-"));
  // The config below is JSON, which is also YAML, so this stand-in lets the bash runner read it without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("agentswarm-sh validate, config path", () => {
  it("reads a config whose path holds an apostrophe", () => {
    const file = join(dir, "swarm.yaml");
    writeFileSync(
      file,
      JSON.stringify({
        swarm: { name: "my-swarm", session: "swarm-my" },
        ceo: { prompt: "hi" },
        vps: [{ role: "Only", prompt: "do it" }],
      }),
    );
    const res = spawnSync("bash", ["src/cli.sh", "validate", file], {
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: dir },
    });
    expect(res.stdout).toContain("Config is valid");
    // One line from each of the three readers that run after validation.
    expect(res.stdout).toMatch(/Swarm: +my-swarm/);
    expect(res.stdout).toMatch(/VPs: +1/);
    expect(res.stdout).toContain("[1] Only");
    expect(res.status).toBe(0);
  }, 60_000);
});

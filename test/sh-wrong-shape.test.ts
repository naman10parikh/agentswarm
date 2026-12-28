import { afterAll, beforeAll, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-test-"));
  // The configs below are JSON, which is also YAML, so this stand-in lets the bash runner read them without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("agentswarm-sh validate names what is wrong in a file of the wrong shape, not an error of its own code", () => {
  const vps = (second: unknown) => ({
    swarm: { name: "n", session: "s" },
    ceo: { prompt: "hi" },
    vps: [{ role: "VP Alpha", prompt: "a", depends_on: [] }, second],
  });
  const wrong: [unknown, string][] = [
    [null, 'Missing top-level "swarm" key'], // null is what an empty file reads as
    [{ ...vps({ role: "B", prompt: "b" }), swarm: null }, 'Missing top-level "swarm" key'],
    [vps(null), "vps[1].role is required"],
    [vps({ role: null, prompt: "b" }), "vps[1].role is required"],
    [vps({ role: ["B"], prompt: "b" }), "vps[1].role is required"],
    [vps({ role: "B", prompt: "b", depends_on: "VP Alpha" }), "vps[1].depends_on must be a list of role names"],
    [vps({ role: "B", prompt: "b", depends_on: 5 }), "vps[1].depends_on must be a list of role names"],
  ];
  for (const [config, message] of wrong) {
    const file = join(dir, "swarm.yaml");
    writeFileSync(file, JSON.stringify(config));
    const res = spawnSync("bash", ["src/cli.sh", "validate", file], {
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: dir },
    });
    expect(res.stdout).toContain(message);
    expect(res.stdout).not.toContain("Traceback");
    expect(res.status).toBe(1);
  }
}, 60_000);

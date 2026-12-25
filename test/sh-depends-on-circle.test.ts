import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

const validate = (alphaNeeds: string[], betaNeeds: string[]) => {
  const file = join(dir, "swarm.yaml");
  writeFileSync(
    file,
    JSON.stringify({
      swarm: { name: "n", session: "s" },
      ceo: { prompt: "hi" },
      vps: [
        { role: "Alpha", prompt: "a", depends_on: alphaNeeds },
        { role: "Beta", prompt: "b", depends_on: betaNeeds },
      ],
    }),
  );
  return spawnSync("bash", ["src/cli.sh", "validate", file], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: dir },
  });
};

describe("agentswarm-sh validate, depends_on circle", () => {
  it("rejects roles that wait on each other, and a role that waits on itself", () => {
    const circle = validate(["Beta"], ["Alpha"]);
    expect(circle.status).toBe(1);
    expect(circle.stdout).toContain("can never start: Alpha, Beta");
    const self = validate([], ["Beta"]);
    expect(self.status).toBe(1);
    expect(self.stdout).toContain("can never start: Beta");
  }, 60_000);

  it("still accepts a role that waits on one listed after it", () => {
    expect(validate(["Beta"], []).status).toBe(0);
  }, 60_000);
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-test-"));
  // The config below is JSON, which is also YAML, so this stand-in lets the bash runner read it without PyYAML.
  writeFileSync(
    join(dir, "yaml.py"),
    "import json\n\nYAMLError = ValueError\n\n\ndef safe_load(f):\n    return json.load(f)\n",
  );
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("agentswarm-sh, empty depends_on", () => {
  it("reads an empty depends_on key as no dependencies", () => {
    const file = join(dir, "swarm.yaml");
    writeFileSync(
      file,
      JSON.stringify({
        swarm: { name: "n", session: "s" },
        ceo: { prompt: "hi" },
        vps: [{ role: "Only", prompt: "do it", depends_on: null }], // null is what an empty key reads as
      }),
    );
    for (const args of [["validate", file], ["run", "--dry", file]]) {
      const res = spawnSync("bash", ["src/cli.sh", ...args], {
        encoding: "utf8",
        env: { ...process.env, PYTHONPATH: dir },
      });
      expect(res.stdout).toContain("depends: none");
      expect(res.status).toBe(0);
    }
  }, 60_000);
});

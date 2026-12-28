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

describe("agentswarm-sh validate, prompt", () => {
  it("names the role whose prompt is empty, missing or not text", () => {
    // null is what an empty `prompt:` key reads as; undefined leaves the key out.
    for (const prompt of [null, "", "  ", 5, undefined]) {
      const file = join(dir, "swarm.yaml");
      writeFileSync(
        file,
        JSON.stringify({
          swarm: { name: "n", session: "s" },
          ceo: { prompt: "hi" },
          vps: [{ role: "Only", prompt }],
        }),
      );
      const res = spawnSync("bash", ["src/cli.sh", "validate", file], {
        encoding: "utf8",
        env: { ...process.env, PYTHONPATH: dir },
      });
      expect(res.stdout).toContain("vps[0].prompt is required");
      expect(res.status).toBe(1);
    }
  }, 60_000);
});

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

const validate = (session: string) => {
  const file = join(dir, "swarm.yaml");
  writeFileSync(
    file,
    JSON.stringify({
      swarm: { name: "n", session },
      ceo: { prompt: "hi" },
      vps: [{ role: "Only", prompt: "do it" }],
    }),
  );
  return spawnSync("bash", ["src/cli.sh", "validate", file], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: dir },
  });
};

describe("agentswarm-sh validate, session name", () => {
  it("rejects a name that tmux would expand or the shell would read", () => {
    for (const session of ["x#(touch pwned)", "x#{pid}", 'a"b', "a$b", "a`b", "a\\b"]) {
      const res = validate(session);
      expect(res.status, session).toBe(1);
      expect(res.stdout).toContain("swarm.session must not contain \", $, `, \\, #( or #{");
    }
  }, 60_000);

  it("rejects a name that tmux would rename, or that breaks the status file's path", () => {
    for (const session of ["swarm-v1.2", "team:content", "team/content"]) {
      const res = validate(session);
      expect(res.status, session).toBe(1);
      expect(res.stdout).toContain("swarm.session must not contain a dot, a colon or a slash");
    }
  }, 60_000);

  it("accepts a plain name", () => {
    expect(validate("swarm-my").status).toBe(0);
  }, 60_000);
});

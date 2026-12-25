import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.sh", import.meta.url));

it("agentswarm-sh run says why it refuses an invalid file", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentswarm-run-errors-"));
  try {
    const file = join(dir, "swarm.yaml");
    writeFileSync(
      file,
      "swarm:\n  name: n\n  session: s\nceo:\n  prompt: hi\nvps:\n  - role: Dup\n    prompt: a\n  - role: Dup\n    prompt: b\n",
    );
    const res = spawnSync("bash", [CLI, "run", "--dry", file], { encoding: "utf8" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Validation failed");
    // Without PyYAML the reason is a different one, and it must be printed too.
    expect(res.stdout).toMatch(/Duplicate role: Dup|PyYAML is required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

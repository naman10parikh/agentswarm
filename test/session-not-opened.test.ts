import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "agentswarm-not-opened-"));
const session = `swarm.not-opened-${process.pid}`;

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`/tmp/agentswarm-${session}-status.json`, { force: true });
});

describe("a session tmux does not open", () => {
  it("stops the run instead of reporting its VPs as deployed", () => {
    // A stand-in tmux that knows no session by this name, as tmux answers for a name with a dot.
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "tmux"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(
      join(dir, "swarm.yaml"),
      `swarm:\n  name: x\n  session: ${session}\n  poll_interval: 1\nceo:\n  prompt: Watch.\nvps:\n  - role: Alpha\n    prompt: Work.\n`,
    );
    const res = spawnSync(process.execPath, ["--import", "tsx", "src/ceo.ts", "run", join(dir, "swarm.yaml")], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
    });
    expect(res.stdout).not.toContain("Deployed");
    expect(res.stderr).toContain("did not open a session");
    expect(res.status).toBe(1);
  }, 20_000);
});

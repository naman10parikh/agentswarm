import { afterAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "agentswarm-replaced-"));
const session = `swarm-replaced-${process.pid}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`/tmp/agentswarm-${session}-status.json`, { force: true });
});

// A stand-in tmux: no real session is opened and no agent starts.
const FAKE_TMUX = `#!/bin/sh
case "$1" in
  display-message) case "$*" in *@agentswarm*) echo "$FAKE/swarm.yaml" ;; *) cat "$FAKE/id" ;; esac ;;
  capture-pane) cat "$FAKE/pane" ;;
  send-keys) printf '%s\\n' "$*" >> "$FAKE/sent" ;;
esac
`;

const CONFIG = `
swarm:
  name: replaced
  session: ${session}
  poll_interval: 1
ceo:
  prompt: Watch.
vps:
  - role: Alpha
    prompt: Do alpha work.
  - role: Beta
    prompt: Do beta work.
    depends_on: [Alpha]
`;

describe("a session replaced while a run watches it", () => {
  it("ends the old run, which starts nothing in the new session's panes", async () => {
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "tmux"), FAKE_TMUX, { mode: 0o755 });
    writeFileSync(join(dir, "id"), "100 $1\n");
    writeFileSync(join(dir, "pane"), "");
    writeFileSync(join(dir, "swarm.yaml"), CONFIG);
    // The stand-in always says the session is there, so mark it as an earlier swarm's.
    writeFileSync(`/tmp/agentswarm-${session}-status.json`, "{}");

    const child = spawn(process.execPath, ["--import", "tsx", "src/ceo.ts", "run", join(dir, "swarm.yaml")], {
      cwd: ROOT,
      env: { ...process.env, FAKE: dir, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
    try {
      for (let i = 0; i < 100 && !out.includes("poll #1"); i++) await sleep(100);
      expect(out).toContain("poll #1");

      // Another run takes the name, and its Alpha finishes.
      writeFileSync(join(dir, "id"), "200 $1\n");
      await sleep(300);
      writeFileSync(join(dir, "pane"), "Alpha: DONE\n");

      const code = await Promise.race([exited, sleep(6000).then(() => "still running")]);
      expect(readFileSync(join(dir, "sent"), "utf8")).not.toContain("Do beta work.");
      expect(code).toBe(1);
      expect(out).toContain("stopped or replaced");
    } finally {
      child.kill("SIGKILL");
    }
  }, 30_000);
});

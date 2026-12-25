import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { killSession, sessionExists } from "../src/tmux.js";

// A stand-in tmux with one running session, swarm-exact-content. It matches a target as tmux does: `=name` is exact,
// a bare name also matches the beginning of a session's name. The person's own tmux is never touched.
const CLI = fileURLToPath(new URL("../src/cli.sh", import.meta.url));
const realPath = process.env.PATH;
let dir: string;
let killed: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-exact-"));
  killed = join(dir, "killed");
  writeFileSync(
    join(dir, "tmux"),
    `#!/bin/sh
case "$3" in
  =*) [ "$3" = "=swarm-exact-content" ] || exit 1 ;;
  *) case swarm-exact-content in "$3"*) ;; *) exit 1 ;; esac ;;
esac
if [ "$1" = kill-session ]; then : > "${killed}"; fi
exit 0
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${dir}:${realPath}`;
});
beforeEach(() => rmSync(killed, { force: true }));
afterAll(() => {
  process.env.PATH = realPath;
  rmSync(dir, { recursive: true, force: true });
});

describe("a session is matched by its exact name", () => {
  it("does not find or kill a session whose name only starts with the given one", () => {
    expect(sessionExists("swarm-exact")).toBe(false);
    killSession("swarm-exact");
    expect(existsSync(killed)).toBe(false);
  });

  it("still finds and kills the session with that exact name", () => {
    expect(sessionExists("swarm-exact-content")).toBe(true);
    killSession("swarm-exact-content");
    expect(existsSync(killed)).toBe(true);
  });

  it("holds for the bash CLI's stop", () => {
    const wrong = spawnSync("bash", [CLI, "stop", "swarm-exact"], { encoding: "utf8" });
    expect(wrong.stdout).toContain("not found");
    expect(existsSync(killed)).toBe(false);
    const right = spawnSync("bash", [CLI, "stop", "swarm-exact-content"], { encoding: "utf8" });
    expect(right.stdout).toContain("Stopped session");
    expect(existsSync(killed)).toBe(true);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSwarmConfig } from "../src/loader.js";
import { renamePane } from "../src/tmux.js";

// A stand-in tmux that records the text typed into the pane and the title given to select-pane -T.
const realPath = process.env.PATH;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-title-"));
  writeFileSync(
    join(dir, "tmux"),
    `#!/bin/sh
if [ "$1" = send-keys ]; then printf '%s' "$4" > "${dir}/typed"; fi
if [ "$1" = select-pane ]; then printf '%s' "$5" > "${dir}/title"; fi
exit 0
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${dir}:${realPath}`;
});
afterAll(() => {
  process.env.PATH = realPath;
  rmSync(dir, { recursive: true, force: true });
});

describe("names from the swarm file are text, never shell", () => {
  it("names a pane after a role that holds shell syntax without running it", () => {
    const marker = join(dir, "pwned");
    const role = `Editor's "Desk" $(touch ${marker})`;
    renamePane("swarm-title", 0, role);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(dir, "title"), "utf8")).toBe(role);

    // The pane's shell prints the title escape sequence, with the role intact, and runs none of it.
    const typed = readFileSync(join(dir, "typed"), "utf8");
    expect(execFileSync("sh", ["-c", typed], { encoding: "utf8" })).toBe(`\x1b]2;${role}\x1b\\`);
    expect(existsSync(marker)).toBe(false);
  });

  it("escapes # in a title, because tmux runs #(...) in a format", () => {
    renamePane("swarm-title", 0, "Fix #(id) and #12");
    expect(readFileSync(join(dir, "title"), "utf8")).toBe("Fix ##(id) and ##12");
  });

  it("rejects a session name that holds a tmux format command", () => {
    const file = join(dir, "format.yaml");
    writeFileSync(file, 'swarm:\n  name: n\n  session: "swarm-#(id)"\nceo:\n  prompt: hi\nvps:\n  - role: A\n    prompt: x\n');
    expect(() => loadSwarmConfig(file)).toThrow(/swarm\.session must not contain/);
  });

  it("rejects a session name that holds shell syntax", () => {
    const file = join(dir, "session.yaml");
    writeFileSync(file, "swarm:\n  name: n\n  session: swarm-$(id)\nceo:\n  prompt: hi\nvps:\n  - role: A\n    prompt: x\n");
    expect(() => loadSwarmConfig(file)).toThrow(/swarm\.session must not contain/);
  });
});

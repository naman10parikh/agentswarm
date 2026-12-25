import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendKeys } from "../src/tmux.js";
import { vpLaunchCommand } from "../src/vp.js";

// A stand-in tmux, first on PATH, records the text it is asked to type. No real tmux server is touched.
let dir: string;
const realPath = process.env.PATH;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-keys-"));
  writeFileSync(join(dir, "tmux"), `#!/bin/sh\nprintf '%s' "$4" > "${dir}/typed"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${realPath}`;
});
afterAll(() => {
  process.env.PATH = realPath;
  rmSync(dir, { recursive: true, force: true });
});

const typed = (text: string): string => {
  sendKeys("swarm-keys", 0, text);
  return readFileSync(join(dir, "typed"), "utf8");
};

describe("sendKeys control characters", () => {
  it("never types a key press, such as Ctrl-C, that a prompt holds", () => {
    expect(typed(vpLaunchCommand("Read it.\x03touch pwned #"))).toBe(
      "claude --dangerously-skip-permissions 'Read it. touch pwned #'",
    );
  });

  it("types a tab as a space, so the shell does not start completion", () => {
    expect(typed(vpLaunchCommand("name\tvalue"))).toBe("claude --dangerously-skip-permissions 'name value'");
  });
});

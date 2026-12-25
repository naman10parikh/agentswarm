import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendKeys } from "../src/tmux.js";
import { vpLaunchCommand } from "../src/vp.js";

// A stand-in tmux, first on PATH. Like the real one, it refuses a command over 16 KB, reads a leading dash as a flag
// unless the text is literal, and drops a final `;` that is not escaped. No real server is touched.
let dir: string;
const realPath = process.env.PATH;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-long-"));
  const script = [
    "#!/bin/sh",
    `cd "${dir}" || exit 1`,
    "n=0",
    'for a in "$@"; do n=$((n + ${#a} + 1)); done',
    'if [ "$n" -gt 16000 ]; then echo "command too long" >&2; exit 1; fi',
    "shift 3",
    'if [ "$1" = "-l" ]; then',
    '  case "$3" in',
    "    *'\\;') printf '%s;' \"${3%??}\" >> typed ;;",
    "    *';') printf '%s' \"${3%?}\" >> typed ;;",
    "    *) printf '%s' \"$3\" >> typed ;;",
    "  esac",
    "  exit 0",
    "fi",
    'case "$1" in',
    "  Enter) printf '\\n' >> typed ;;",
    '  -*) echo "unknown flag" >&2; exit 1 ;;',
    "  *) printf '%s\\n' \"$1\" >> typed ;;",
    "esac",
    "",
  ].join("\n");
  writeFileSync(join(dir, "tmux"), script, { mode: 0o755 });
  process.env.PATH = `${dir}:${realPath}`;
});
beforeEach(() => {
  writeFileSync(join(dir, "typed"), "");
});
afterAll(() => {
  process.env.PATH = realPath;
  rmSync(dir, { recursive: true, force: true });
});

const typed = (text: string): string => {
  sendKeys("swarm-long", 0, text);
  return readFileSync(join(dir, "typed"), "utf8");
};

describe("sendKeys with a long prompt", () => {
  it("types all of a prompt that is over tmux's command limit, with one Enter at the end", () => {
    const command = vpLaunchCommand(`${"it's a word ".repeat(2000)}end`);
    expect(typed(command)).toBe(`${command}\n`);
  });

  it("keeps a semicolon that ends a piece and a dash that starts the next one", () => {
    const text = `${"a".repeat(2999)};-tail`;
    expect(typed(text)).toBe(`${text}\n`);
  });

  it("types a short text as before", () => {
    expect(typed("echo 'hi'")).toBe("echo 'hi'\n");
  });
});

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const STATUS_SH = fileURLToPath(new URL("../src/status.sh", import.meta.url));
// grep knows the letters of other alphabets only in a UTF-8 locale, which has another name on macOS.
const LC_ALL = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";

// tmux is a shell function here, so no real tmux is touched. The options are the ones cli.sh sets.
const isDone = (pane: string, role: string): boolean =>
  spawnSync(
    "bash",
    [
      "-c",
      `set -euo pipefail; tmux() { printf '%s\\n' "$PANE"; }; source "$STATUS_SH"; check_pane_done s 0 "$ROLE"`,
    ],
    { env: { ...process.env, LC_ALL, PANE: pane, ROLE: role, STATUS_SH } },
  ).status === 0;

describe("check_pane_done in status.sh", () => {
  it.each(["@writer", "(QA) Lead", "[docs] {v2}", "设计"])("sees the signal of a role named %s", (role) => {
    expect(isDone(`working\n${role}: DONE\nlater output`, role)).toBe(true);
    expect(isDone(`⏺ ${role}: DONE.`, role)).toBe(true);
    expect(isDone(`> Say "${role}: DONE" when finished.`, role)).toBe(false);
  });

  it("still matches a plain role, as plain text only", () => {
    expect(isDone("⏺ VP Research: DONE", "VP Research")).toBe(true);
    expect(isDone("VP Research Lead: DONE", "VP Research")).toBe(false);
    expect(isDone("VP Research: DONE", "Research")).toBe(false);
    expect(isDone("QA v2: DONE", "QA (v2)")).toBe(false);
    expect(isDone("axb: DONE", "a.b")).toBe(false);
  });

  it("follows the same rule as isDoneSignal for other alphabets and for the end of the line", () => {
    expect(isDone("> Проведи анализ. В конце напиши Аналитик: DONE", "Аналитик")).toBe(false);
    expect(isDone("> 調査して最後に 研究: DONE", "研究")).toBe(false);
    expect(isDone("⏺ 研究: DONE!", "研究")).toBe(true);
    expect(isDone("研究: DONE!!", "研究")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const STATUS_SH = fileURLToPath(new URL("../src/status.sh", import.meta.url));

/** Run a line of bash with status.sh loaded and a stand-in tmux whose pane shows the finish line. */
function withStatus(line: string) {
  const script = `source "$1"; tmux() { echo "Lead: Research: DONE"; }; ${line}`;
  return spawnSync("bash", ["-c", script, "bash", STATUS_SH], { encoding: "utf8" });
}

describe("status.sh with a colon in a role name", () => {
  it("sees the role's finish line, and starts the roles that wait on it", () => {
    const status = withStatus(`print_status s 300 "Lead: Research:0"`);
    expect(status.stdout).toContain("1/1 VPs complete");
    expect(status.status).toBe(0);
    expect(withStatus(`deps_done s "Lead: Research" "Lead: Research:0"`).status).toBe(0);
  });
});

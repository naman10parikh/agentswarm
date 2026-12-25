import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const STATUS_SH = fileURLToPath(new URL("../src/status.sh", import.meta.url));

it("status.sh keeps a role done after its DONE line scrolls out of the pane", () => {
  // tmux is a shell function here, so no real tmux is touched.
  const script = `
    tmux() { printf '%s\\n' "$PANE"; }
    source "$STATUS_SH"
    PANE="Alpha: DONE"
    check_pane_done s 0 Alpha || exit 11
    PANE="later output"
    check_pane_done s 0 Alpha || exit 12
    deps_done s Alpha "Alpha:0" "Beta:1" || exit 13
    if check_pane_done s 1 Beta; then exit 14; fi
    exit 0
  `;
  const res = spawnSync("bash", ["-c", script], { env: { ...process.env, STATUS_SH } });
  expect(res.status).toBe(0);
});

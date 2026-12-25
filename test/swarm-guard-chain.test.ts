import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../hooks/swarm-guard.mjs", import.meta.url));

/** Run the hook as Claude Code does, with the tool call on stdin. The command itself is never run. */
function denied(command: string): boolean {
  const input = JSON.stringify({ tool_name: "Bash", tool_input: { command } });
  const out = JSON.parse(execFileSync(process.execPath, [HOOK], { input, encoding: "utf8", timeout: 5_000 }));
  return out.hookSpecificOutput?.permissionDecision === "deny";
}

describe("swarm-guard on several tmux commands in one call", () => {
  it("blocks a later kill-server or select-pane", () => {
    expect(denied("tmux list-sessions \\; kill-server")).toBe(true);
    expect(denied("tmux list-sessions ';' kill-server")).toBe(true);
    expect(denied("tmux send-keys -t swarm-my:0.1 hello Enter \\; select-pane -t swarm-my:0.2")).toBe(true);
    expect(denied("tmux split-window -t swarm-my:0 \\; \\\n  selectp -t swarm-my:0.2")).toBe(true);
  });

  it("still allows a title change, a private server and a long harmless chain", () => {
    expect(denied("tmux split-window -t swarm-my:0 \\; select-pane -t swarm-my:0.2 -T Writer")).toBe(false);
    expect(denied("tmux -L private new-session -d \\; kill-server")).toBe(false);
    expect(denied("tmux -f my.conf -L private new-session -d \\; kill-server")).toBe(false);
    expect(denied(`tmux ${"list-sessions \\; ".repeat(60)}list-windows`)).toBe(false);
  });
});

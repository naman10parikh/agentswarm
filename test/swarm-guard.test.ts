import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../hooks/swarm-guard.mjs", import.meta.url));

/** Run the hook as Claude Code does, with the tool call on stdin. The command itself is never run. */
function denied(command: string): boolean {
  const input = JSON.stringify({ tool_name: "Bash", tool_input: { command } });
  const out = JSON.parse(execFileSync(process.execPath, [HOOK], { input, encoding: "utf8" }));
  return out.hookSpecificOutput?.permissionDecision === "deny";
}

describe("swarm-guard", () => {
  it("blocks select-pane by its alias", () => {
    expect(denied("tmux select-pane -t swarm-my:0.1")).toBe(true);
    expect(denied("tmux selectp -t swarm-my:0.1")).toBe(true);
  });

  it("does not let a -T on a later line excuse a select-pane", () => {
    expect(denied("tmux select-pane -t swarm-my:0.1\ntmux select-pane -t swarm-my:0.2 -T Writer")).toBe(true);
  });

  it("blocks kill-server after a config file option", () => {
    expect(denied("tmux kill-server")).toBe(true);
    expect(denied("tmux -f ~/.tmux.conf kill-server")).toBe(true);
  });

  it("still allows a title change and a private server", () => {
    expect(denied("tmux select-pane -t swarm-my:0.1 -T Writer")).toBe(false);
    expect(denied("tmux select-pane -t swarm-my:0.1 \\\n  -T Writer")).toBe(false);
    expect(denied("tmux -L private kill-server")).toBe(false);
    expect(denied("tmux send-keys -t swarm-my:0.1 hello Enter")).toBe(false);
  });
});

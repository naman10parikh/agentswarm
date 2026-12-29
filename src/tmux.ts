import { execSync, exec } from "node:child_process";
import { shellQuote } from "./vp.js";

function run(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf-8", timeout: 10_000 }).trim();
  } catch {
    return "";
  }
}

function runAsync(cmd: string): Promise<string> {
  return new Promise((resolve) => {
    exec(cmd, { encoding: "utf-8", timeout: 10_000 }, (_err, stdout) => {
      resolve((stdout ?? "").trim());
    });
  });
}

export function hasTmux(): boolean {
  return run("which tmux") !== "";
}

// The `=` asks tmux for this exact name. Without it, "swarm" also matches a running "swarm-content".
export function sessionExists(session: string): boolean {
  return (
    run(`tmux has-session -t "=${session}" 2>/dev/null && echo yes`) === "yes"
  );
}

/**
 * Which session holds this name now: the tmux server's pid and its session id. A name can be used again after a stop,
 * this pair cannot. "" means tmux did not answer in time; a session that is gone gives any other text.
 */
export function sessionId(session: string): string {
  return run(`tmux display-message -p -t "=${session}:" '#{pid} #{session_id}' 2>/dev/null || echo gone`);
}

export function killSession(session: string): void {
  run(`tmux kill-session -t "=${session}" 2>/dev/null`);
}

/** The swarm file that opened this session, as createSession marked it. "" for a session that no swarm opened. */
export function sessionOwner(session: string): string {
  return run(`tmux display-message -p -t "=${session}:" '#{@agentswarm}' 2>/dev/null`);
}

export function createSession(session: string, owner: string, width = 220, height = 55): void {
  run(`tmux new-session -d -s "${session}" -x ${width} -y ${height}`);
  // The mark lives and dies with the session, so a later session with the same name never carries it.
  run(`tmux set-option -t "${session}" @agentswarm ${shellQuote(owner)}`);
  // The swarm addresses its window and panes from index 0. A user's tmux.conf may start them at 1 (agentgrid's
  // installer does), so number this session from 0 whatever the global setting.
  run(`tmux set-option -t "${session}" base-index 0`);
  run(`tmux move-window -r -t "${session}"`);
  run(`tmux set-window-option -t "${session}:0" pane-base-index 0`);
}

export function splitPane(session: string, direction: "h" | "v" = "h"): number {
  const flag = direction === "h" ? "-h" : "-v";
  run(`tmux split-window -t "${session}:0" ${flag}`);
  // Tile after every split, as orchestrate.sh does: halving the newest pane each time soon leaves no room to split.
  tileLayout(session);
  // Return the index of the new pane
  const panes = run(`tmux list-panes -t "${session}:0" -F "#{pane_index}"`);
  const indices = panes.split("\n").map(Number);
  return Math.max(...indices);
}

export function tileLayout(session: string): void {
  run(`tmux select-layout -t "${session}:0" tiled`);
}

export function sendKeys(
  session: string,
  paneIndex: number,
  text: string,
): void {
  // Every byte is typed as a key: Ctrl-C would drop the quoted line and run what follows it, and a tab would start
  // completion. So control characters become spaces.
  text = text.replace(/[\x00-\x1f\x7f]+/g, " ");
  // Escape single quotes for tmux
  const escaped = text.replace(/'/g, "'\\''");
  // tmux refuses a command over 16 KB, so a long text is typed in literal pieces, then Enter. `--` lets a piece start
  // with a dash. A piece that ends in `;` is escaped, because tmux reads a final `;` as the end of a command.
  const pieces = text.match(/[\s\S]{1,3000}/gu) ?? [];
  if (pieces.length > 1) {
    for (const piece of pieces) {
      run(`tmux send-keys -t "${session}:0.${paneIndex}" -l -- ${shellQuote(piece.replace(/;$/, "\\;"))}`);
    }
    run(`tmux send-keys -t "${session}:0.${paneIndex}" Enter`);
    return;
  }
  run(`tmux send-keys -t "${session}:0.${paneIndex}" '${escaped}' Enter`);
}

export function renamePane(
  session: string,
  paneIndex: number,
  title: string,
): void {
  // Set pane title via escape sequence. The title is a role from the swarm file, so it is quoted like a prompt:
  // neither this shell nor the pane's shell may run any of it.
  sendKeys(session, paneIndex, `printf '\\033]2;%s\\033\\\\' ${shellQuote(title)}`);
  // Also set pane border title if tmux >= 3.2. tmux expands this one as a format, where #(...) runs a command and
  // ## is a plain #.
  run(
    `tmux select-pane -t "${session}:0.${paneIndex}" -T ${shellQuote(title.replace(/#/g, "##"))} 2>/dev/null`,
  );
}

export function enablePaneTitles(session: string): void {
  run(`tmux set-option -t "${session}" pane-border-status top 2>/dev/null`);
  run(
    `tmux set-option -t "${session}" pane-border-format " #{pane_index}: #{pane_title} " 2>/dev/null`,
  );
}

export async function capturePaneOutput(
  session: string,
  paneIndex: number,
  lines = 50,
): Promise<string> {
  return runAsync(
    `tmux capture-pane -t "${session}:0.${paneIndex}" -p -S -${lines} 2>/dev/null`,
  );
}

export function getPaneCount(session: string): number {
  const output = run(
    `tmux list-panes -t "${session}:0" -F "#{pane_index}" 2>/dev/null`,
  );
  return output ? output.split("\n").length : 0;
}

export function listSwarmSessions(): string[] {
  const output = run("tmux list-sessions -F '#{session_name}' 2>/dev/null");
  if (!output) return [];
  return output.split("\n").filter((s) => s.startsWith("swarm"));
}

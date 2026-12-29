/**
 * vp.ts: how a VP is launched in its pane, and how its completion is recognised.
 *
 * Kept apart from ceo.ts so these rules are unit-tested directly (test/vp.test.ts).
 */

import type { VpState } from "./types.js";

/** Quote one argument for a POSIX shell, so the text can never expand ($, backticks) or break out. */
export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command typed into a VP's pane. The prompt travels as one shell-quoted argument: a prompt from a
 * swarm.yaml written by someone else can hold `$(...)` or backticks, and the pane's shell must not run them.
 * The role's `model`, when the swarm file sets one, goes through Claude Code's own `--model` flag, quoted the same
 * way. With no model, no flag is passed and Claude Code uses its default model.
 */
export function vpLaunchCommand(prompt: string, model?: string): string {
  const oneLine = prompt.replace(/\s*\n\s*/g, " ").trim();
  const modelFlag = model ? `--model ${shellQuote(model)} ` : "";
  // `--` ends the options: without it, claude reads a prompt that starts with a dash (a bullet list) as an option.
  const endOfOptions = oneLine.startsWith("-") ? "-- " : "";
  return `claude --dangerously-skip-permissions ${modelFlag}${endOfOptions}${shellQuote(oneLine)}`;
}

/**
 * True when one line of the pane is the VP's own completion signal, `{Role}: DONE`.
 *
 * The line may start with symbols (Claude Code prints its replies after a bullet) and end with a full stop, but it
 * must hold nothing else. The prompt itself says `Say "{Role}: DONE" when finished`, and the pane shows the prompt,
 * so a plain substring match would mark a VP done before it did any work. A letter or a digit of any alphabet is no
 * symbol: a prompt in Russian or Japanese may end with the signal.
 *
 * A long prompt is wrapped, so its own signal can stand alone on a line too. Such a line does not count when the text
 * above it is the prompt's text before the signal. Pass the `prompt` to get this check.
 */
export function isDoneSignal(output: string, role: string, prompt = ""): boolean {
  const signal = `${role}: DONE`;
  const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "");
  // What the prompt says before each mention of the signal: its last 40 letters. Only letters count, because the pane shows
  // a space where the swarm file breaks the line, also inside the signal.
  const mark = letters(signal);
  const asked = letters(prompt)
    .split(mark)
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join(mark).slice(-40))
    .filter(Boolean);
  const lines = output.split("\n");
  return lines.some((line, i) => {
    const text = line.trim().replace(/[.!]$/, "");
    if (!text.endsWith(signal) || letters(text.slice(0, -signal.length))) return false;
    const above = letters(lines.slice(0, i).join(""));
    return !asked.some((words) => above.endsWith(words) || words.endsWith(above));
  });
}

/**
 * The command typed into the pane of a VP that waits on its depends_on. Role names come from the swarm file, so the
 * text is quoted like a prompt: the pane's shell prints it and runs none of it.
 */
export function waitingCommand(role: string, dependsOn: string[]): string {
  return `echo ${shellQuote(`⏳ ${role} waiting for: ${dependsOn.join(", ")}`)}`;
}

/**
 * Record a pane's latest lines and say whether its VP is idle: true when the lines have not changed for more than
 * `idleTimeout` seconds. tmux keeps no activity time per pane, so a change in what the pane shows is the only sign of
 * work.
 */
export function trackIdle(vp: VpState, lines: string[], idleTimeout: number, now = Date.now()): boolean {
  if (lines.join("\n") !== vp.outputLines.join("\n")) vp.lastActivity = now;
  vp.outputLines = lines;
  return now - vp.lastActivity > idleTimeout * 1000;
}

// Rules that must hold whatever a swarm file or a pane holds, each tried on 1,000 or more generated inputs. The seed is
// fixed, so a failure repeats, and its message shows the input.
import { expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { loadSwarmConfig } from "../src/loader.js";
import { sendKeys } from "../src/tmux.js";
import type { SwarmConfig } from "../src/types.js";
import { isDoneSignal, vpLaunchCommand } from "../src/vp.js";

// sendKeys hands its tmux commands to execSync. Here they are kept, not run, so that one shell can read all of them.
const tmuxCommands = vi.hoisted((): string[] => []);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execSync: (command: string) => (tmuxCommands.push(command), ""),
}));

let seed = 20261228;
/** A whole number from 0 to n - 1 (mulberry32). */
function below(n: number): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
}
const pick = <T>(list: readonly T[]): T => list[below(list.length)];
const text = (parts: string[], most: number): string => Array.from({ length: below(most + 1) }, () => pick(parts)).join("");

const WORDS = ["VP", "a", "7", "é", "Ж", "研究", "שלום", "नमस्ते", "٣"];
const SYMBOLS = ["⏺ ", "> ", "│", " ", "-", "*", "🚀", "#", "…"];
const SHELL = ["'", '"', "\\", "\\;", ";", "$(echo RAN)", "`echo RAN`", "$HOME", "&", "|", "!", "~", "{a,b}", "%s", "\n",
  "\r\n", "\t", "\x00", "\x03", "\x1b[A", "\x7f", "\u{2028}", "--"];

it("a prompt and a model reach claude as text, whole, and nothing in them runs", () => {
  const parts = [...WORDS, ...SYMBOLS, ...SHELL];
  const inputs = Array.from({ length: 1000 }, (_, i) => ({
    // Now and then one part over and over, too long for one tmux command.
    prompt: i % 25 ? text(parts, 12) : parts[i / 25].repeat(3500 / parts[i / 25].length),
    model: text(parts, 2),
  }));
  for (const { prompt, model } of inputs) sendKeys("s", 0, vpLaunchCommand(prompt, model));
  // This tmux prints what the real one would type: -l is literal text, and a final ; is lost unless a \ is before it.
  const tmux = [
    "tmux() { shift 3; case $1 in",
    "Enter) echo ;;",
    "-l) case $3 in *'\\;') printf '%s;' \"$" + "{3%??}\" ;; *';') printf %s \"$" + "{3%?}\" ;; *) printf %s \"$3\" ;; esac ;;",
    "*) printf '%s\\n' \"$1\" ;; esac; }",
  ].join("\n");
  const claude = "claude() { printf '%s\\0' $# \"$@\"; }"; // prints how many arguments it got, then each one
  // With an empty PATH, no other program can start.
  const sh = (input: string) => spawnSync("/bin/sh", { input, env: { PATH: "" }, encoding: "utf8", maxBuffer: 2 ** 28 });
  const typed = sh([tmux, ...tmuxCommands, ""].join("\n"));
  const ran = sh([claude, typed.stdout].join("\n"));
  const args = ran.stdout.split("\0");
  const plain = (s: string) => s.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim(); // a line break or a control key is a space
  for (const { prompt, model } of inputs) {
    const got = args.splice(0, Number(args.shift()));
    const endOfOptions = got.at(-1)?.startsWith("-") ? ["--"] : [];
    const modelFlag = model ? ["--model", plain(model)] : [];
    const wanted = ["--dangerously-skip-permissions", ...modelFlag, ...endOfOptions, plain(prompt)];
    expect(got.map(plain), JSON.stringify({ prompt, model })).toEqual(wanted);
  }
  expect([typed.stderr, ran.stderr, args]).toEqual(["", "", [""]]);
}, 60_000);

it("a line marks a role done only when it holds nothing but the role's own signal", () => {
  for (let i = 0; i < 2000; i++) {
    const role = (text([...WORDS, ...SYMBOLS, "(", "[", ".", "+", "$", "\\"], 4) + pick(WORDS)).trim();
    const word = pick(["", pick(WORDS) + text(SYMBOLS, 2)]);
    const end = pick(["", ".", "!", "  ", "!!", "'", "é", "7", " when finished", "?"]);
    const line = `${text(SYMBOLS, 3)}${word}${role}: DONE${end}`;
    const done = word === "" && ["", ".", "!", "  "].includes(end);
    expect(isDoneSignal(`working\n${line}\nmore`, role), JSON.stringify({ line, role })).toBe(done);
  }
}, 60_000);

/** A prompt as a pane shows it: cut at the width between two words, as Claude Code does, or anywhere, as a shell does. */
function wrapped(prompt: string, width: number, atWords: boolean): string[] {
  const lines = [""];
  for (const piece of atWords ? prompt.split(/(?<= )/) : [...prompt]) {
    if (lines.at(-1) && (lines.at(-1) + piece.trimEnd()).length > width) lines.push("");
    lines[lines.length - 1] += piece;
  }
  return lines;
}

it("a prompt that holds its own signal marks nothing done, however the pane wraps it, and the agent's answer does", () => {
  let alone = 0; // panes where the signal in the prompt fills a line of its own
  for (let i = 0; i < 10_000; i++) {
    const role = pick(["VP Research", "A", "研究", "Аналитик", "QA (v2)"]);
    const words = (n: number) => Array.from({ length: 1 + below(n) }, () => pick([...WORDS, "write", "the last line is", "then,"])).join(" ");
    const mention = () => pick(["", '"', "`"]) + `${role}: DONE` + pick(["", '"', ".", "`"]);
    const prompt = [`Do ${words(20)}`, mention(), ...(below(3) ? [] : [words(8), mention()]), ...(below(2) ? [] : [words(8)])].join(" ");
    const [first, next, last] = pick([["> ", "  ", ""], ["│ > ", "│   ", " │"], ["$ claude '", "", ""]]);
    const lines = wrapped(prompt, 8 + below(110), below(3) > 0).map((line, n) => (n ? next : first) + line + last);
    const pane = lines.slice(below(4) ? 0 : below(lines.length)).join("\n"); // now and then the top has scrolled away
    const input = JSON.stringify({ role, prompt, pane });
    if (isDoneSignal(pane, role)) alone++;
    expect(isDoneSignal(pane, role, prompt), input).toBe(false);
    // A | block in the swarm file keeps its line breaks, also inside the signal. The pane shows a space there.
    expect(isDoneSignal(pane, role, prompt.replaceAll(" ", "\n")), input).toBe(false);
    const answer = pick(["", "\n\n⏺ All of it is written.\n", "\n✻ Working…"]) + `\n⏺ ${role}: DONE\n\n> `;
    // With only a few letters left above the answer, it can look like the prompt's last line: not done is the safe reading.
    if (pane.startsWith(first) || pane.replace(/[^\p{L}\p{N}]/gu, "").length >= 40) {
      expect(isDoneSignal(pane + answer, role, prompt), input).toBe(true);
    }
  }
  expect(alone).toBeGreaterThan(100);
}, 60_000);

const ODD = [null, 5, 0, -1, 1.5, "<.nan>", "<.inf>", 3_600_000, 1e300, true, "", "  ", "2h", "A", "B", " A ", "A\nB", "é: x",
  "x".repeat(5000), "$(id)", "🚀", [], ["A"], [["A"]], [null], {}, { a: 1 }];
/** The good value, or now and then one of a wrong type or shape. */
const mostly = (good: unknown): unknown => (below(16) ? good : pick(ODD));

it("a swarm file is refused with a message about the file, or every role in it can start and finish", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentswarm-properties-"));
  const file = join(dir, "swarm.yaml");
  let accepted = 0;
  for (let i = 0; i < 1000; i++) {
    const vps = ["A", "B", "C"].slice(below(3)).map((role) =>
      mostly({ role: mostly(role), prompt: mostly("Do it."), model: mostly("opus"), depends_on: mostly(pick([[], ["C"], ["B"]])) }));
    const swarm = { name: mostly("n"), session: mostly("s"), poll_interval: mostly(5), max_runtime: mostly(5), idle_timeout: mostly(5) };
    const doc = { swarm: mostly(swarm), ceo: mostly({ prompt: mostly("Lead.") }), vps: mostly(vps) };
    // JSON is YAML too, and quicker to read; YAML's own NaN is .nan, with no quotes. Now and then a file is cut off.
    const yaml = below(8) ? JSON.stringify(doc).replace(/"<(.+?)>"/g, "$1") : stringify(doc).slice(0, below(400));
    writeFileSync(file, yaml);
    let config: SwarmConfig;
    try {
      config = loadSwarmConfig(file);
    } catch (e) {
      expect(e, `${e} for the file:\n${yaml}`).not.toBeInstanceOf(TypeError);
      continue;
    }
    accepted++;
    const started = new Set<string>();
    for (const { role, prompt, depends_on } of config.vps) {
      expect([typeof role, typeof prompt, Array.isArray(depends_on)], yaml).toEqual(["string", "string", true]);
      expect(prompt.trim() !== "" && isDoneSignal(`${role}: DONE`, role), yaml).toBe(true);
    }
    for (const _ of config.vps)
      for (const vp of config.vps) if (vp.depends_on?.every((dep) => started.has(dep))) started.add(vp.role);
    expect(started.size, yaml).toBe(config.vps.length);
    const pause = config.swarm.poll_interval * 1000;
    expect(pause > 0 && pause < 2 ** 31, yaml).toBe(true); // a longer pause than Node's timer holds is no pause at all
  }
  rmSync(dir, { recursive: true });
  expect(accepted).toBeGreaterThan(100); // so the checks above did run
}, 60_000);

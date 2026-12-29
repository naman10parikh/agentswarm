import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, getPaneCount, splitPane } from "../src/tmux.js";

// A stand-in tmux that keeps the active pane's width and height and the number of panes. As in tmux, a split halves
// the active pane and is refused when that pane is under 3 cells, and the tiled layout makes all panes even again.
// The person's own tmux is never touched.
const realPath = process.env.PATH;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-split-"));
  writeFileSync(
    join(dir, "tmux"),
    `#!/bin/sh
state="${join(dir, "state")}"
if [ "$1" = new-session ]; then echo "220 55 1" > "$state"; exit 0; fi
read w h n < "$state"
case "$1" in
  split-window)
    if [ "$4" = -h ]; then
      [ "$w" -ge 3 ] || exit 1
      w=$(( (w - 1) / 2 ))
    else
      [ "$h" -ge 3 ] || exit 1
      h=$(( (h - 1) / 2 ))
    fi
    echo "$w $h $((n + 1))" > "$state" ;;
  select-layout)
    rows=1; cols=1
    while [ $((rows * cols)) -lt "$n" ]; do
      rows=$((rows + 1))
      if [ $((rows * cols)) -lt "$n" ]; then cols=$((cols + 1)); fi
    done
    echo "$(( (221 - cols) / cols )) $(( (56 - rows) / rows )) $n" > "$state" ;;
  list-panes)
    i=0
    while [ "$i" -lt "$n" ]; do echo "$i"; i=$((i + 1)); done ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${dir}:${realPath}`;
});
afterAll(() => {
  process.env.PATH = realPath;
  rmSync(dir, { recursive: true, force: true });
});

describe("splitPane", () => {
  it("makes one pane per VP for a swarm of 12", () => {
    createSession("swarm-split", "swarm.yaml");
    // The same loop as deploy() in src/ceo.ts.
    for (let i = 1; i < 12; i++) {
      expect(splitPane("swarm-split", i % 2 === 0 ? "v" : "h")).toBe(i);
    }
    expect(getPaneCount("swarm-split")).toBe(12);
  }, 20_000);
});

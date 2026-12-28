import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";

it("a --limit below 1 falls back to the usual limit, as a --limit that is no number does", () => {
  const args = ["node_modules/tsx/dist/cli.mjs", "src/ceo.ts", "memory-search", "swarm", "--limit", "-1"];
  const res = spawnSync(process.execPath, args, { encoding: "utf8" });
  expect(res.stdout.match(/^ +\[\d+\] /gm), res.stderr).toHaveLength(5);
}, 60_000);

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSwarmConfig } from "../src/loader.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-empty-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("loadSwarmConfig with no VPs", () => {
  it("rejects an empty vps list, as the bash validator does", () => {
    const file = join(dir, "empty.yaml");
    writeFileSync(file, "swarm:\n  name: n\n  session: s\nceo:\n  prompt: hi\nvps: []\n");
    expect(() => loadSwarmConfig(file)).toThrow(/'vps' list is empty/);
  });
});

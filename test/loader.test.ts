import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSwarmConfig } from "../src/loader.js";

// Write each YAML fixture to a real temp file because loadSwarmConfig reads
// from a path (matching how the CLI invokes it).
let dir: string;
const write = (name: string, body: string): string => {
  const p = join(dir, name);
  writeFileSync(p, body);
  return p;
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentswarm-test-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const VALID = `
swarm:
  name: my-swarm
  session: swarm-my
  poll_interval: 60
  max_runtime: 90
  idle_timeout: 200
ceo:
  prompt: |
    You are the CEO.
  model: opus
  context:
    - CLAUDE.md
vps:
  - role: VP Alpha
    pane: 1
    prompt: |
      Do alpha work. Say "VP Alpha: DONE" when finished.
    model: sonnet
  - role: VP Beta
    pane: 2
    prompt: |
      Do beta work. Say "VP Beta: DONE" when finished.
    model: haiku
    depends_on:
      - VP Alpha
`;

describe("loadSwarmConfig — valid configs", () => {
  it("parses a well-formed swarm config", () => {
    const cfg = loadSwarmConfig(write("valid.yaml", VALID));
    expect(cfg.swarm.name).toBe("my-swarm");
    expect(cfg.swarm.session).toBe("swarm-my");
    expect(cfg.swarm.poll_interval).toBe(60);
    expect(cfg.ceo.model).toBe("opus");
    expect(cfg.vps).toHaveLength(2);
    expect(cfg.vps[0].role).toBe("VP Alpha");
    expect(cfg.vps[1].depends_on).toEqual(["VP Alpha"]);
  });

  it("applies sensible defaults for optional swarm fields", () => {
    const minimal = `
swarm:
  name: m
  session: swarm-m
ceo:
  prompt: hi
vps:
  - role: Only
    prompt: do it
`;
    const cfg = loadSwarmConfig(write("minimal.yaml", minimal));
    expect(cfg.swarm.poll_interval).toBe(120);
    expect(cfg.swarm.max_runtime).toBe(180);
    expect(cfg.swarm.idle_timeout).toBe(300);
    expect(cfg.ceo.model).toBe("opus");
    // No model in the file: none is passed to the agent, so Claude Code uses its own default.
    expect(cfg.vps[0].model).toBeUndefined();
    expect(cfg.vps[0].pane).toBe(1);
    expect(cfg.vps[0].workdir).toBe(".");
    expect(cfg.vps[0].depends_on).toEqual([]);
  });
});

describe("loadSwarmConfig — a role name is one line of text", () => {
  it("reads a number as text, so a role named 1 does not end the run after its tmux session opened", () => {
    const numbers = VALID.replace("role: VP Alpha", "role: 1").replace("      - VP Alpha", "      - 1");
    const cfg = loadSwarmConfig(write("number-role.yaml", numbers));
    expect(cfg.vps[0].role).toBe("1");
    expect(cfg.vps[1].depends_on).toEqual(["1"]);
  });

  it("keeps a number as the file writes it, because the DONE line says 1.0 and not 1", () => {
    const numbers = VALID.replace("role: VP Alpha", "role: 1.0").replace("      - VP Alpha", "      - 1.0");
    const cfg = loadSwarmConfig(write("decimal-role.yaml", numbers));
    expect(cfg.vps[0].role).toBe("1.0");
    expect(cfg.vps[1].depends_on).toEqual(["1.0"]);
  });

  it("drops spaces and line breaks around a name, because its DONE line does not have them", () => {
    const block = VALID.replace("role: VP Alpha", "role: |\n      VP Alpha").replace("- VP Alpha", '- " VP Alpha "');
    const cfg = loadSwarmConfig(write("block-role.yaml", block));
    expect(cfg.vps[0].role).toBe("VP Alpha");
    expect(cfg.vps[1].depends_on).toEqual(["VP Alpha"]);
  });
});

describe("loadSwarmConfig — validation errors", () => {
  it("names what is wrong in a file of the wrong shape, not an error of its own code", () => {
    const wrong: [string, RegExp][] = [
      ["", /Missing 'swarm' section/],
      ["# only a comment\n", /Missing 'vps' section/],
      [`${VALID}  -\n`, /vps\[2\]\.role is required/],
      [VALID.replace("role: VP Alpha", "role: [VP Alpha]"), /vps\[0\]\.role is required/],
      [VALID.replace(/prompt: \|\n {6}Do beta.*\n/, "prompt: 5\n"), /vps\[1\]\.prompt is required, as text/],
      [VALID.replace(/prompt: \|\n {4}You.*\n/, "prompt: 5\n"), /ceo\.prompt is required, as text/],
      [VALID.replace("depends_on:\n      - VP Alpha", "depends_on: VP Alpha"), /vps\[1\]\.depends_on must be a list/],
      [VALID.replace("depends_on:\n      - VP Alpha", "depends_on: 5"), /vps\[1\]\.depends_on must be a list/],
    ];
    for (const [yaml, message] of wrong) expect(() => loadSwarmConfig(write("shape.yaml", yaml))).toThrow(message);
  });

  it("rejects a poll_interval longer than Node's timer holds, which would poll without a pause", () => {
    const poll = VALID.replace("poll_interval: 60", "poll_interval: 3600000");
    expect(() => loadSwarmConfig(write("long-poll.yaml", poll))).toThrow(/swarm\.poll_interval is in seconds/);
  });

  it("rejects a session name that tmux or the status file cannot use", () => {
    for (const session of ["swarm-v1.2", "team:content", "team/content"]) {
      const bad = VALID.replace("session: swarm-my", `session: ${session}`);
      expect(() => loadSwarmConfig(write("session-name.yaml", bad))).toThrow(
        /swarm\.session must not contain a dot/,
      );
    }
  });

  it("rejects a config missing the swarm section", () => {
    const bad = `ceo:\n  prompt: hi\nvps:\n  - role: A\n    prompt: x\n`;
    expect(() => loadSwarmConfig(write("no-swarm.yaml", bad))).toThrow(
      /swarm/,
    );
  });

  it("rejects roles that wait on each other in a circle, and a role that waits on itself", () => {
    const circle = VALID.replace("    model: sonnet\n", "    model: sonnet\n    depends_on: [VP Beta]\n");
    expect(() => loadSwarmConfig(write("circle.yaml", circle))).toThrow(
      /can never start: VP Alpha, VP Beta/,
    );
    const self = VALID.replace("      - VP Alpha", "      - VP Beta");
    expect(() => loadSwarmConfig(write("self.yaml", self))).toThrow(
      /can never start: VP Beta/,
    );
  });

  it("rejects a config missing the ceo section", () => {
    const bad = `swarm:\n  name: n\n  session: s\nvps:\n  - role: A\n    prompt: x\n`;
    expect(() => loadSwarmConfig(write("no-ceo.yaml", bad))).toThrow(/ceo/);
  });

  it("rejects a time setting that is not a number", () => {
    const runtime = VALID.replace("max_runtime: 90", "max_runtime: 2h");
    expect(() => loadSwarmConfig(write("runtime.yaml", runtime))).toThrow(
      /swarm\.max_runtime must be a number/,
    );
    const poll = VALID.replace("poll_interval: 60", "poll_interval: 2m");
    expect(() => loadSwarmConfig(write("poll.yaml", poll))).toThrow(
      /swarm\.poll_interval must be a number/,
    );
  });

  it("rejects duplicate VP role names", () => {
    const bad = `
swarm:
  name: n
  session: s
ceo:
  prompt: hi
vps:
  - role: Dup
    prompt: a
  - role: Dup
    prompt: b
`;
    expect(() => loadSwarmConfig(write("dup.yaml", bad))).toThrow(
      /Duplicate role: Dup/,
    );
  });

  it("rejects a depends_on that references an unknown role", () => {
    const bad = `
swarm:
  name: n
  session: s
ceo:
  prompt: hi
vps:
  - role: A
    prompt: a
    depends_on:
      - Ghost
`;
    expect(() => loadSwarmConfig(write("badep.yaml", bad))).toThrow(
      /depends_on "Ghost"/,
    );
  });
});

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";

describe("agentswarm-sh run", () => {
  it("stops on an option it does not know, so a mistyped --dry never deploys", () => {
    // The config file does not exist, so this test can never start a swarm.
    const res = spawnSync("bash", ["src/cli.sh", "run", "--dryrun", "no-such-swarm.yaml"], { encoding: "utf8" });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("unknown option: --dryrun");
  });
});

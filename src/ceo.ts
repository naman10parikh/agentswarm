#!/usr/bin/env node

import { Command } from "commander";
import chalk from "chalk";
import { writeFileSync, readFileSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { loadSwarmConfig } from "./loader.js";
import { recordRun, readRuns } from "./run-log.js";
import { searchMemory } from "./memory-search.js";
import { isDoneSignal, trackIdle, vpLaunchCommand, waitingCommand } from "./vp.js";
import {
  hasTmux,
  sessionExists,
  sessionId,
  sessionOwner,
  killSession,
  createSession,
  splitPane,
  tileLayout,
  sendKeys,
  renamePane,
  enablePaneTitles,
  capturePaneOutput,
  listSwarmSessions,
} from "./tmux.js";
import type { SwarmState, VpState, VpStatus } from "./types.js";

const log = (msg: string) =>
  console.log(`${chalk.cyan("[agentswarm]")} ${msg}`);
const err = (msg: string) =>
  console.error(`${chalk.red("[agentswarm]")} ${msg}`);

// ─── Deploy ───

async function deploy(configPath: string, dryRun: boolean): Promise<void> {
  const config = loadSwarmConfig(configPath);
  const { swarm, vps } = config;

  log(`${chalk.bold(swarm.name)} — ${vps.length} VPs`);
  log(
    `Session: ${swarm.session} | Poll: ${swarm.poll_interval}s | Max: ${swarm.max_runtime}m | Idle: ${swarm.idle_timeout}s`,
  );
  console.log();

  // Show VP plan
  for (const vp of vps) {
    const deps =
      vp.depends_on && vp.depends_on.length > 0
        ? chalk.dim(` → waits for ${vp.depends_on.join(", ")}`)
        : "";
    log(`  [${vp.pane}] ${chalk.bold(vp.role)} (${vp.model ?? "default model"})${deps}`);
  }
  console.log();

  if (dryRun) {
    log(chalk.yellow("DRY RUN — nothing deployed."));
    for (const vp of vps) {
      console.log(chalk.dim(`  ${vp.role}: ${vp.prompt.slice(0, 100)}...`));
    }
    return;
  }

  // Preflight
  if (!hasTmux()) {
    err("tmux is required. Install: brew install tmux");
    process.exit(1);
  }

  // Kill an existing session, but only one that this swarm file opened. Any other is the person's own, or another swarm's.
  if (sessionExists(swarm.session)) {
    if (sessionOwner(swarm.session) !== resolve(configPath)) {
      throw new Error(
        `A tmux session named "${swarm.session}" is open, and this swarm file did not open it. Nothing was deployed. Give swarm.session another name, or close that session with: agentswarm stop ${swarm.session}`,
      );
    }
    log(`Killing existing session: ${swarm.session}`);
    killSession(swarm.session);
  }

  // The last run's status file may say every VP is done. Remove it, so nobody reads it as this run's result.
  rmSync(`/tmp/agentswarm-${swarm.session}-status.json`, { force: true });

  // Create session
  log(`Creating tmux session: ${chalk.green(swarm.session)}`);
  createSession(swarm.session, resolve(configPath));
  // The tmux helpers swallow errors, and tmux renames a session whose name holds a . or a :, so look before deploying.
  if (!sessionExists(swarm.session)) {
    throw new Error(
      `tmux did not open a session named "${swarm.session}". Nothing was deployed. A session name cannot hold . or :`,
    );
  }
  enablePaneTitles(swarm.session);

  // Create panes — pane 0 already exists, split for each additional VP
  for (let i = 1; i < vps.length; i++) {
    const direction = i % 2 === 0 ? "v" : "h";
    splitPane(swarm.session, direction);
  }
  tileLayout(swarm.session);

  // Name and deploy each VP
  const state: SwarmState = {
    config,
    startedAt: new Date().toISOString(),
    sessionName: swarm.session,
    vps: [],
    pollCount: 0,
    allDone: false,
  };

  for (let i = 0; i < vps.length; i++) {
    const vp = vps[i];
    const paneIndex = i; // tmux panes are 0-indexed after creation

    // Name the pane
    renamePane(swarm.session, paneIndex, vp.role);

    // Check if VP has unmet dependencies
    const hasDeps = vp.depends_on && vp.depends_on.length > 0;
    const initialStatus: VpStatus = hasDeps ? "pending" : "deploying";

    state.vps.push({
      config: vp,
      paneIndex,
      status: initialStatus,
      deployedAt: null,
      doneAt: null,
      lastActivity: Date.now(),
      outputLines: [],
    });

    if (!hasDeps) {
      // Deploy immediately
      sendKeys(swarm.session, paneIndex, vpLaunchCommand(vp.prompt, vp.model));
      state.vps[i].status = "running";
      state.vps[i].deployedAt = new Date().toISOString();
      log(`  ${chalk.green("▶")} Deployed: ${vp.role} → pane ${paneIndex}`);
    } else {
      // Show waiting message in pane
      sendKeys(swarm.session, paneIndex, waitingCommand(vp.role, vp.depends_on!));
      log(
        `  ${chalk.yellow("⏸")} Pending: ${vp.role} (needs ${vp.depends_on!.join(", ")})`,
      );
    }

    // Brief pause between deployments
    await sleep(500);
  }

  console.log();
  log(`${chalk.green("All VPs initialized.")} Starting monitoring loop...`);
  log(`Attach: ${chalk.cyan(`tmux attach -t ${swarm.session}`)}`);
  console.log();

  // ─── Monitoring loop ───
  await monitorLoop(state);
}

async function monitorLoop(state: SwarmState): Promise<void> {
  const { config, sessionName } = state;
  const pollMs = config.swarm.poll_interval * 1000;
  const maxMs = config.swarm.max_runtime * 60 * 1000;
  const idleTimeout = config.swarm.idle_timeout;
  const startTime = Date.now();
  const ownSession = sessionId(sessionName);

  while (true) {
    const elapsed = Date.now() - startTime;

    // Max runtime check
    if (elapsed > maxMs) {
      log(
        chalk.yellow(
          `Max runtime reached (${config.swarm.max_runtime}m). Shutting down.`,
        ),
      );
      break;
    }

    // Stopped, or replaced by a newer run with the same name: those panes are not this run's to read or type into.
    const current = sessionId(sessionName);
    if (ownSession && current && current !== ownSession) {
      throw new Error(`Session "${sessionName}" was stopped or replaced before every VP was done. This run ends here.`);
    }

    state.pollCount++;

    // Check each VP
    let doneCount = 0;
    let deployedPending = false;

    for (const vp of state.vps) {
      if (vp.status === "done") {
        doneCount++;
        continue;
      }

      // Check pending VPs — deploy if deps are met
      if (vp.status === "pending") {
        const depsReady = (vp.config.depends_on ?? []).every(
          (dep) =>
            state.vps.find((v) => v.config.role === dep)?.status === "done",
        );

        if (depsReady) {
          sendKeys(sessionName, vp.paneIndex, vpLaunchCommand(vp.config.prompt, vp.config.model));
          vp.status = "running";
          vp.deployedAt = new Date().toISOString();
          deployedPending = true;
          log(`  ${chalk.green("▶")} Deployed: ${vp.config.role} (deps met)`);
        }
        continue;
      }

      // Check running VPs for done signal
      const output = await capturePaneOutput(sessionName, vp.paneIndex, 30);
      const idle = trackIdle(vp, output.split("\n").slice(-10), idleTimeout);

      if (isDoneSignal(output, vp.config.role, vp.config.prompt)) {
        vp.status = "done";
        vp.doneAt = new Date().toISOString();
        doneCount++;
        log(`  ${chalk.green("✓")} Done: ${vp.config.role}`);
        continue;
      }

      // Check for idle: no change in the pane for more than idle_timeout seconds
      if (idle) {
        if (vp.status !== "idle") {
          vp.status = "idle";
          const idleSecs = Math.floor((Date.now() - vp.lastActivity) / 1000);
          log(`  ${chalk.yellow("⏸")} Idle: ${vp.config.role} (${idleSecs}s no output)`);
        }
      } else {
        vp.status = "running";
      }
    }

    // Print status
    printStatus(state, elapsed);

    // Write status file
    writeStatusFile(state);

    // All done?
    if (doneCount === state.vps.length) {
      state.allDone = true;
      console.log();
      log(chalk.green.bold("All VPs complete! Swarm finished."));
      log(`Total time: ${formatElapsed(elapsed)}`);
      writeStatusFile(state);
      break;
    }

    // If we just deployed pending VPs, do a quick re-check soon
    if (deployedPending) {
      await sleep(5000);
      continue;
    }

    await sleep(pollMs);
  }
}

// ─── Status display ───

function printStatus(state: SwarmState, elapsed: number): void {
  const statusIcons: Record<VpStatus, string> = {
    pending: chalk.dim("○"),
    deploying: chalk.blue("◐"),
    running: chalk.cyan("▶"),
    idle: chalk.yellow("⏸"),
    done: chalk.green("✓"),
    failed: chalk.red("✗"),
  };

  console.log();
  console.log(
    `${chalk.cyan.bold("agentswarm")} ${chalk.dim(`poll #${state.pollCount} · ${formatElapsed(elapsed)}`)}`,
  );
  console.log(chalk.dim("─".repeat(55)));

  const doneCount = state.vps.filter((v) => v.status === "done").length;

  for (const vp of state.vps) {
    const icon = statusIcons[vp.status];
    const statusText = vp.status.toUpperCase().padEnd(9);
    const lastLine =
      vp.outputLines.length > 0
        ? chalk.dim(
            ` ${vp.outputLines[vp.outputLines.length - 1]?.slice(0, 50) ?? ""}`,
          )
        : "";
    console.log(
      `  ${icon} ${vp.config.role.padEnd(22)} ${statusText}${lastLine}`,
    );
  }

  console.log();
  console.log(
    `  Progress: ${chalk.bold(`${doneCount}/${state.vps.length}`)} VPs complete`,
  );
}

function writeStatusFile(state: SwarmState): void {
  const file = `/tmp/agentswarm-${state.sessionName}-status.json`;
  const data = {
    timestamp: new Date().toISOString(),
    session: state.sessionName,
    swarmName: state.config.swarm.name,
    pollCount: state.pollCount,
    allDone: state.allDone,
    elapsedMs: Date.now() - new Date(state.startedAt).getTime(),
    vps: state.vps.map((v) => ({
      role: v.config.role,
      pane: v.paneIndex,
      status: v.status,
      model: v.config.model,
      deployedAt: v.deployedAt,
      doneAt: v.doneAt,
    })),
  };
  // Written to a temporary file, then renamed, so a reader never sees a half-written file.
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
  renameSync(`${file}.tmp`, file);
}

// ─── Helpers ───

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** The number after --limit, or the usual one when that is no number above 0. */
function limitFrom(given: string, usual: number): number {
  return Math.max(0, parseInt(given, 10)) || usual;
}

function formatElapsed(ms: number): string {
  const secs = Math.floor(ms / 1000);
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

// ─── CLI ───

const program = new Command();

program
  .name("agentswarm")
  .description("CEO orchestration for AI agent swarms")
  .version("0.2.0");

program
  .command("run")
  .description("Deploy a swarm from config")
  .argument("<config>", "Path to swarm.yaml")
  .option("--dry", "Preview without deploying", false)
  .action(async (configPath: string, opts: { dry: boolean }) => {
    try {
      await deploy(configPath, opts.dry);
    } catch (e) {
      err((e as Error).message);
      process.exit(1);
    }
  });

program
  .command("validate")
  .description("Validate a swarm config")
  .argument("<config>", "Path to swarm.yaml")
  .action((configPath: string) => {
    try {
      const config = loadSwarmConfig(configPath);
      log(chalk.green("✓ Config valid"));
      console.log();
      console.log(`  Swarm:   ${config.swarm.name}`);
      console.log(`  Session: ${config.swarm.session}`);
      console.log(`  VPs:     ${config.vps.length}`);
      console.log();
      for (const vp of config.vps) {
        const deps =
          vp.depends_on && vp.depends_on.length > 0
            ? chalk.dim(` → ${vp.depends_on.join(", ")}`)
            : "";
        console.log(`  [${vp.pane}] ${vp.role} (${vp.model ?? "default model"})${deps}`);
      }
      console.log();
    } catch (e) {
      err((e as Error).message);
      process.exit(1);
    }
  });

program
  .command("status")
  .description("Show status of a running swarm")
  .argument("<session>", "tmux session name")
  .action((session: string) => {
    const statusFile = `/tmp/agentswarm-${session}-status.json`;
    try {
      const raw = readFileSync(statusFile, "utf-8");
      const data = JSON.parse(raw);
      // A finished swarm's file stays readable after a stop; an unfinished one says RUNNING for agents that are gone.
      if (data.vps.some((v: { status: string }) => v.status !== "done") && !sessionExists(session)) {
        err(`Session "${session}" is not running. It ended before every VP was done; its last status is in ${statusFile}`);
        process.exit(1);
      }
      console.log();
      console.log(
        `${chalk.cyan.bold("agentswarm status")} ${chalk.dim(data.timestamp)}`,
      );
      console.log(chalk.dim("─".repeat(55)));
      console.log(
        `  Swarm: ${data.swarmName} | Polls: ${data.pollCount} | ${formatElapsed(data.elapsedMs)}`,
      );
      console.log();

      const icons: Record<string, string> = {
        pending: chalk.dim("○"),
        running: chalk.cyan("▶"),
        idle: chalk.yellow("⏸"),
        done: chalk.green("✓"),
        failed: chalk.red("✗"),
      };

      for (const vp of data.vps) {
        const icon = icons[vp.status] ?? "?";
        console.log(
          `  ${icon} ${vp.role.padEnd(22)} ${vp.status.toUpperCase().padEnd(9)} pane ${vp.pane}`,
        );
      }

      const done = data.vps.filter(
        (v: { status: string }) => v.status === "done",
      ).length;
      console.log();
      console.log(`  Progress: ${done}/${data.vps.length} VPs complete`);
      if (data.allDone) console.log(chalk.green("  All done!"));
      console.log();
    } catch {
      err(`No status file for session "${session}". Is the swarm running?`);
      process.exit(1);
    }
  });

program
  .command("stop")
  .description("Stop a running swarm")
  .argument("<session>", "tmux session name")
  .action((session: string) => {
    if (sessionExists(session)) {
      killSession(session);
      log(chalk.green(`Stopped: ${session}`));
    } else {
      err(`Session "${session}" not found`);
    }
  });

program
  .command("list")
  .description("List running swarm sessions")
  .action(() => {
    const sessions = listSwarmSessions();
    console.log();
    console.log(chalk.cyan.bold("Running swarm sessions:"));
    if (sessions.length === 0) {
      console.log("  (none)");
    } else {
      for (const s of sessions) {
        console.log(`  ${s}`);
      }
    }
    console.log();
  });

program
  .command("memory-search")
  .description("BM25 search over this repo's own knowledge corpus")
  .argument("<query...>", "Search terms")
  .option("--limit <n>", "Max results", "5")
  .action((queryParts: string[], opts: { limit: string }) => {
    const query = queryParts.join(" ");
    const hits = searchMemory(query, limitFrom(opts.limit, 5));
    console.log();
    console.log(`${chalk.cyan.bold("memory-search")} ${chalk.dim(`"${query}"`)}`);
    console.log(chalk.dim("─".repeat(55)));
    if (hits.length === 0) {
      console.log("  (no results)");
    } else {
      let rank = 0;
      for (const h of hits) {
        rank++;
        console.log(
          `  ${chalk.bold(`[${rank}]`)} ${h.path}:${h.line} ${chalk.dim(`(score ${h.score.toFixed(2)})`)}`,
        );
        if (h.snippet) console.log(`      ${chalk.dim(h.snippet.slice(0, 88))}`);
      }
    }
    console.log();
  });

program
  .command("log")
  .description("Show the recent run-log audit trail (logs/runs.jsonl)")
  .option("--limit <n>", "Max entries", "20")
  .action((opts: { limit: string }) => {
    const runs = readRuns(limitFrom(opts.limit, 20));
    console.log();
    console.log(chalk.cyan.bold("agentswarm run-log"));
    console.log(chalk.dim("─".repeat(55)));
    if (runs.length === 0) {
      console.log("  (no runs recorded yet)");
    } else {
      for (const r of runs) {
        const mark = r.outcome === "ok" ? chalk.green("✓") : chalk.red("✗");
        console.log(
          `  ${r.ts}  ${mark}  ${r.command.padEnd(14)} ${String(r.durationMs).padStart(6)}ms${r.error ? "  — " + r.error : ""}`,
        );
      }
    }
    console.log();
  });

program
  .command("sandbox-run")
  .description("Validate a swarm.yaml inside an isolated E2B sandbox")
  .argument("<config>", "Path to swarm.yaml")
  .action(async (configPath: string) => {
    log(`Booting E2B sandbox to validate ${chalk.bold(configPath)} in isolation...`);
    // Loaded only here: the e2b SDK needs a recent Node, and every other command must run on Node 18.
    const { sandboxRun } = await import("./sandbox.js");
    const res = await sandboxRun(configPath);
    log(`Sandbox booted: ${chalk.green(res.sandboxId)}`);
    if (res.stdout) console.log(chalk.dim(`  ${res.stdout}`));
    if (res.stderr) console.error(chalk.red(`  ${res.stderr}`));
    if (res.ok) {
      log(chalk.green(`✓ Config valid (verified inside sandbox)`));
    } else {
      err(`Config invalid (exit ${res.exitCode})`);
      process.exit(1);
    }
  });

// ─── Observability spine: time every invocation and append one audit entry ───
const startedAt = Date.now();
const [invokedCmd, ...invokedRest] = process.argv.slice(2);
function logRun(outcome: "ok" | "error", error?: string): void {
  recordRun({
    ts: new Date().toISOString(),
    command: invokedCmd ?? "(none)",
    args: invokedRest,
    durationMs: Date.now() - startedAt,
    outcome,
    error,
  });
}

// Record every invocation exactly once, including the ones that end in process.exit(1) inside an action
// (an invalid config, a failed sandbox run): failures are the runs a trail most needs.
let logged = false;
function logOnce(outcome: "ok" | "error", error?: string): void {
  if (logged) return;
  logged = true;
  logRun(outcome, error);
}
process.on("exit", (code) => logOnce(code === 0 ? "ok" : "error", code === 0 ? undefined : `exit ${code}`));

program
  .parseAsync()
  .then(() => logOnce("ok"))
  .catch((e) => {
    logOnce("error", e instanceof Error ? e.message : String(e));
    err(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });

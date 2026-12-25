import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { SwarmConfig, VpConfig } from "./types.js";

export function loadSwarmConfig(filePath: string): SwarmConfig {
  const raw = readFileSync(filePath, "utf-8");
  const doc = parse(raw) as Record<string, unknown>;

  // Validate required top-level keys
  const errors: string[] = [];

  if (!doc.swarm || typeof doc.swarm !== "object") {
    errors.push("Missing 'swarm' section");
  }
  if (!doc.ceo || typeof doc.ceo !== "object") {
    errors.push("Missing 'ceo' section");
  }
  if (!doc.vps || !Array.isArray(doc.vps)) {
    errors.push("Missing 'vps' section (must be a list)");
  } else if (doc.vps.length === 0) {
    errors.push("'vps' list is empty");
  }

  if (errors.length > 0) {
    throw new Error(`Invalid swarm.yaml:\n  ${errors.join("\n  ")}`);
  }

  const swarm = doc.swarm as Record<string, unknown>;
  const ceo = doc.ceo as Record<string, unknown>;
  const vpsRaw = doc.vps as Record<string, unknown>[];

  // Validate swarm section
  if (!swarm.name) errors.push("swarm.name is required");
  if (!swarm.session) errors.push("swarm.session is required");
  // The session name goes into tmux commands inside double quotes, where the first four are shell syntax. tmux then
  // expands it as a format, where #(...) runs a command.
  else if (/["$`\\]|#[({]/.test(String(swarm.session))) {
    errors.push('swarm.session must not contain ", $, `, \\, #( or #{');
  }
  // tmux renames a session that holds . or :, so the swarm would never find its own panes. The name is also part of the
  // status file's name, where / would point at a folder that does not exist.
  else if (/[.:/]/.test(String(swarm.session))) {
    errors.push("swarm.session must not contain a dot, a colon or a slash");
  }

  // Text such as "2h" would turn into NaN: the CEO would never reach max_runtime, or would poll without a pause.
  for (const key of ["poll_interval", "max_runtime", "idle_timeout"]) {
    const value = Number(swarm[key] ?? 1);
    if (!(value > 0 && value < Infinity)) {
      errors.push(`swarm.${key} must be a number above 0, with no unit`);
    }
  }

  // Validate CEO
  if (!ceo.prompt) errors.push("ceo.prompt is required");

  // Validate VPs
  const roles = new Set<string>();
  const vps: VpConfig[] = vpsRaw.map((vp, i) => {
    const role = (vp.role as string) ?? "";
    if (!role) errors.push(`vps[${i}].role is required`);
    if (roles.has(role)) errors.push(`Duplicate role: ${role}`);
    roles.add(role);

    if (!vp.prompt) errors.push(`vps[${i}].prompt is required`);

    return {
      role,
      pane: (vp.pane as number) ?? i + 1,
      prompt: ((vp.prompt as string) ?? "").trim(),
      model: vp.model ? String(vp.model) : undefined,
      workdir: (vp.workdir as string) ?? ".",
      depends_on: (vp.depends_on as string[]) ?? [],
      outputs: (vp.outputs as string[]) ?? [],
    };
  });

  // Validate dependency references
  for (const vp of vps) {
    for (const dep of vp.depends_on ?? []) {
      if (!roles.has(dep)) {
        errors.push(
          `${vp.role} depends_on "${dep}" which is not a defined role`,
        );
      }
    }
  }

  // Roles that wait on each other in a circle never start, and nor does a role behind them. Take out every role that
  // can start until no more can: the roles left over are stuck.
  const waiting = new Map(
    vps.map((vp) => [vp.role, [...(vp.depends_on ?? [])]] as const),
  );
  let before: number;
  do {
    before = waiting.size;
    for (const [role, deps] of waiting) {
      if (!deps.some((dep) => waiting.has(dep))) waiting.delete(role);
    }
  } while (waiting.size < before);
  if (waiting.size > 0) {
    errors.push(
      `depends_on goes in a circle, so these roles can never start: ${[...waiting.keys()].join(", ")}`,
    );
  }

  if (errors.length > 0) {
    throw new Error(`Invalid swarm.yaml:\n  ${errors.join("\n  ")}`);
  }

  return {
    swarm: {
      name: swarm.name as string,
      session: swarm.session as string,
      poll_interval: (swarm.poll_interval as number) ?? 120,
      max_runtime: (swarm.max_runtime as number) ?? 180,
      idle_timeout: (swarm.idle_timeout as number) ?? 300,
    },
    ceo: {
      prompt: ((ceo.prompt as string) ?? "").trim(),
      model: (ceo.model as "opus" | "sonnet" | "haiku") ?? "opus",
      context: (ceo.context as string[]) ?? [],
    },
    vps,
  };
}

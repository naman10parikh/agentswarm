import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { SwarmConfig, VpConfig } from "./types.js";

/**
 * A role name as one line of text, as its DONE line shows it: YAML reads 1 as a number, and a block (|) ends in a line
 * break. A list, a map or nothing at all is no name and gives "".
 */
function roleName(value: unknown): string {
  return typeof value === "object" ? "" : String(value ?? "").replace(/\s*\n\s*/g, " ").trim();
}

const isFilledText = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

export function loadSwarmConfig(filePath: string): SwarmConfig {
  const raw = readFileSync(filePath, "utf-8");
  const doc = (parse(raw) ?? {}) as Record<string, unknown>; // an empty file reads as null

  // The same file with every value as the text it was written as: YAML reads a role 1.0 as the number 1, but its DONE
  // line says 1.0.
  const written = (parse(raw, { schema: "failsafe" }) ?? {}) as { vps?: Array<Record<string, unknown> | null> };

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
  const vpsRaw = doc.vps as (Record<string, unknown> | null)[];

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

  // Node's timer fires at once when it is given 2^31 milliseconds or more: that too would poll without a pause.
  if (Number(swarm.poll_interval) * 1000 >= 2 ** 31) {
    errors.push("swarm.poll_interval is in seconds and can be at most 2147483 (24 days)");
  }

  // Validate CEO
  if (!isFilledText(ceo.prompt)) errors.push("ceo.prompt is required, as text");

  // Validate VPs
  const roles = new Set<string>();
  const vps: VpConfig[] = vpsRaw.map((entry, i) => {
    const vp = entry ?? {}; // a dash with nothing after it
    const asWritten = written.vps?.[i] ?? {};
    const name = (value: unknown, text: unknown): string => roleName(["number", "boolean"].includes(typeof value) ? text : value);
    const role = name(vp.role, asWritten.role);
    if (!role) errors.push(`vps[${i}].role is required`);
    if (roles.has(role)) errors.push(`Duplicate role: ${role}`);
    roles.add(role);

    if (!isFilledText(vp.prompt)) errors.push(`vps[${i}].prompt is required, as text`);

    const dependsOn = vp.depends_on || [];
    if (!Array.isArray(dependsOn)) errors.push(`vps[${i}].depends_on must be a list of role names`);

    return {
      role,
      pane: (vp.pane as number) ?? i + 1,
      prompt: String(vp.prompt ?? "").trim(),
      model: vp.model ? String(vp.model) : undefined,
      workdir: (vp.workdir as string) ?? ".",
      depends_on: Array.isArray(dependsOn)
        ? dependsOn.map((dep, n) => name(dep, (asWritten.depends_on as unknown[] | undefined)?.[n]))
        : [],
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

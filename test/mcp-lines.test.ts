import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";

/** Pipe the lines into the MCP server as a script does, with the input closed right after them, and read its answers. */
function answers(...lines: unknown[]) {
  const input = lines.map((line) => JSON.stringify(line)).join("\n");
  const args = ["node_modules/tsx/dist/cli.mjs", "src/mcp-server.ts"];
  const res = spawnSync(process.execPath, args, { input, encoding: "utf8", timeout: 50_000 });
  expect(res.status, res.stderr).toBe(0);
  return res.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
}
const call = (id: number, params?: object) => ({ jsonrpc: "2.0", id, method: "tools/call", params });
const search = (args: object) => ({ name: "memory_search", arguments: args });

it("the MCP server answers each request once under its own id, whatever lines come between", () => {
  const query = "swarm\u{2028}status\u{2029}file"; // JSON text may hold these two line separators as they are
  const got = answers(
    null, 12, [], "text", { id: 1 },
    call(2),
    call(3, { name: "toString", arguments: {} }),
    { jsonrpc: "2.0", id: 4, method: "toString" },
    call(5, search({ query, limit: 1 })),
    { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 5 } },
    call(6, search({ query, limit: -1 })),
    { jsonrpc: "2.0", id: 7, method: "tools/list" },
    { jsonrpc: "2.0", id: 8, method: "m".repeat(200_000) }, // the answer repeats the name, so it is over 64 KB
    { jsonrpc: "2.0", id: 9, method: "ping" },
  );
  const invalid = { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  expect(got.slice(0, 5)).toEqual(Array(5).fill(invalid));
  expect(got.slice(5).map((a) => [a.id, a.error?.code])).toEqual([
    [2, -32601], [3, -32601], [4, -32601], [5, undefined], [6, undefined], [7, undefined], [8, -32601], [9, undefined],
  ]);
  expect(got[12].result).toEqual({});
  expect(got[8].result.structuredContent.query).toBe(query);
  expect(got[9].result.structuredContent.hits).toHaveLength(5); // a limit below 1 is no limit: the usual 5
  expect(got[10].result.tools).toHaveLength(3);
  expect(got[11].error.message).toHaveLength(200_000 + "Method not found: ".length);
}, 60_000);

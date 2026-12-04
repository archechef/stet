/**
 * The MCP tools are an interface agents are configured against: from 1.0 on, a tool renamed, an
 * argument renamed or retyped, or a new required argument breaks every agent set up for an older
 * Stet (release readiness: compatibility baselines for 1.x). Descriptions may change; names,
 * types, required arguments and enums may only grow, and only by adding optional arguments.
 * Change this baseline deliberately, with a note in the changelog.
 */
import { describe, expect, it } from "vitest";
import { PROFILES } from "../src/lang/index.js";
import { TOOLS, toolsFor } from "../src/mcp.js";

/** A schema without its descriptions: what an agent's call must match. */
const contract = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(contract)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => k !== "description")
            .map(([k, x]) => [k, contract(x)]),
        )
      : v;

const tools = (defs = TOOLS) => Object.fromEntries(defs.map((t) => [t.name, contract(t.inputSchema)]));

const BASELINE_1X = {
  stet_status: { type: "object", properties: {}, additionalProperties: false },
  stet_submit: {
    type: "object",
    properties: {
      title: { type: "string" },
      rationale: { type: "string" },
      groups: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["linked", "atomic", "related"] },
            title: { type: "string" },
            rationale: { type: "string" },
            where: { type: "array", items: { type: "string" } },
            reason: { type: "string" },
            parts: {
              type: "array",
              items: {
                type: "object",
                properties: { title: { type: "string" }, where: { type: "array", items: { type: "string" } } },
                required: ["title", "where"],
                additionalProperties: false,
              },
            },
          },
          required: ["kind", "title", "where"],
          additionalProperties: false,
        },
      },
      notes: {
        type: "array",
        items: {
          type: "object",
          properties: { where: { type: "array", items: { type: "string" } }, note: { type: "string" } },
          required: ["where", "note"],
          additionalProperties: false,
        },
      },
    },
    required: ["title"],
    additionalProperties: false,
  },
  stet_sync: { type: "object", properties: {}, additionalProperties: false },
  stet_get_feedback: { type: "object", properties: { ack: { type: "boolean" } }, additionalProperties: false },
  stet_list: { type: "object", properties: { status: { type: "array", items: { type: "string" } }, file: { type: "string" } }, additionalProperties: false },
  stet_show: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  stet_reply: {
    type: "object",
    properties: { itemId: { type: "string" }, text: { type: "string" } },
    required: ["itemId", "text"],
    additionalProperties: false,
  },
  stet_withdraw: {
    type: "object",
    properties: { itemIds: { type: "array", items: { type: "string" } }, reason: { type: "string" } },
    required: ["itemIds"],
    additionalProperties: false,
  },
  stet_group: {
    type: "object",
    properties: {
      itemIds: { type: "array", items: { type: "string" } },
      kind: { type: "string", enum: ["linked", "atomic", "related"] },
      title: { type: "string" },
      rationale: { type: "string" },
      reason: { type: "string" },
      parts: {
        type: "array",
        items: {
          type: "object",
          properties: { title: { type: "string" }, itemIds: { type: "array", items: { type: "string" } } },
          required: ["title", "itemIds"],
          additionalProperties: false,
        },
      },
    },
    required: ["itemIds", "kind", "title"],
    additionalProperties: false,
  },
  stet_ungroup: { type: "object", properties: { groupId: { type: "string" } }, required: ["groupId"], additionalProperties: false },
};

describe("the MCP tools, pinned for 1.x", () => {
  it("have the names, arguments, types and required arguments of the baseline", () => {
    expect(tools()).toEqual(BASELINE_1X);
  });

  it("are the same for every language (only the examples in descriptions differ)", () => {
    for (const p of PROFILES) expect(tools(toolsFor(p)), p.name).toEqual(BASELINE_1X);
  });

  it("refuse unknown arguments, so a misspelt one is an error and not silently dropped", () => {
    for (const t of TOOLS) expect((t.inputSchema as { additionalProperties?: boolean }).additionalProperties, t.name).toBe(false);
  });
});

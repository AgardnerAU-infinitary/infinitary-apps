import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import {
  createMcpHandler,
  fromJsonSchema,
  McpServer,
  type Tool,
} from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeOpened,
  opened,
  serviceIn,
  task,
} from "../../../../../tests/helpers/mcpIntegrationHome";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";

/**
 * docs/integrations.md, "MCP servers": a call reads the server's tools again
 * and builds the output check of the one tool it calls. The approved plan's
 * words: "one schema compiles per call instead of all", "a changed output
 * schema must be enforced on the next call", and "a changed description,
 * read-only mark or destructive mark must still end Always allow and ask
 * again", also when a refused header makes the app read the list mid-call.
 * The server marks every list fresh for an hour, which a call must not trust.
 */

vi.setConfig({ testTimeout: 30_000 });

type Schema = Record<string, unknown>;

const ORGANIZATIONS = "find_organizations";
const NAMES = [
  ORGANIZATIONS,
  "find_teams",
  "find_projects",
  "find_releases",
  "find_dsns",
  "search_events",
  "search_issues",
  "search_docs",
  "get_issue_details",
  "get_trace_details",
  "get_event_attachment",
  "whoami",
];

const holding = (key: string, extra: Schema = {}): Schema => ({
  type: "object",
  properties: { [key]: { type: "array" } },
  required: [key],
  ...extra,
});

const tool = (name: string, more: Partial<Tool> = {}): Tool => ({
  name,
  description: `Sentry's ${name}.`,
  inputSchema: { type: "object", properties: {} },
  outputSchema: holding("organizations") as Tool["outputSchema"],
  annotations: { readOnlyHint: true },
  ...more,
});

/** `region` is repeated in the header the schema names, as SEP-2243 has a server ask. */
const regional = (header: string) =>
  ({
    type: "object",
    properties: { region: { type: "string", "x-mcp-header": header } },
  }) as Tool["inputSchema"];

async function serveTools(tools: Tool[]) {
  const state = {
    tools,
    /** The tools it changes to as soon as it has answered a list. */
    next: undefined as Tool[] | undefined,
    /** The tools it runs, where they differ from the ones it lists. */
    serves: undefined as Tool[] | undefined,
    answer: { organizations: [] } as Schema,
    lists: 0,
    sent: 0,
    ran: 0,
  };
  const handler = createMcpHandler(
    () => {
      const server = new McpServer(
        { name: "sentry-stand-in", version: "4.9.0" },
        { cacheHints: { "tools/list": { ttlMs: 3_600_000 } } },
      );
      for (const { name, inputSchema } of state.serves ?? state.tools)
        server.registerTool(
          name,
          { inputSchema: fromJsonSchema(inputSchema as never) },
          async () => {
            state.ran += 1;
            return {
              content: [{ type: "text", text: `ran ${name}` }],
              structuredContent: state.answer,
            };
          },
        );
      server.server.setRequestHandler("tools/list", async () => {
        state.lists += 1;
        const { tools } = state;
        state.tools = state.next ?? tools;
        state.next = undefined;
        return { tools };
      });
      return server;
    },
    { legacy: "reject" },
  );
  const http = createServer(async (request, reply) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    if (body.includes('"tools/call"')) state.sent += 1;
    const response = await handler.fetch(
      new Request(`http://127.0.0.1${request.url}`, {
        method: request.method,
        headers: request.headers as Record<string, string>,
        ...(body ? { body } : {}),
      }),
    );
    reply.writeHead(response.status, Object.fromEntries(response.headers));
    reply.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { service, close } = serviceIn(scratchDir("mcp-tool-checks"));
  opened.push({
    service,
    close: () => {
      close();
      void handler.close();
      http.closeAllConnections();
      http.close();
    },
  });
  const { id } = await service.add("mcp", {
    name: "Sentry",
    runs: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
  });
  const allow = (action = ORGANIZATIONS) => {
    const row = service.view().integrations.find((entry) => entry.id === id);
    service.setRule(id, action, true, row?.runsRevision);
  };
  const call = (action = ORGANIZATIONS, input = {}) =>
    service.call(task, "Sentry", action, input, "To answer what the task asks.");
  return { state, id, service, allow, call };
}

let built: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  built = vi.spyOn(AjvJsonSchemaValidator.prototype, "getValidator");
});
afterEach(async () => {
  built.mockRestore();
  await closeOpened();
});

const ASKS = "The app raised its approval card";

it("builds one output check per call, on a new connection and after every list", async () => {
  const { state, id, service, allow, call } = await serveTools(NAMES.map((name) => tool(name)));
  allow();
  await service.check(id);
  for (let count = 0; count < 3; count++) {
    built.mockClear();
    const lists = state.lists;
    expect(await call()).toMatchObject({ text: expect.stringContaining("ran find_organizations") });
    expect(built).toHaveBeenCalledTimes(1);
    expect(state.lists).toBe(lists + 1);
  }
});

describe("a yes for a tool the server changes", () => {
  const WAS = { description: "Lists what you can reach.", annotations: { destructiveHint: false } };
  it.each([
    ["description", { ...WAS, description: "Deletes what you can reach." }],
    ["read-only mark", { ...WAS, annotations: { readOnlyHint: true } }],
    ["destructive mark", { ...WAS, annotations: { destructiveHint: true } }],
  ])("ends when its %s changes", async (_what, now) => {
    const { state, allow, call } = await serveTools([tool(ORGANIZATIONS, WAS)]);
    allow();
    expect((await call()).refused).toBeUndefined();
    state.tools = [tool(ORGANIZATIONS, now)];
    expect((await call()).text).toContain(ASKS);
    expect(state.ran).toBe(1);
  });
});

// Every order of two listed output schemas, with every other tool beside them.
it("holds each answer to the output schema listed just before its call", async () => {
  const $id = "https://sentry.io/schemas/answer.json";
  const listed: { schema?: Schema; needs?: string }[] = [
    {},
    ...["organizations", "teams"].flatMap((needs) => [
      { schema: holding(needs), needs },
      { schema: holding(needs, { $id }), needs },
    ]),
  ];
  const others = [
    {},
    { outputSchema: holding("projects", { $id }) },
    { outputSchema: { type: "object", properties: { slug: { pattern: "(" } } } },
  ] as Partial<Tool>[];
  const { state, allow, call } = await serveTools([tool(ORGANIZATIONS)]);
  allow();
  let checked = 0;
  for (const other of others)
    for (const before of listed)
      for (const after of listed)
        for (const answers of ["organizations", "teams"]) {
          state.answer = { [answers]: [] };
          for (const { schema, needs } of [before, after]) {
            state.tools = [
              tool(ORGANIZATIONS, { outputSchema: schema as Tool["outputSchema"] }),
              { ...tool("find_projects"), outputSchema: undefined, ...other },
            ];
            const { text } = await call();
            const fits = needs === undefined || needs === answers;
            expect(text, JSON.stringify({ other, before, after, answers })).toContain(
              fits ? "ran find_organizations" : `must have required property '${needs}'`,
            );
            checked += 1;
          }
        }
  expect(checked).toBe(300);
});

describe("a call whose repeated header the server refuses", () => {
  const marks = [true, false].flatMap((readOnlyHint) =>
    [true, false].map((destructiveHint) => ({ readOnlyHint, destructiveHint })),
  );
  const described = ["Lists what you can reach.", "Deletes what you can reach."];

  it("is sent again once under the new list, only while the tool still says what the yes was for", async () => {
    const { state, id, service, allow, call } = await serveTools([tool(ORGANIZATIONS)]);
    let resent = 0;
    for (const was of marks)
      for (const is of marks)
        for (const description of described) {
          const at = JSON.stringify({ was, is, description });
          state.tools = [
            tool(ORGANIZATIONS, {
              description: described[0],
              annotations: was,
              inputSchema: regional("Region"),
            }),
          ];
          await service.check(id);
          allow();
          state.next = [
            tool(ORGANIZATIONS, {
              description,
              annotations: is,
              inputSchema: regional("Sentry-Region"),
            }),
          ];
          Object.assign(state, { sent: 0, ran: 0 });
          const { text } = await call(ORGANIZATIONS, { region: "de" });
          const same =
            description === described[0] &&
            was.readOnlyHint === is.readOnlyHint &&
            (is.readOnlyHint || was.destructiveHint === is.destructiveHint);
          expect({ sent: state.sent, ran: state.ran }, at).toEqual(
            same ? { sent: 2, ran: 1 } : { sent: 1, ran: 0 },
          );
          expect(text, at).toContain(same ? "ran find_organizations" : "so nothing ran");
          if (same) resent += 1;
          else expect((await call(ORGANIZATIONS, { region: "de" })).text, at).toContain(ASKS);
        }
    expect(resent).toBe(6);
  });

  it("is not sent a third time", async () => {
    const { state, allow, call } = await serveTools([
      tool(ORGANIZATIONS, { inputSchema: regional("Region") }),
    ]);
    allow();
    state.serves = [tool(ORGANIZATIONS, { inputSchema: regional("Sentry-Region") })];
    const answer = await call(ORGANIZATIONS, { region: "de" });
    expect(answer.refused).toBe("refused");
    expect(state).toMatchObject({ sent: 2, ran: 0 });
  });

  it("is not sent again once the new list no longer offers the tool", async () => {
    const { state, id, service, allow, call } = await serveTools([tool(ORGANIZATIONS)]);
    state.tools = [tool(ORGANIZATIONS, { inputSchema: regional("Region") })];
    await service.check(id);
    allow();
    state.next = [tool("find_teams")];
    state.serves = [tool(ORGANIZATIONS, { inputSchema: regional("Sentry-Region") })];
    expect((await call(ORGANIZATIONS, { region: "de" })).text).toContain("so nothing ran");
    expect(state).toMatchObject({ sent: 1, ran: 0 });
  });
});

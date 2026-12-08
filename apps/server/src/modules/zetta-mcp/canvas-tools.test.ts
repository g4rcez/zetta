import { describe, expect, test } from "bun:test";
import { createZettaMcpServer, type ZettaMcpServices } from "./server";

const CANVAS_TOOLS = [
  "list_canvases",
  "read_canvas",
  "add_canvas_note",
  "add_canvas_reference",
  "connect_canvas_nodes",
];
const base = {
  chat: {},
  mcp: {},
  connections: {},
  features: {},
  memory: {},
  tasks: {},
  outputStyles: {},
  org: {},
  lessons: {},
  limits: {},
  mailboxes: {},
  mail: {},
  audit: async () => {},
};
const actor = { userId: "u", isAdmin: false } as never;
const toolsOf = (services: object) =>
  Object.keys(
    (
      createZettaMcpServer(services as ZettaMcpServices, actor) as unknown as {
        _registeredTools: object;
      }
    )._registeredTools,
  );

describe("the canvas tools of the MCP server", () => {
  test("a client is offered the five tools when the server has canvases", () => {
    const names = toolsOf({ ...base, canvas: { list: () => {}, snapshot: () => {}, agent: {} } });
    for (const tool of CANVAS_TOOLS) expect(names).toContain(tool);
  });

  test("without canvas services none of them is offered, and nothing else changes", () => {
    const without = toolsOf(base);
    const withCanvas = toolsOf({
      ...base,
      canvas: { list: () => {}, snapshot: () => {}, agent: {} },
    });
    for (const tool of CANVAS_TOOLS) expect(without).not.toContain(tool);
    expect(withCanvas.filter((n) => !CANVAS_TOOLS.includes(n))).toEqual(without);
  });
});

// `zetta:canvas`: a bot looks at the user's canvases and adds to the ones they may edit. It acts for the person it is working for, with the
// same role and limits as that person on the board (modules/canvas), so a bot never reaches a board its person cannot.
import type { ActiveActor } from "../identity/access";
import type { CanvasAgent } from "../canvas/agent";
import { CanvasError, type Canvases } from "../canvas/service";
import type { ToolCall } from "./tools";

export type CanvasToolbox = Pick<Canvases, "list" | "snapshot"> & { agent: CanvasAgent };
type CanvasArgs = Extract<ToolCall, { kind: "canvas" }>["args"];

/** What the bot reads back: short, with ids it can use in its next call. A note's text is cut so a board cannot fill the prompt. */
const clip = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text);

export async function runCanvasTool(
  box: CanvasToolbox,
  actor: ActiveActor,
  args: CanvasArgs,
): Promise<{ note: string; result: string }> {
  try {
    switch (args.action) {
      case "list": {
        const page = await box.list(actor, { scope: "all", limit: 50 });
        const lines = page.items.map((c) => `${c.id} · ${c.title}`);
        return {
          note: `🎨 ${lines.length} canvas${lines.length === 1 ? "" : "es"}`,
          result: lines.join("\n") || "no canvases",
        };
      }
      case "read": {
        const board = await box.snapshot(actor, args.id);
        const nodes = board.nodes.map((n) =>
          [
            n.id,
            n.kind,
            n.refId ?? "",
            n.kind === "note" && typeof n.data.text === "string" ? clip(n.data.text) : "",
            typeof n.data.title === "string" ? n.data.title : "",
          ]
            .filter(Boolean)
            .join(" · "),
        );
        const wires = board.edges.map((e) => `${e.source} -> ${e.target} (${e.kind})`);
        return {
          note: `🎨 ${board.canvas.title}: ${nodes.length} nodes`,
          result: `${board.canvas.title} (your role: ${board.role})\nnodes:\n${nodes.join("\n")}\nwires:\n${wires.join("\n")}`,
        };
      }
      case "note": {
        const node = await box.agent.addNote(actor, args.canvasId, args.text);
        return { note: "🎨 Note added to the canvas", result: `added note ${node.id}` };
      }
      case "add": {
        const node = await box.agent.addReference(actor, args.canvasId, {
          kind: args.kind,
          refId: args.refId,
          ...(args.title ? { title: args.title } : {}),
        });
        return {
          note: `🎨 ${args.kind} added to the canvas`,
          result: `added ${args.kind} ${node.id}`,
        };
      }
      case "connect": {
        const wire = await box.agent.connect(actor, args.canvasId, args.from, args.to);
        return { note: "🎨 Wire drawn on the canvas", result: `wire ${wire.id} (${wire.kind})` };
      }
    }
  } catch (e) {
    if (e instanceof CanvasError)
      return { note: `⚠️ Canvas: ${e.message}`, result: `canvas failed: ${e.message}` };
    throw e;
  }
}

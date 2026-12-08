import {
  CANVAS_NODE_KINDS,
  wireKind,
  type CanvasClientMessage,
  type CanvasNodeKind,
  type CanvasNodeRow,
} from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { createHistory } from "./canvas-history";
import { applyChange, EMPTY_BOARD, localChange, type BoardState } from "./canvas-state";

// Rule: for any board and any run of the person's own actions, undoing them one by one walks the board back through every earlier state,
// and redoing them walks it forward again. `rev` is left out: the server owns it, the screen only guesses it.

const NODE_IDS = ["n1", "n2", "n3", "n4", "n5", "n6"];
const EDGE_IDS = ["e1", "e2", "e3", "e4"];
const FRAME: CanvasNodeKind = "frame";

const run = (state: BoardState, msg: CanvasClientMessage): BoardState => {
  const change = localChange(state, msg);
  return change ? applyChange(state, change) : state;
};

const view = (s: BoardState) => ({
  nodes: Object.values(s.nodes)
    .map(({ rev: _rev, ...n }) => n)
    .sort((a, b) => a.id.localeCompare(b.id)),
  edges: Object.values(s.edges).sort((a, b) => a.id.localeCompare(b.id)),
});

type Intent = {
  op: "put-new" | "put-over" | "move" | "remove" | "edge-put" | "edge-remove";
  a: number;
  b: number;
  kind: CanvasNodeKind;
  x: number;
  y: number;
  z: number;
  text: string;
  twice: boolean;
};
const intent: fc.Arbitrary<Intent> = fc.record({
  op: fc.constantFrom("put-new", "put-over", "move", "remove", "edge-put", "edge-remove"),
  a: fc.nat(50),
  b: fc.nat(50),
  kind: fc.constantFrom(...CANVAS_NODE_KINDS),
  x: fc.integer({ min: -500, max: 500 }),
  y: fc.integer({ min: -500, max: 500 }),
  z: fc.integer({ min: 0, max: 5 }),
  text: fc.string({ maxLength: 5 }),
  twice: fc.boolean(),
});

const pick = <T>(list: readonly T[], n: number): T | undefined =>
  list.length ? list[n % list.length] : undefined;

/** The message a person could send on this board for this intent, or `null` when the board allows none (a wire needs two nodes, and so on). */
function resolve(s: BoardState, i: Intent): CanvasClientMessage | null {
  const nodes = Object.values(s.nodes);
  const frames = nodes.filter((n) => n.kind === FRAME);
  const body = (n: Pick<CanvasNodeRow, "id" | "kind">, parentId: string | null) => ({
    id: n.id,
    kind: n.kind,
    refId: null,
    x: i.x,
    y: i.y,
    w: 10 + (i.z % 3),
    h: 10,
    z: i.z,
    // Only what sits on a board can be dropped into a frame, and a frame does not sit in a frame.
    parentId: n.kind === FRAME ? null : parentId,
    data: { text: i.text },
  });
  switch (i.op) {
    case "put-new": {
      const id = NODE_IDS.find((x) => !s.nodes[x]);
      if (!id) return null;
      const parent = i.twice ? (pick(frames, i.a)?.id ?? null) : null;
      return { type: "node.put", node: body({ id, kind: i.kind }, parent) };
    }
    case "put-over": {
      const n = pick(nodes, i.a);
      if (!n) return null;
      const parent = i.twice ? (pick(frames, i.b)?.id ?? null) : null;
      return { type: "node.put", node: body(n, parent) };
    }
    case "move": {
      const first = pick(nodes, i.a);
      if (!first) return null;
      const second = i.twice ? pick(nodes, i.b) : undefined;
      const moves = [{ id: first.id, x: i.x, y: i.y }];
      if (second && second.id !== first.id) moves.push({ id: second.id, x: i.y, y: i.x });
      return { type: "node.move", moves, final: true };
    }
    case "remove": {
      const first = pick(nodes, i.a);
      if (!first) return null;
      const second = i.twice ? pick(nodes, i.b) : undefined;
      const ids = second && second.id !== first.id ? [first.id, second.id] : [first.id];
      return { type: "node.remove", ids };
    }
    case "edge-put": {
      const from = pick(nodes, i.a);
      const to = pick(nodes, i.b);
      if (!from || !to || from.id === to.id) return null;
      const id = pick(EDGE_IDS, i.x + i.y + 2000)!;
      const kind = wireKind(from.kind, to.kind) ?? "link";
      return {
        type: "edge.put",
        edge: { id, source: from.id, sourceHandle: null, target: to.id, targetHandle: null, kind },
      };
    }
    case "edge-remove": {
      const edges = Object.values(s.edges);
      const first = pick(edges, i.a);
      if (!first) return null;
      const second = i.twice ? pick(edges, i.b) : undefined;
      const ids = second && second.id !== first.id ? [first.id, second.id] : [first.id];
      return { type: "edge.remove", ids };
    }
  }
}

/** A board built by the setup intents, which are not part of the history. */
const build = (setup: readonly Intent[]): BoardState =>
  setup.reduce((s, i) => {
    const msg = resolve(s, i);
    return msg ? run(s, msg) : s;
  }, EMPTY_BOARD);

const scenario = fc.record({
  setup: fc.array(intent, { maxLength: 10 }),
  actions: fc.array(intent, { minLength: 1, maxLength: 5 }),
});

describe("undo and redo, for any run of actions", () => {
  test("undoing every action returns each earlier board, redoing returns each later one", () => {
    fc.assert(
      fc.property(scenario, ({ setup, actions }) => {
        const history = createHistory();
        const boards: BoardState[] = [build(setup)];
        for (const i of actions) {
          const before = boards.at(-1)!;
          const msg = resolve(before, i);
          if (!msg) continue;
          history.record(before, [msg]);
          boards.push(run(before, msg));
        }
        // Back, one action at a time.
        let now = boards.at(-1)!;
        for (let k = boards.length - 2; k >= 0; k--) {
          if (!history.canUndo()) throw new Error("an action was recorded but cannot be undone");
          for (const m of history.undo(now)) now = run(now, m);
          expect(view(now)).toEqual(view(boards[k]!));
        }
        // And forward again.
        for (let k = 1; k < boards.length; k++) {
          if (!history.canRedo()) throw new Error("an undone action cannot be redone");
          for (const m of history.redo(now)) now = run(now, m);
          expect(view(now)).toEqual(view(boards[k]!));
        }
      }),
      { numRuns: 5000, seed: 20261208 },
    );
  });
});

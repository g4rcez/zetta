import { CANVAS_LIMITS } from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import { MAX_FRAME_BYTES, parseClientMessage } from "./protocol";

const id = "01a253d8-b134-7271-8631-c73bf2189683";
const node = { id, kind: "note", refId: null, x: 1, y: 2, w: 100, h: 50, z: 0, parentId: null };

describe("what a client may send over a board's socket", () => {
  test("a well-formed message, as text or as an object, is understood", () => {
    expect(parseClientMessage(JSON.stringify({ type: "cursor", x: 1, y: 2 }))).toEqual({
      type: "cursor",
      x: 1,
      y: 2,
    });
    expect(parseClientMessage({ type: "node.put", node })).toMatchObject({ type: "node.put" });
    expect(
      parseClientMessage({ type: "node.move", moves: [{ id, x: 1, y: 2 }], final: false }),
    ).toMatchObject({ final: false });
    expect(parseClientMessage({ type: "editing", nodeId: null })).toEqual({
      type: "editing",
      nodeId: null,
    });
  });

  test("anything else is not: not JSON, an unknown type, extra fields, a node kind the board does not have", () => {
    expect(parseClientMessage("not json")).toBeUndefined();
    expect(parseClientMessage(JSON.stringify({ type: "drop table" }))).toBeUndefined();
    expect(parseClientMessage({ type: "cursor", x: 1, y: 2, admin: true })).toBeUndefined();
    expect(
      parseClientMessage({ type: "node.put", node: { ...node, kind: "script" } }),
    ).toBeUndefined();
    expect(parseClientMessage({ type: "node.put", node: { ...node, id: "1" } })).toBeUndefined();
    expect(parseClientMessage(null)).toBeUndefined();
    expect(parseClientMessage(42)).toBeUndefined();
  });

  test("a position outside the board, or not a number, is refused rather than clamped", () => {
    expect(
      parseClientMessage({ type: "cursor", x: CANVAS_LIMITS.coordinate + 1, y: 0 }),
    ).toBeUndefined();
    expect(parseClientMessage({ type: "cursor", x: Number.NaN, y: 0 })).toBeUndefined();
    expect(parseClientMessage({ type: "cursor", x: "1", y: 0 })).toBeUndefined();
    expect(parseClientMessage({ type: "node.put", node: { ...node, w: 0 } })).toBeUndefined();
  });

  test("a frame bigger than a sketch can be is refused before it is parsed, and an empty list of ids is refused", () => {
    expect(parseClientMessage("x".repeat(MAX_FRAME_BYTES + 1))).toBeUndefined();
    expect(parseClientMessage({ type: "node.remove", ids: [] })).toBeUndefined();
    expect(parseClientMessage({ type: "node.move", moves: [], final: true })).toBeUndefined();
  });
});

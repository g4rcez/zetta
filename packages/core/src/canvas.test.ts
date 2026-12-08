import { describe, expect, test } from "bun:test";
import {
  canEdit,
  canManage,
  canView,
  clampCoordinate,
  clampSize,
  CANVAS_LIMITS,
  isRefKind,
  presenceColor,
  spotAfter,
  spotBeside,
  resolveCanvasRole,
  wireKind,
  type CanvasNodeKind,
  CANVAS_NODE_KINDS,
} from "./canvas";

const role = (over: Partial<Parameters<typeof resolveCanvasRole>[0]> = {}) =>
  resolveCanvasRole({
    isOwner: false,
    isAdmin: false,
    visibility: "private",
    teamRole: "view",
    shareRole: null,
    ...over,
  });

describe("the role a person has on a canvas", () => {
  test("the owner always manages; a private canvas is closed to everyone else, administrators included", () => {
    expect(role({ isOwner: true })).toBe("owner");
    expect(role({ isAdmin: true })).toBe("none");
    expect(role({ shareRole: "edit" })).toBe("none");
  });

  test("an administrator manages a canvas that is not private", () => {
    expect(role({ isAdmin: true, visibility: "people" })).toBe("owner");
    expect(role({ isAdmin: true, visibility: "team" })).toBe("owner");
  });

  test("people takes the person's own row, and nothing without one; team takes the team role", () => {
    expect(role({ visibility: "people", shareRole: "edit" })).toBe("edit");
    expect(role({ visibility: "people", shareRole: "view" })).toBe("view");
    expect(role({ visibility: "people" })).toBe("none");
    expect(role({ visibility: "team", teamRole: "edit" })).toBe("edit");
    expect(role({ visibility: "team" })).toBe("view");
  });

  test("what each role may do", () => {
    expect([canView("none"), canView("view"), canView("edit"), canView("owner")]).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect([canEdit("none"), canEdit("view"), canEdit("edit"), canEdit("owner")]).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect([canManage("view"), canManage("edit"), canManage("owner")]).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe("what a wire means", () => {
  test("a picture, sketch, note, memory item or artifact wired into a chat is a reference", () => {
    for (const kind of ["image", "sketch", "note", "memory", "artifact"] as const)
      expect(wireKind(kind, "chat")).toBe("reference");
  });

  test("a note wired into a workflow is its run input, and nothing else is", () => {
    expect(wireKind("note", "workflow")).toBe("reference");
    expect(wireKind("image", "workflow")).toBe("link");
    expect(wireKind("workflow", "chat")).toBe("link");
  });

  test("any other wire is a plain line, and nothing is wired to or from a frame", () => {
    expect(wireKind("chat", "image")).toBe("link");
    expect(wireKind("bot", "chat")).toBe("link");
    expect(wireKind("image", "note")).toBe("link");
    expect(wireKind("frame", "chat")).toBeNull();
    expect(wireKind("note", "frame")).toBeNull();
  });

  test("every kind is either something that points elsewhere or holds its own content", () => {
    const pointing = CANVAS_NODE_KINDS.filter(isRefKind);
    expect(pointing).toEqual([
      "chat",
      "bot",
      "room",
      "memory",
      "artifact",
      "plugin",
      "workflow",
      "routine",
    ] as CanvasNodeKind[]);
  });
});

describe("keeping a board inside its limits", () => {
  test("a position outside the board, or not a number, is brought back", () => {
    expect(clampCoordinate(5)).toBe(5);
    expect(clampCoordinate(1e12)).toBe(CANVAS_LIMITS.coordinate);
    expect(clampCoordinate(-1e12)).toBe(-CANVAS_LIMITS.coordinate);
    expect(clampCoordinate(Number.NaN)).toBe(0);
    expect(clampSize(null)).toBeNull();
    expect(clampSize(0)).toBe(1);
    expect(clampSize(1e9)).toBe(CANVAS_LIMITS.sizeMax);
  });

  test("a person's colour is the same for everyone, every time", () => {
    expect(presenceColor("user-a")).toBe(presenceColor("user-a"));
    expect(presenceColor("user-a")).not.toBe(presenceColor("user-b"));
    expect(presenceColor("user-a")).toMatch(/^hsl\(\d+ 70% 45%\)$/);
  });
});

describe("where a program puts a node", () => {
  const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

  test("an empty board starts at the origin; otherwise to the right of everything, at the height of its top", () => {
    expect(spotAfter([], "note")).toEqual({ x: 0, y: 0 });
    expect(spotAfter([box(0, 50, 100, 100), box(300, -20, 200, 50)], "note")).toEqual({
      x: 548,
      y: -20,
    });
  });

  test("a result of a chat goes beside it, and the next one below the first", () => {
    const chat = box(0, 0, 400, 540);
    const first = spotBeside(chat, [], "artifact");
    expect(first).toEqual({ x: 448, y: 0 });
    const second = spotBeside(chat, [{ ...first, w: 280, h: 150 }], "artifact");
    expect(second).toEqual({ x: 448, y: 198 });
    // What sits somewhere else on the board does not push it.
    expect(spotBeside(chat, [box(-900, 900, 280, 150)], "artifact")).toEqual(first);
  });
});

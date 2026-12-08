import type { CanvasNodeRow } from "@zetta/core/canvas";
import { createContext, useContext } from "react";

import type { CanvasAsset } from "./canvas-api";
import type { BoardState } from "./canvas-state";

/** What a node of the board may do to the board. The board provides it; a node never talks to the socket itself. */
export type CanvasCommands = {
  canvasId: string;
  /** Whether the person may change the board: a viewer sees the nodes and cannot edit or move them. */
  editable: boolean;
  /** The person looking, as the socket knows them. */
  viewerId: string;
  /** Replaces what a node keeps in `data` (a note's text, a title). */
  setData(id: string, data: Record<string, unknown>): void;
  /** The new rectangle of a node a person resized. */
  resize(id: string, rect: { x: number; y: number; w: number; h: number }): void;
  remove(ids: string[]): void;
  /** Adds a node and, with `from`, a wire from that node to it. */
  add(row: CanvasNodeRow, from?: string): void;
  /** Says whether the person is typing in a node, so the others see "Ana is typing". */
  editing(nodeId: string | null): void;
  uploadImage(file: Blob, name: string): Promise<CanvasAsset>;
  /** Opens a new chat with the bot of a bot node, next to it and wired to it. */
  startChat(botNodeId: string): Promise<void>;
};

export const CanvasCommandsContext = createContext<CanvasCommands | null>(null);
export function useCanvasCommands(): CanvasCommands {
  const value = useContext(CanvasCommandsContext);
  if (!value) throw new Error("A canvas node was drawn outside a canvas.");
  return value;
}

/** The rows of the board, for the nodes that read others (a chat lists what is wired into it). */
export const BoardContext = createContext<BoardState | null>(null);
export function useBoard(): BoardState {
  const value = useContext(BoardContext);
  if (!value) throw new Error("A canvas node was drawn outside a canvas.");
  return value;
}

/** Who is typing in a node, by its id: their name and the colour of their cursor. */
export type Typing = { name: string; color: string };
export const TypingContext = createContext<Readonly<Record<string, Typing>>>({});
export const useTypingIn = (nodeId: string): Typing | undefined =>
  useContext(TypingContext)[nodeId];

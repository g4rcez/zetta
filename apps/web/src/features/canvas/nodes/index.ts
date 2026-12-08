import type { NodeTypes } from "@xyflow/react";

import { ArtifactNode } from "./artifact-node";
import { BotNode } from "./bot-node";
import { ChatNode } from "./chat-node";
import { FrameNode } from "./frame-node";
import { ImageNode } from "./image-node";
import { MemoryNode } from "./memory-node";
import { NoteNode } from "./note-node";
import { PluginNode } from "./plugin-node";
import { RoomNode } from "./room-node";
import { RoutineNode } from "./routine-node";
import { WorkflowNode } from "./workflow-node";
import { SketchNode } from "./sketch-node";

/** One component per kind of node; a kind the board knows by name only (room, plugin, workflow: later phases) falls back to a plain card. */
export const nodeTypes = {
  artifact: ArtifactNode,
  bot: BotNode,
  chat: ChatNode,
  frame: FrameNode,
  image: ImageNode,
  memory: MemoryNode,
  note: NoteNode,
  plugin: PluginNode,
  room: RoomNode,
  workflow: WorkflowNode,
  routine: RoutineNode,
  sketch: SketchNode,
} satisfies NodeTypes;

import { NodeResizer, type NodeProps } from "@xyflow/react";
import { NotePencilIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@/i18n";
import { MentionField } from "../../chat/mention";
import type { BoardNode } from "../canvas-graph";
import { useCanvasCommands } from "../canvas-context";
import { NodeShell, NodeTitle } from "./node-shell";

/** How long the person stops typing before the text is saved. */
const SAVE_AFTER_MS = 450;

/** A piece of text on the board. Wired into a chat, it goes with the next message as a file the bot reads. */
export function NoteNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const row = data.row;
  const saved = typeof row.data.text === "string" ? row.data.text : "";
  const [draft, setDraft] = useState(saved);
  const [focused, setFocused] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** What was typed and not saved yet: the timer has not fired and the field has not lost focus. */
  const pending = useRef<string | undefined>(undefined);
  const latest = useRef({ row, commands });
  latest.current = { row, commands };
  // What somebody else wrote shows while this person is not typing; their own draft shows while they are.
  const shown = focused ? draft : saved;
  const save = (text: string) => {
    const { row: current, commands: c } = latest.current;
    if (text !== current.data.text) c.setData(id, { ...current.data, text });
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      // A node can unmount (scrolled out of view, board closed) inside the save window: do not drop what was typed.
      if (pending.current !== undefined) save(pending.current);
    },
    // `save` only reads refs and the node id, so the first one is good for the whole life of the node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={160}
        minHeight={90}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<NotePencilIcon size={14} />}>{t("node.note")}</NodeTitle>
        <div
          className="nodrag nowheel nopan min-h-0 flex-1 overflow-auto p-1.5"
          onFocusCapture={() => {
            setDraft(saved);
            setFocused(true);
            commands.editing(id);
          }}
          onBlurCapture={() => {
            setFocused(false);
            clearTimeout(timer.current);
            pending.current = undefined;
            save(draft);
            commands.editing(null);
          }}
        >
          <MentionField
            value={shown}
            disabled={!commands.editable}
            placeholder={t("node.notePlaceholder")}
            aria-label={t("node.noteLabel")}
            rows={3}
            onChange={(text) => {
              setDraft(text);
              clearTimeout(timer.current);
              pending.current = text;
              timer.current = setTimeout(() => {
                pending.current = undefined;
                save(text);
              }, SAVE_AFTER_MS);
            }}
          />
        </div>
      </NodeShell>
    </>
  );
}

// The onboarding conversation, drawn by the chat's own message list: the same rows, scroller, day marks and question cards as a
// chat with a bot. This file only turns the scripted lines into rows and writes the guide's lines one at a time.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { AvatarValue } from "@/components/bot-avatar";
import { useTranslation } from "@/i18n";

import type { Bot } from "../chat/chat-client";
import type { Row } from "../chat/chat-rows";
import { MessageList, type RowActions } from "../chat/message-list";
import { SetupActionsContext, type SetupActions } from "../chat/setup-actions";
import type { ChatLine } from "./chat-flow";

const noop = () => {};
const ACTIONS: RowActions = { onReact: noop, onReply: noop, onSaveToMemory: noop };
export const GUIDE = { id: "onboarding-guide", name: "Zetta", avatar: null } as unknown as Bot;

/**
 * How long the guide "types" a new line, in ms. Nothing for a person who asked for less motion, or where that cannot be known: the line
 * is there at once.
 */
export function typingPause(): number {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return 0;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 550;
}

type ThreadProps = {
  lines: readonly ChatLine[];
  /** The bot being set up, as it asks its own questions during the personality step. */
  chief: { name: string; avatar: AvatarValue | null };
  /** The person's name, once known. */
  person: string;
  /** Told when the guide starts and stops writing a line, so the text box waits for the question. */
  onTyping: (typing: "on" | "off") => void;
  /** What a question card does with its answer: it is said as a message of the person. */
  say: (text: string) => void;
  /** Changes each time the person sends something: the list then returns to the newest message. */
  sent: number;
  /** The card for the newest question, when it has one. It is the last thing in the list. */
  children: ReactNode;
};

export function OnboardingThread({
  lines,
  chief,
  person,
  onTyping,
  say,
  sent,
  children,
}: ThreadProps) {
  const { t } = useTranslation(["onboarding"]);
  // When each line first showed: the lines are built from the state, which holds no times.
  const times = useRef(new Map<string, string>());
  const bots = useMemo(
    () => [
      GUIDE,
      {
        id: "new-bot",
        name: chief.name.trim() || "Zetta",
        avatar: chief.avatar,
      } as unknown as Bot,
    ],
    [chief.name, chief.avatar],
  );

  // The guide writes its lines one at a time. What was already said when the page opened (up to the person's last answer) is history
  // and is there at once; the lines after it are written, each after a short pause.
  const pause = useRef(typingPause()).current;
  const said = useRef<Set<string> | null>(null);
  if (!said.current) {
    const answered = lines.findLastIndex((line) => line.speaker === "person");
    said.current = new Set(lines.slice(0, answered + 1).map((line) => line.id));
  }
  const [, redraw] = useState(0);
  const shown: ChatLine[] = [];
  let writing: string | undefined;
  for (const line of lines) {
    if (pause > 0 && line.speaker === "guide" && !said.current.has(line.id)) {
      writing = line.id;
      shown.push({ ...line, content: "", streaming: "on" });
      break;
    }
    said.current.add(line.id);
    shown.push(line);
  }
  useEffect(() => {
    if (!writing) return;
    const id = writing;
    const timer = setTimeout(() => {
      said.current?.add(id);
      redraw((n) => n + 1);
    }, pause);
    return () => clearTimeout(timer);
  }, [writing, pause]);
  const typing = writing ? "on" : "off";
  useEffect(() => onTyping(typing), [typing, onTyping]);

  const rows = shown.map((line, i): Row => {
    const at = times.current.get(line.id) ?? new Date().toISOString();
    times.current.set(line.id, at);
    return {
      id: line.id,
      seq: i,
      role: line.speaker === "person" ? "user" : "assistant",
      content: line.content,
      status: "complete",
      botId: line.speaker === "person" ? null : line.speaker === "chief" ? "new-bot" : GUIDE.id,
      createdAt: at,
      ...(line.streaming ? { streaming: true } : {}),
      // Named, so the row says "Writing" with its dots and runs no timer: the pause is short.
      ...(line.id === writing ? { activity: t("thread.writing") } : {}),
    } as Row;
  });
  const authorOf = useMemo(() => {
    const me = { name: person.trim() || t("thread.you") };
    const authors = new Map(bots.map((bot) => [bot.id, { name: bot.name, bot }]));
    return (row: Row) => (row.role === "user" ? me : (authors.get(row.botId ?? "") ?? me));
  }, [bots, person, t]);
  const actions = useMemo<SetupActions>(() => ({ say }), [say]);

  return (
    <SetupActionsContext.Provider value={actions}>
      <MessageList
        rows={rows}
        bots={bots}
        authorOf={authorOf}
        fallbackBotId={GUIDE.id}
        threads={false}
        readOnly
        busy={typing === "on"}
        label={t("thread.label")}
        actions={ACTIONS}
        followToken={sent}
        footer={
          // Under the question it answers, once the guide has finished writing it.
          typing === "off" ? (
            <div className="chat-gutter-body mt-2 space-y-3 empty:hidden">{children}</div>
          ) : null
        }
      />
    </SetupActionsContext.Provider>
  );
}

import { ActionHint } from "@/components/action-hint";
import {
  BellIcon,
  CalendarDotsIcon,
  HashIcon,
  KanbanIcon,
  RobotIcon,
  UsersThreeIcon,
  XIcon,
  type Icon,
} from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { uuidv7 } from "@zetta/core/uuid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "@/lib/notify";

import { Logo } from "@/components/logo";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { useAttentionSummary, useRunningDiscussions } from "../attention/summary";
import { addChat } from "../chat/chat-cache";
import { chatClient, errorMessage } from "../chat/chat-client";
import { runChatCommand } from "../chat/commands";
import { Composer, type Outgoing } from "../chat/composer";
import { useSidebarData } from "../chat/sidebar-data";
import { useBots, useChief } from "../chat/use-bots";
import { useDraft } from "../chat/use-draft";
import { relativeTime } from "../shared/relative-time";
import { tasksQueries } from "../tasks/tasks-api";
import { greeting } from "./greeting";

const EXAMPLES_KEY = "zetta:home-examples";
const EXAMPLES: { id: "bot" | "routine" | "team"; icon: Icon }[] = [
  { id: "bot", icon: RobotIcon },
  { id: "routine", icon: CalendarDotsIcon },
  { id: "team", icon: UsersThreeIcon },
];

const examplesHidden = () => {
  try {
    return localStorage.getItem(EXAMPLES_KEY) === "hidden";
  } catch {
    return false;
  }
};

export function DashboardPage() {
  const { t } = useTranslation(["dashboard", "common"]);
  const navigate = useNavigate();
  const { data: session } = authClient.useSession();
  // The first page of the list is enough here: pinned and favorite chats first, then the latest.
  const { chats } = useSidebarData();
  const qc = useQueryClient();
  const attention = useAttentionSummary();
  const running = useRunningDiscussions();
  const { chief } = useChief();
  // The first page of bots and the chief, for the names in the box; `@` asks the server.
  const { bots } = useBots([chief?.id]);
  const draft = useDraft(chief ? `home:${chief.id}` : undefined);
  const [sending, setSending] = useState(false);
  const [showExamples, setShowExamples] = useState(() => !examplesHidden());
  // A failed read leaves the stat out; the page still works.
  const openTasks = useQuery(tasksQueries.summary()).data?.open;
  const composer = useRef<HTMLDivElement>(null);
  const now = Date.now();
  const firstName = session?.user.name?.split(" ")[0];

  async function submit({ text, attachmentIds, fileRefs, memoryIds, command }: Outgoing) {
    if (!chief) return false;
    setSending(true);
    try {
      // Each message from here opens a new chat. The queue saves it and answers at once; the chat page follows the answer live.
      const chat = await chatClient.startConversation(chief.id);
      // A `/command` runs on the server with no model.
      if (command) await runChatCommand(chat.id, text);
      else
        await chatClient.enqueue(chat.id, {
          clientRequestId: uuidv7(),
          content: text,
          attachmentIds,
          fileRefs,
          ...(memoryIds ? { memoryIds } : {}),
        });
      addChat(qc, chat);
      draft.clear();
      void navigate({ to: "/chat/{-$chatId}", params: { chatId: chat.id }, search: {} });
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setSending(false);
    }
  }

  const fill = (prompt: string) => {
    draft.set(prompt);
    composer.current?.querySelector("textarea")?.focus();
  };
  const hideExamples = () => {
    setShowExamples(false);
    try {
      localStorage.setItem(EXAMPLES_KEY, "hidden");
    } catch {
      // storage unavailable: the cards just come back next visit
    }
  };

  const pill =
    "flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm transition-colors hover:bg-muted";
  const unread = attention?.unread ?? 0;
  const hasStats = unread > 0 || !!openTasks || running > 0;

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-6 p-4 md:p-8">
      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto">
        <div className="space-y-3 pt-4 text-center md:pt-12">
          <Logo size={56} className="mx-auto opacity-80" />
          <h1 className="text-2xl font-semibold tracking-tight">
            {greeting(new Date().getHours())}
            {firstName ? `, ${firstName}` : ""}
          </h1>
        </div>

        {hasStats && (
          <ul className="flex flex-wrap justify-center gap-2" aria-label={t("attention.label")}>
            {unread > 0 && (
              <li>
                <Link to="/catch-up" className={pill}>
                  <BellIcon aria-hidden /> {t("attention.inbox", { count: unread })}
                </Link>
              </li>
            )}
            {!!openTasks && (
              <li>
                <Link to="/tasks" className={pill}>
                  <KanbanIcon aria-hidden /> {t("attention.tasks", { count: openTasks })}
                </Link>
              </li>
            )}
            {running > 0 && (
              <li>
                <Link to="/rooms" className={pill}>
                  <HashIcon aria-hidden /> {t("attention.discussions", { count: running })}
                </Link>
              </li>
            )}
          </ul>
        )}

        {showExamples && (
          <section aria-label={t("examples.label")} className="space-y-3">
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              <h2 className="text-sm font-normal">{t("examples.title")}</h2>
              <ActionHint label={t("examples.hide")}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={hideExamples}
                  aria-label={t("examples.hide")}
                >
                  <XIcon aria-hidden />
                </Button>
              </ActionHint>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {EXAMPLES.map(({ id, icon: Glyph }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => fill(t(`examples.${id}.prompt`))}
                  className="flex flex-col gap-6 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-muted"
                >
                  <Glyph aria-hidden className="size-5 text-muted-foreground" />
                  <span className="space-y-1">
                    <span className="block font-medium">{t(`examples.${id}.title`)}</span>
                    <span className="block text-sm text-muted-foreground">
                      {t(`examples.${id}.hint`)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {chats.length > 0 && (
          <section aria-label={t("recent.title")}>
            <h2 className="mb-1 px-3 text-sm font-normal text-muted-foreground">
              {t("recent.title")}
            </h2>
            <ul>
              {chats.slice(0, 5).map((c) => (
                <li key={c.id}>
                  <Link
                    to="/chat/{-$chatId}"
                    params={{ chatId: c.id }}
                    className="flex items-center justify-between gap-4 rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <span className="truncate">{c.title || t("recent.untitled")}</span>
                    <span className="shrink-0 text-sm">{relativeTime(c.updatedAt, now)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div ref={composer} className="shrink-0">
        <Composer
          value={draft.value}
          onChange={draft.set}
          placeholder={chief ? t("ask", { name: chief.name }) : t("common:loading")}
          bots={bots}
          busy={sending}
          disabled={!chief}
          autoFocus
          memory
          commands="chat"
          onSubmit={submit}
          onError={(e) => toast.error(errorMessage(e))}
        />
      </div>
    </div>
  );
}

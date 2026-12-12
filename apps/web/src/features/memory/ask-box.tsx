import { Alert } from "@g4rcez/components/alert";
import { useQueryClient } from "@tanstack/react-query";
import { mentionsAsText } from "@zetta/core/mentions";
import { Link } from "@tanstack/react-router";
import { PaperPlaneRightIcon, SparkleIcon, StopIcon } from "@phosphor-icons/react";
import { useEffect, useState, type FormEvent } from "react";

import { Button, Checkbox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { refreshChats } from "../chat/chat-cache";
import { chatClient, errorMessage, type Bot as ChatBot } from "../chat/chat-client";
import { MentionField } from "../chat/mention";
import { Response } from "../chat/response";
import { useZettaChat } from "../chat/use-zetta-chat";
import { useChief } from "../chat/use-bots";
import { Badge } from "../shared/ui";
import { ASK_SCOPE_MAX, askPrompt, sourcesOf, type Source } from "./memory-ask";
import { useMemoryLinks } from "./use-memory-index";

type Answer = { question: string; text: string; shown: Source[]; chatId: string };

/** A chief that can answer: the fixture and decision harnesses only simulate or route, they never read the memory. */
const canAnswer = (b: ChatBot) =>
  b.kind === "chief" && b.onboarded && !["fixture", "decision"].includes(b.harness);

/**
 * "Ask your memory": the user's chief answers in place, streamed, from the memory. Every question is its own conversation, archived once the
 * answer is saved so it does not fill the chat list; "Continue in chat" opens it. `scope` limits the bot to given items.
 * The question is typed in the chat's own text box (`MentionField`), so `@` and `#` work as in the chat (CLAUDE.md "Free text").
 */
export function AskBox({
  scope,
  autoFocus,
}: {
  scope?: { ids: string[]; label: string } | undefined;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation(["memory"]);
  const qc = useQueryClient();
  const mine = useChief();
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState<string>();
  const [conversationId, setConversationId] = useState<string>();
  const [answer, setAnswer] = useState<Answer>();
  const [error, setError] = useState<string>();
  const [limit, setLimit] = useState(true);
  useEffect(() => {
    if (mine.error) setError(errorMessage(mine.error));
  }, [mine.error]);
  const chief = mine.chief && canAnswer(mine.chief) ? mine.chief : undefined;

  const chat = useZettaChat({
    conversationId,
    onSettled: async (id) => {
      try {
        // The answer was just saved: never take an older copy from the cache. It is on the newest page.
        const { items } = await chatClient.latestMessages(id);
        const last = items.filter((m) => m.role === "assistant").at(-1);
        if (!last || last.status !== "complete") {
          setError(t("ask.failed"));
          return;
        }
        const used = await chatClient.usedKnowledge(last.id);
        setAnswer({
          question: asked ?? "",
          text: last.content,
          shown: used.items.map((w) => ({ slug: w.slug, title: w.title })),
          chatId: id,
        });
        setAsked(undefined);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        // The answer is kept on this page; the conversation leaves the chat list but "Continue in chat" still opens it.
        // A failed question leaves it too: nobody wants a dead conversation in the list.
        await chatClient.updateConversation(id, { archived: true }).catch(() => {});
        void refreshChats(qc);
      }
    },
  });

  const ids = scope && limit ? scope.ids.slice(0, ASK_SCOPE_MAX) : [];
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = question.trim();
    if (!text || !chief || chat.busy) return;
    setError(undefined);
    setAnswer(undefined);
    setAsked(text);
    try {
      const c = await chatClient.startConversation(chief.id);
      setConversationId(c.id);
      await chat.send(askPrompt(text), {
        conversationId: c.id,
        ...(ids.length && { memoryIds: ids }),
      });
    } catch (err) {
      setAsked(undefined);
      setError(errorMessage(err));
    }
  };
  const live = chat.rows.filter((r) => r.role === "assistant").at(-1);
  const sources = answer ? sourcesOf(answer.text, answer.shown) : undefined;
  const memoryLinks = useMemoryLinks(chat.busy ? live?.content : answer?.text);

  const hasOutput = Boolean(error || chat.busy || answer);
  return (
    <section aria-labelledby="memory-ask" className="rounded-xl border bg-card p-3">
      <h2 id="memory-ask" className="sr-only">
        {t("ask.title")}
      </h2>
      {mine.loaded && !chief ? (
        <p className="px-1 text-sm text-muted-foreground">{t("ask.needsChief")}</p>
      ) : (
        <form
          onSubmit={(e) => void submit(e)}
          className="flex items-start gap-2 rounded-md focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-ring"
        >
          {/* The icon and the button stay level with the first line, however many lines the question grows to. */}
          <span className="flex h-9 shrink-0 items-center">
            <SparkleIcon aria-hidden="true" className="ml-1 size-4 text-muted-foreground" />
          </span>
          <MentionField
            aria-label={t("ask.title")}
            value={question}
            onChange={setQuestion}
            placeholder={t("ask.placeholder")}
            rows={1}
            maxLength={2000}
            autoFocus={autoFocus}
            disabled={!chief}
            wrapperClassName="min-w-0 flex-1"
            // Enter asks and Shift+Enter adds a line, like the chat.
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
              e.preventDefault();
              (e.target as HTMLElement).closest("form")?.requestSubmit();
            }}
            className="block min-h-9 w-full bg-transparent py-2 text-sm leading-5 [--editor-max-height:10rem]"
          />
          <span className="flex h-9 shrink-0 items-center">
            {chat.busy ? (
              <Button type="button" size="sm" variant="outline" onClick={() => void chat.stop()}>
                <StopIcon aria-hidden="true" />
                {t("ask.stop")}
              </Button>
            ) : (
              <Button type="submit" size="sm" disabled={!question.trim() || !chief}>
                <PaperPlaneRightIcon aria-hidden="true" />
                {t("ask.submit")}
              </Button>
            )}
          </span>
        </form>
      )}
      {scope && scope.ids.length > 0 && (
        <Checkbox
          container="mt-2 px-1"
          checked={limit}
          onChange={(e) => setLimit(e.target.checked)}
        >
          <span className="text-xs text-muted-foreground">
            {scope.label}
            {scope.ids.length > ASK_SCOPE_MAX ? t("ask.firstOnly", { max: ASK_SCOPE_MAX }) : ""}
          </span>
        </Checkbox>
      )}
      <div
        aria-live="polite"
        aria-busy={chat.busy}
        className={hasOutput ? "mt-3 space-y-2 border-t pt-3" : undefined}
      >
        {error && <Alert theme="danger">{error}</Alert>}
        {chat.busy && (
          <div className="rounded-lg bg-muted/50 p-3 text-sm">
            {live?.content ? (
              <Response text={live.content} streaming memoryLinks={memoryLinks} />
            ) : (
              t("ask.reading")
            )}
          </div>
        )}
        {answer && sources && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {t("ask.answerTo", { question: mentionsAsText(answer.question) })}
            </p>
            <div className="rounded-lg bg-muted/50 p-3 text-sm">
              <Response text={answer.text} memoryLinks={memoryLinks} />
            </div>
            <SourceChips label={t("ask.cited")} sources={sources.cited} tone="info" />
            <SourceChips label={t("ask.considered")} sources={sources.considered} />
            <p className="text-xs">
              <Link to="/chat/{-$chatId}" params={{ chatId: answer.chatId }} className="underline">
                {t("ask.continue")}
              </Link>
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function SourceChips({
  label,
  sources,
  tone,
}: {
  label: string;
  sources: Source[];
  tone?: "info";
}) {
  if (!sources.length) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      {label}
      {sources.map((s) => (
        <Link key={s.slug} to="/memory/$slug" params={{ slug: s.slug }} className="rounded-full">
          <Badge tone={tone ?? "neutral"}>{s.title}</Badge>
        </Link>
      ))}
    </p>
  );
}

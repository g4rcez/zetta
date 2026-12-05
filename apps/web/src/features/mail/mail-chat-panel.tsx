import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { XIcon } from "@phosphor-icons/react";

import { Skeleton } from "@g4rcez/components";
import { ActionHint } from "@/components/action-hint";
import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { cn } from "@zetta/ui/lib/utils";
import { EmbeddedChat } from "../chat/embedded-chat";
import { useBot, useChief } from "../chat/use-bots";
import { describeFailure, mailQueries, type Mailbox } from "./mail-api";

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

const WITH_CONVERSATION = [
  "mail:chat.summarise",
  "mail:chat.wants",
  "mail:chat.reply",
  "mail:chat.find",
] as const;
const WITHOUT_CONVERSATION = ["mail:chat.find", "mail:chat.waiting"] as const;

/** Says which conversation "this" means. The subject is shown as text; the bot gets the ids and reads the mail itself. */
function ContextLine({ subject }: { subject: string | undefined }) {
  const { t } = useTranslation(["mail"]);
  return (
    <p
      role="status"
      className="truncate rounded-md bg-muted px-2.5 py-1 text-xs text-muted-foreground"
    >
      <Trans
        t={t}
        i18nKey="chat.askingAbout"
        values={{ subject: subject || t("chat.thisConversation") }}
        components={{ subject: <span className="text-foreground" /> }}
      />
    </p>
  );
}

/**
 * The chat of a mailbox beside its inbox: the person talks to the bot that owns the mailbox, or to Zetta when none does. While a
 * conversation is open it is sent with every message, so "this" has a meaning; with none open nothing is sent.
 */
export function MailChatPanel({
  mailbox,
  conversationId,
  action,
}: {
  mailbox: Mailbox;
  /** The open mail conversation, if any. */
  conversationId: string | undefined;
  /** Closes the panel, or goes back to the mail, depending on the screen. */
  action: { label: string; onClick: () => void; icon: "close" | "text" };
}) {
  const { t } = useTranslation(["mail", "common"]);
  const { chief } = useChief();
  const { bot: owner } = useBot(mailbox.ownerBotId);
  const chat = useQuery(mailQueries.chat(mailbox.id, mailbox.ownerBotId));
  const open = useQuery({
    ...mailQueries.conversation(mailbox.id, conversationId ?? "", "blocked"),
    enabled: Boolean(conversationId),
  });
  const answering = mailbox.ownerBotId ? owner : chief;
  let body;
  if (chat.isError)
    body = (
      <div role="alert" className="space-y-3 p-4 text-sm">
        <p>{describeFailure(chat.error).message}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void chat.refetch()}>
          {t("common:tryAgain")}
        </Button>
      </div>
    );
  else if (!chat.data || !answering)
    body = (
      <div role="status" aria-label={t("chat.opening")} className="space-y-3 p-4">
        <Skeleton className="h-4 w-2/3 rounded" />
        <Skeleton className="h-16 w-full rounded-lg" />
      </div>
    );
  else
    body = (
      <EmbeddedChat
        key={chat.data.conversationId}
        conversationId={chat.data.conversationId}
        bot={answering}
        label={t("chat.about")}
        context={
          conversationId ? { kind: "mail", mailboxId: mailbox.id, conversationId } : undefined
        }
        contextNote={conversationId ? <ContextLine subject={open.data?.subject} /> : null}
        emptyText={conversationId ? t("chat.emptyOpen") : t("chat.emptyClosed")}
        examples={(conversationId ? WITH_CONVERSATION : WITHOUT_CONVERSATION).map((key) => t(key))}
      />
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          {answering ? (
            <BotIdentity
              bot={answering}
              size={28}
              sub={mailbox.ownerBotId ? shownBotRole(answering) : t("chat.noOwner")}
            />
          ) : (
            <p className="text-sm font-medium">{t("chat.label")}</p>
          )}
          <Link
            to="/mail/$mailboxId/settings"
            params={{ mailboxId: mailbox.id }}
            className={cn(
              "mt-0.5 inline-block rounded-sm text-xs text-primary underline",
              focusRing,
            )}
          >
            {t("chat.changeWho")}
          </Link>
        </div>
        {action.icon === "close" ? (
          <ActionHint label={action.label} side="bottom">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={action.label}
              onClick={action.onClick}
            >
              <XIcon aria-hidden="true" className="size-4" />
            </Button>
          </ActionHint>
        ) : (
          <Button type="button" size="sm" variant="ghost" onClick={action.onClick}>
            {action.label}
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}

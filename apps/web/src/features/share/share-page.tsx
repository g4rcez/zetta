import { Link } from "@tanstack/react-router";

import { BotIdentity } from "@/components/bot-identity";
import { Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import type { HeldShare } from "@/lib/shared-item";

import type { Bot } from "../chat/chat-client";
import { Empty, list, listItem } from "../shared/ui";
import type { IncomingShare } from "./use-incoming-share";

export type ShareTarget = { kind: "bot" | "room"; id: string };
type Room = { id: string; title: string };

const row = `${listItem} block w-full cursor-pointer text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none`;

function SharedPreview({ share }: { share: HeldShare }) {
  const { t } = useTranslation(["share"]);
  return (
    <section aria-label={t("shared")} className="space-y-2 rounded-lg border bg-card p-4 text-sm">
      {share.text.trim() && (
        <p className="line-clamp-4 break-words whitespace-pre-wrap">{share.text}</p>
      )}
      {share.files.length > 0 && (
        <p className="text-muted-foreground">
          {t("files", { count: share.files.length })}
          {": "}
          <span className="break-all">{share.files.map((file) => file.name).join(", ")}</span>
        </p>
      )}
    </section>
  );
}

/**
 * Where "Share to Zetta" lands (`/share`): it shows what another app shared and asks which bot or room it goes to. Picking one opens
 * that chat with the text in the message box and the files attached; nothing is sent until the person sends it. The route gives the
 * share, the lists and what a pick does, so this page reads no router and no server.
 */
export function SharePage({
  incoming,
  bots,
  rooms,
  q,
  setQ,
  onPick,
}: {
  incoming: IncomingShare;
  bots: readonly Bot[];
  rooms: readonly Room[];
  q: string;
  setQ: (q: string) => void;
  onPick: (target: ShareTarget) => void;
}) {
  const { t } = useTranslation(["share"]);
  const { share, state } = incoming;
  return (
    <section aria-label={t("title")} className="mx-auto w-full max-w-2xl space-y-4 p-4">
      <h1 className="text-xl">{t("title")}</h1>
      {!share ? (
        state === "reading" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("reading")}
          </p>
        ) : (
          <>
            <Empty>{t("nothing")}</Empty>
            <Link to="/chat/{-$chatId}" className="text-sm underline underline-offset-4">
              {t("toChat")}
            </Link>
          </>
        )
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t("intro")}</p>
          <SharedPreview share={share} />
          <Input
            type="search"
            hiddenLabel
            title={t("filter")}
            value={q}
            maxLength={100}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("filter")}
          />
          {bots.length === 0 && rooms.length === 0 && <Empty>{t("noMatch")}</Empty>}
          {bots.length > 0 && (
            <section aria-labelledby="share-bots" className="space-y-2">
              <h2 id="share-bots" className="text-sm font-medium text-muted-foreground">
                {t("bots")}
              </h2>
              <ul className={list}>
                {bots.map((bot) => (
                  <li key={bot.id}>
                    <button
                      type="button"
                      className={row}
                      onClick={() => onPick({ kind: "bot", id: bot.id })}
                    >
                      <BotIdentity bot={bot} sub={bot.role || undefined} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {rooms.length > 0 && (
            <section aria-labelledby="share-rooms" className="space-y-2">
              <h2 id="share-rooms" className="text-sm font-medium text-muted-foreground">
                {t("rooms")}
              </h2>
              <ul className={list}>
                {rooms.map((room) => (
                  <li key={room.id}>
                    <button
                      type="button"
                      className={row}
                      onClick={() => onPick({ kind: "room", id: room.id })}
                    >
                      <span className="block truncate font-medium">{room.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </section>
  );
}

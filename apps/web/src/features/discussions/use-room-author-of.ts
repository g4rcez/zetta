import { useMemo } from "react";

import { useProfile } from "@/features/preferences/profile-api";
import { useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import type { Bot } from "../chat/chat-client";
import type { Row } from "../chat/chat-rows";
import type { Author } from "../chat/message-row";

/**
 * Who wrote a row of a room: its owner, Zetta, or a bot. `ownerName` is given when the person here only reads the room. As in
 * `useAuthorOf` of a chat, the objects are cached so memoized rows see the same one on every render.
 */
export function useRoomAuthorOf(bots: Bot[], ownerName: string | undefined) {
  const { t } = useTranslation(["discussions"]);
  const { data: session } = authClient.useSession();
  const meName = session?.user.name ?? t("room.you"),
    meImage = session?.user.image,
    meAvatar = useProfile(Boolean(session)).data?.avatar;
  return useMemo(() => {
    const owner: Author =
      ownerName === undefined
        ? { name: meName, image: meImage, avatar: meAvatar }
        : { name: ownerName };
    const zetta: Author = { name: "Zetta" };
    const cache = new Map<string, Author>();
    return (row: Row): Author => {
      if (row.role === "user") return owner;
      if (row.role === "system") return zetta;
      const key = `${row.botId}:${row.botName ?? ""}`;
      let author = cache.get(key);
      if (!author) {
        const bot = bots.find((b) => b.id === row.botId);
        author = { name: bot?.name ?? row.botName ?? t("room.bot"), bot };
        cache.set(key, author);
      }
      return author;
    };
  }, [bots, ownerName, meName, meImage, meAvatar, t]);
}

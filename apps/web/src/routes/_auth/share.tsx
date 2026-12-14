import { createFileRoute } from "@tanstack/react-router";

import { chatToOpen } from "@/features/chat/bot-need";
import { useRoomList, useSidebarData } from "@/features/chat/sidebar-data";
import { useBots } from "@/features/chat/use-bots";
import { useDebounced } from "@/features/search/use-debounced";
import { SharePage, type ShareTarget } from "@/features/share/share-page";
import { useIncomingShare } from "@/features/share/use-incoming-share";
import { t } from "@/i18n";

type ShareSearch = { q?: string };

/** Where the phone app's "Share to Zetta" lands. The filter lives in the address; what was shared is held in memory. */
export const Route = createFileRoute("/_auth/share")({
  head: () => ({ meta: [{ title: `${t("shell:titles.share")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): ShareSearch =>
    typeof search.q === "string" && search.q.trim() ? { q: search.q.slice(0, 100) } : {},
  component: RouteComponent,
});

function RouteComponent() {
  const { q = "" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const incoming = useIncomingShare();
  const asked = useDebounced(q.trim(), 250) || undefined;
  const wanted = !!incoming.share;
  const { bots } = useBots(undefined, { q: asked }, { enabled: wanted });
  const { rooms } = useRoomList({ state: "active", kind: "room", q: asked }, wanted);
  const { botChats } = useSidebarData();
  const pick = (target: ShareTarget) => {
    if (target.kind === "room") return void navigate({ to: "/rooms", search: { id: target.id } });
    const chat = chatToOpen(botChats, target.id);
    void navigate({
      to: "/chat/{-$chatId}",
      params: { chatId: chat?.id ?? "new" },
      search: chat ? {} : { bot: target.id },
    });
  };
  return (
    <SharePage
      incoming={incoming}
      bots={bots}
      rooms={rooms ?? []}
      q={q}
      setQ={(next) => void navigate({ search: next ? { q: next } : {}, replace: true })}
      onPick={pick}
    />
  );
}

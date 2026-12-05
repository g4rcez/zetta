import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { RoomsPage } from "@/features/discussions/discussions-page";
import { parseRoomBrowse, type RoomBrowse } from "@/features/discussions/rooms-search";

type RoomsSearch = RoomBrowse & { id?: string; view?: "canvas"; new?: true };

export const Route = createFileRoute("/_auth/rooms")({
  validateSearch: (search: Record<string, unknown>): RoomsSearch => ({
    ...(typeof search.id === "string" && /^[0-9a-f-]{36}$/i.test(search.id)
      ? { id: search.id }
      : {}),
    ...(search.view === "canvas" ? { view: "canvas" as const } : {}),
    ...(search.new === true || search.new === "true" ? { new: true as const } : {}),
    ...parseRoomBrowse(search),
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { id, view, new: creating, tab, q } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <RoomsPage
      selectedId={id}
      view={view ?? "chat"}
      creating={Boolean(creating)}
      browse={{ tab, q }}
      onBrowse={(next, history) =>
        void navigate({ to: "/rooms", search: next, replace: history === "replace" })
      }
    />
  );
}

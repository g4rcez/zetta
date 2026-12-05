import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "@/lib/notify";

import { LoadMore } from "@/components/load-more";
import { PersonIdentity } from "@/components/person-identity";
import { PickerPages } from "@/components/picker-pages";
import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";

import { errorMessage } from "../chat/chat-client";
import { Badge, ConfirmButton, list, listItem, Loading, Panel } from "../shared/ui";
import { teamsApi, teamsQueries, type TeamPerson } from "./teams-api";

/**
 * The humans of a team. Every person reads all rooms of the team. The owner adds people from the installation's members and
 * removes them. Posting in a room stays with the owner until a later release.
 */
export function TeamPeoplePanel({ teamId, title }: { teamId: string; title?: string }) {
  const { t } = useTranslation(["teams", "common"]);
  const qc = useQueryClient();
  const peopleQuery = useInfiniteQuery(teamsQueries.people(teamId));
  const [q, setQ] = useState("");
  const candidatesQuery = useInfiniteQuery({
    ...teamsQueries.candidates(teamId, q),
    placeholderData: keepPreviousData,
  });
  const people = peopleQuery.data && flatItems(peopleQuery.data);
  const candidates = flatItems(candidatesQuery.data);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);

  const loadError = peopleQuery.error ?? candidatesQuery.error;
  useEffect(() => {
    if (loadError) toast.error(errorMessage(loadError), { id: "team-people-load" });
  }, [loadError]);

  const load = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: teamsQueries.people(teamId).queryKey }),
      // Every search of the candidates, not only the one on screen.
      qc.invalidateQueries({ queryKey: ["teams", teamId, "candidates"] }),
    ]);
    setPick("");
    setQ("");
  };

  async function change(work: () => Promise<TeamPerson[]>, done: string) {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!people) return <Loading />;
  return (
    <Panel
      title={title ?? t("people.title")}
      // A count only when it is the whole team.
      count={peopleQuery.hasNextPage ? undefined : people.length}
      description={t("people.description")}
    >
      <ul className={list}>
        {people.map((p) => (
          <li key={p.userId} className={`${listItem} flex items-center justify-between gap-3`}>
            <PersonIdentity
              card
              size={28}
              person={p}
              trailing={
                p.role === "owner" ? <Badge tone="warning">{t("people.owner")}</Badge> : undefined
              }
              className="max-w-full"
            />
            {p.role === "member" && (
              <ConfirmButton
                label={t("common:remove")}
                question={t("people.removeQuestion", { name: p.name })}
                confirmLabel={t("common:remove")}
                onConfirm={() =>
                  change(
                    () => teamsApi.removePerson(teamId, p.userId),
                    t("people.removed", { name: p.name }),
                  )
                }
              />
            )}
          </li>
        ))}
        {peopleQuery.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={peopleQuery.isFetchingNextPage}
            onMore={() => void peopleQuery.fetchNextPage()}
          />
        )}
      </ul>
      <PickerPages
        label={t("people.search")}
        q={q}
        onSearch={setQ}
        long={(candidatesQuery.data?.pages.length ?? 0) > 1 || candidatesQuery.hasNextPage}
        hasMore={candidatesQuery.hasNextPage}
        loadingMore={candidatesQuery.isFetchingNextPage}
        more={() => void candidatesQuery.fetchNextPage()}
      />
      {candidates.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <Select
              title={t("people.add")}
              required={false}
              disabled={busy}
              value={pick}
              onChange={(e) => setPick(e.target.value)}
              options={[
                { value: "", label: t("people.choose") },
                ...candidates.map((c) => ({
                  value: c.userId,
                  label: c.title ? `${c.name} · ${c.title}` : c.name,
                })),
              ]}
            />
          </div>
          <Button
            type="button"
            // A search may have taken the chosen person off the list.
            disabled={busy || !candidates.some((c) => c.userId === pick)}
            onClick={() => void change(() => teamsApi.addPerson(teamId, pick), t("people.added"))}
          >
            {t("people.addButton")}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {q ? t("people.noMatch") : t("people.everyone")}
        </p>
      )}
    </Panel>
  );
}

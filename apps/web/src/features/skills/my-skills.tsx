import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Checkbox, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { BotIdentity } from "@/components/bot-identity";
import { errorMessage } from "../chat/chat-client";
import { useBotsById, type BotFilters } from "../chat/use-bots";
import { formatSize } from "../artifacts/artifacts-api";
import { relativeTime } from "../shared/relative-time";
import { Badge, ConfirmButton, Empty, list, listItem, Panel } from "../shared/ui";
import { SearchBotPicker, SearchBotSelect } from "@/components/bot-picker-pages";
import { SkillFiles } from "./skill-files";
import { unzipSkill, zipSkill, ZipError, type ZipFile } from "./skill-zip";
import { SkillForm } from "./skill-form";
import { SkillHistory } from "./skill-history";
import {
  skillsApi,
  skillsQueries,
  type Skill,
  type SkillUpdate,
  type SkillWithText,
} from "./skills-api";
import type { SkillsSearch } from "./skills-search";

const toBase64 = (bytes: Uint8Array) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
/** Gives the browser a file to save. */
function download(name: string, bytes: Uint8Array, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** "Used 3 times in 30 days, last 2 days ago", "Last used 40 days ago", or "Never used". */
/** Only a bot of the person's own can be given a skill. */
const MINE: BotFilters = { owner: "me" };

export function usageText(s: Pick<Skill, "uses30d" | "lastUsedAt">, now = Date.now()) {
  if (!s.lastUsedAt) return t("skills:usage.never");
  const last = relativeTime(s.lastUsedAt, now);
  return s.uses30d > 0
    ? t("skills:usage.recent", { count: s.uses30d, last })
    : t("skills:usage.stale", { last });
}

/** The person's skill library: write or paste a skill, choose which bots bring it, edit, remove. An admin can also list everyone's and remove any. */
export function MySkills({
  userId,
  isAdmin,
  scope,
  onScope,
  search,
  setSearch,
  onError,
}: {
  userId: string;
  isAdmin: boolean;
  /** Whose skills are listed: it lives in the address, so a reload or a shared link shows the same list. */
  scope: "mine" | "all";
  onScope: (scope: "mine" | "all") => void;
  /** The filters of the list, as they are in the address. */
  search: SkillsSearch;
  setSearch: (
    patch: Partial<Record<keyof SkillsSearch, string | undefined>>,
    options?: { replace?: boolean },
  ) => void;
  onError: (m?: string) => void;
}) {
  const { t } = useTranslation(["skills", "common"]);
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>();
  const [editing, setEditing] = useState<SkillWithText>();
  const [attaching, setAttaching] = useState<{ id: string; botIds: string[] }>();
  const [historyOf, setHistoryOf] = useState<string>();
  // The answer of the last check against GitHub, by skill. Asking GitHub is on request, so it is not part of the address.
  const [updates, setUpdates] = useState<Map<string, SkillUpdate>>();
  const [updatesCursor, setUpdatesCursor] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const archivedView = search.view === "archived";
  const filters = {
    find: search.find,
    source: search.source,
    sort: search.sort,
    bot: search.bot,
    view: search.view,
    use: search.use,
  };
  const library = useInfiniteQuery(skillsQueries.list(scope, filters));
  const skills = library.data ? flatItems(library.data) : undefined;
  const loadError = library.error;
  // The server counts: only a page of the skills may be here.
  const counts = useQuery(skillsQueries.summary(scope, filters)).data;
  // The search box shows the address; typing replaces the history entry, so Back leaves the page instead of undoing each letter.
  const [find, setFind] = useState(search.find ?? "");
  useEffect(() => setFind(search.find ?? ""), [search.find]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulk, setBulk] = useState<{ action: "attach" | "detach"; botIds: string[] }>();
  // The bots named by the skills on screen, and by a bulk change, read by id.
  const { byId: botsById } = useBotsById([
    ...(skills?.flatMap((s) => s.botIds) ?? []),
    ...(bulk?.botIds ?? []),
  ]);
  // A selection only holds skills that are still in the list (a filter or a change may have removed some).
  const selectable = skills?.filter((s) => s.ownerUserId === userId) ?? [];
  const selected = selectedIds.filter((id) => selectable.some((s) => s.id === id));
  const filtered = Boolean(search.find || search.source || search.bot || search.use);
  useEffect(() => {
    if (loadError) onError(errorMessage(loadError));
    // `onError` is the page's setter; the message only matters when the error changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadError]);

  /** Saves a skill and its folder as a zip, to keep or to give to someone. */
  const exportSkill = async (id: string) => {
    const skill = await skillsApi.get(id);
    const files: ZipFile[] = [];
    for (const f of skill.files) {
      const file = await skillsApi.file(id, f.path);
      files.push({
        path: f.path,
        mode: f.mode,
        content:
          file.encoding === "base64"
            ? fromBase64(file.content)
            : new TextEncoder().encode(file.content),
      });
    }
    download(`${skill.name}.zip`, zipSkill(skill, files), "application/zip");
  };
  /** Creates a skill from a zip of its folder (SKILL.md and the files next to it). */
  const importZip = async (file: File) => {
    const folder = file.name.replace(/\.zip$/i, "");
    const parsed = unzipSkill(new Uint8Array(await file.arrayBuffer()), folder);
    if (!parsed.description) throw new Error(t("new.needsDescription"));
    const made = await skillsApi.create({
      name: parsed.name,
      description: parsed.description,
      body: parsed.body,
    });
    for (let i = 0; i < parsed.files.length; i += 50)
      await skillsApi.putFiles(
        made.id,
        parsed.files.slice(i, i + 50).map((f) => ({
          path: f.path,
          mode: f.mode,
          encoding: "base64" as const,
          content: toBase64(f.content),
        })),
      );
  };
  const run = async (work: () => Promise<unknown>, done: string) => {
    onError();
    setStatus(undefined);
    try {
      await work();
      setStatus(done);
    } catch (e) {
      onError(errorMessage(e));
    }
    await qc.invalidateQueries({ queryKey: ["skills", "list"] });
  };

  return (
    <div className="space-y-6">
      <Panel title={t("new.title")} description={t("new.description")}>
        <label className="inline-block cursor-pointer text-sm underline underline-offset-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
          {t("new.importZip")}
          <input
            type="file"
            accept=".zip,application/zip"
            className="sr-only"
            onChange={(e) => {
              const input = e.currentTarget;
              const picked = input.files?.[0];
              if (!picked) return;
              void run(async () => {
                try {
                  await importZip(picked);
                } catch (err) {
                  throw err instanceof ZipError ? new Error(err.message) : err;
                } finally {
                  input.value = "";
                }
              }, t("new.imported"));
            }}
          />
        </label>
        <SkillForm
          submitLabel={t("new.save")}
          onSubmit={(draft) => run(() => skillsApi.create(draft), t("new.saved"))}
        />
      </Panel>

      <Panel
        title={t(
          archivedView ? "list.removedTitle" : scope === "all" ? "list.allTitle" : "list.mineTitle",
        )}
        count={counts?.total}
        description={t("list.description")}
        action={
          isAdmin && (
            <Checkbox
              checked={scope === "all"}
              onChange={(e) => onScope(e.target.checked ? "all" : "mine")}
            >
              {t("list.showEveryone")}
            </Checkbox>
          )
        }
      >
        <p role="status" className="text-xs empty:hidden">
          {status}
        </p>
        <div role="search" aria-label={t("list.filters")} className="grid gap-2 sm:grid-cols-4">
          <Input
            title={t("list.search")}
            container="sm:col-span-2"
            value={find}
            maxLength={100}
            placeholder={t("list.searchPlaceholder")}
            onChange={(e) => {
              setFind(e.target.value);
              setSearch({ find: e.target.value.trim() || undefined }, { replace: true });
            }}
          />
          <Select
            title={t("list.whereFrom")}
            required={false}
            value={search.source ?? ""}
            onChange={(e) => setSearch({ source: e.target.value || undefined }, { replace: true })}
            options={[
              { value: "", label: t("list.anywhere") },
              { value: "manual", label: t("list.writtenHere") },
              { value: "github", label: t("list.fromGitHub") },
            ]}
          />
          <Select
            title={t("list.order")}
            required={false}
            value={search.sort ?? ""}
            onChange={(e) => setSearch({ sort: e.target.value || undefined }, { replace: true })}
            options={[
              { value: "", label: t("list.recentlyChanged") },
              { value: "name", label: t("list.name") },
              { value: "used", label: t("list.recentlyUsed") },
              { value: "size", label: t("list.largest") },
            ]}
          />
          <div className="sm:col-span-2">
            <SearchBotSelect
              label={t("list.bot")}
              placeholder={t("list.anyBot")}
              filters={MINE}
              value={search.bot ?? ""}
              onChange={(botId) => setSearch({ bot: botId || undefined }, { replace: true })}
            />
          </div>
          <div className="flex items-end gap-2 sm:col-span-2">
            <Button
              size="sm"
              type="button"
              variant={search.use === "unused" ? "default" : "outline"}
              aria-pressed={search.use === "unused"}
              onClick={() => setSearch({ use: search.use === "unused" ? undefined : "unused" })}
            >
              {t("list.unused")}
            </Button>
            <Button
              size="sm"
              type="button"
              variant={archivedView ? "default" : "outline"}
              aria-pressed={archivedView}
              onClick={() => setSearch({ view: archivedView ? undefined : "archived" })}
            >
              {t("list.removed")}
            </Button>
          </div>
        </div>
        {!archivedView && Boolean(counts?.github) && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              type="button"
              onClick={() =>
                void run(async () => {
                  const page = await skillsApi.updates();
                  setUpdates(new Map(page.items.map((u) => [u.id, u])));
                  setUpdatesCursor(page.nextCursor);
                }, t("list.checkedGitHub"))
              }
            >
              {t("list.checkUpdates")}
            </Button>
            {updates && (
              <p className="text-xs text-muted-foreground">
                {t("list.newer", {
                  count: [...updates.values()].filter((u) => u.state === "update").length,
                })}
                {[...updates.values()].some((u) => u.state === "unknown") &&
                  ` ${t("list.noAnswer")}`}
              </p>
            )}
            {updates && updatesCursor && (
              <LoadMore
                hasMore
                loading={checking}
                onMore={() => {
                  setChecking(true);
                  void run(async () => {
                    const page = await skillsApi.updates(updatesCursor);
                    setUpdates(
                      (known) =>
                        new Map([...(known ?? []), ...page.items.map((u) => [u.id, u] as const)]),
                    );
                    setUpdatesCursor(page.nextCursor);
                  }, t("list.checkedGitHub")).finally(() => setChecking(false));
                }}
              />
            )}
          </div>
        )}
        {!archivedView && selectable.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {/* Only what is on screen can be ticked: with more pages to come it says so. */}
            <Checkbox
              aria-label={t(library.hasNextPage ? "list.selectShown" : "list.selectAll")}
              checked={selected.length > 0 && selected.length === selectable.length}
              onChange={(e) => setSelectedIds(e.target.checked ? selectable.map((s) => s.id) : [])}
            >
              {selected.length
                ? t("list.selected", { count: selected.length })
                : t(library.hasNextPage ? "list.selectShown" : "list.selectAll")}
            </Checkbox>
            {selected.length > 0 && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => setBulk({ action: "attach", botIds: [] })}
                >
                  {t("list.give")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => setBulk({ action: "detach", botIds: [] })}
                >
                  {t("list.take")}
                </Button>
                <ConfirmButton
                  label={t("common:remove")}
                  question={t("list.removeQuestion", { count: selected.length })}
                  confirmLabel={t("list.confirmRemove")}
                  variant="destructive"
                  onConfirm={() =>
                    run(
                      async () => {
                        await skillsApi.bulk({ action: "archive", skillIds: selected });
                        setSelectedIds([]);
                      },
                      t("list.removedCount", { count: selected.length }),
                    )
                  }
                />
              </>
            )}
          </div>
        )}
        {bulk && selected.length > 0 && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm">
              {t(bulk.action === "attach" ? "list.giveHeading" : "list.takeHeading", {
                count: selected.length,
              })}
            </p>
            <SearchBotPicker
              filters={MINE}
              selected={bulk.botIds}
              onChange={(botIds) => setBulk({ action: bulk.action, botIds })}
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                type="button"
                disabled={bulk.botIds.length === 0}
                onClick={() =>
                  void run(
                    async () => {
                      const r = await skillsApi.bulk({
                        action: bulk.action,
                        skillIds: selected,
                        botIds: bulk.botIds,
                      });
                      setBulk(undefined);
                      if (r.skippedBots.length)
                        onError(
                          t("list.skipped", {
                            count: r.skippedBots.length,
                            names: r.skippedBots
                              .map((id) => botsById.get(id)?.name ?? t("list.someBot"))
                              .join(", "),
                          }),
                        );
                    },
                    t(bulk.action === "attach" ? "list.doneAttach" : "list.done"),
                  )
                }
              >
                {t("list.apply")}
              </Button>
              <Button size="sm" type="button" variant="outline" onClick={() => setBulk(undefined)}>
                {t("common:cancel")}
              </Button>
            </div>
          </div>
        )}
        {skills && skills.length === 0 && !library.hasNextPage && (
          <Empty>
            {t(archivedView ? "list.nothingRemoved" : filtered ? "list.noMatch" : "list.empty")}
          </Empty>
        )}
        <ul className={list}>
          {skills?.map((s) => {
            const owned = s.ownerUserId === userId;
            return (
              <li key={s.id} className={listItem}>
                {editing?.id === s.id ? (
                  <SkillForm
                    skillId={s.id}
                    initial={{
                      name: editing.name,
                      description: editing.description,
                      body: editing.body,
                    }}
                    submitLabel={t("common:save")}
                    onCancel={() => setEditing(undefined)}
                    onSubmit={(draft) =>
                      run(async () => {
                        await skillsApi.update(s.id, editing.version, draft);
                        setEditing(undefined);
                      }, t("item.updated"))
                    }
                  />
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {owned && !archivedView && (
                          <Checkbox
                            aria-label={t("item.select", { name: s.name })}
                            checked={selected.includes(s.id)}
                            onChange={(e) =>
                              setSelectedIds(
                                e.target.checked
                                  ? [...selected, s.id]
                                  : selected.filter((id) => id !== s.id),
                              )
                            }
                          />
                        )}
                        <p className="font-medium">{s.name}</p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {s.source === "github" && s.sourceRepo && (
                          <a
                            href={`https://github.com/${s.sourceRepo}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs underline"
                          >
                            {s.sourceRepo}
                          </a>
                        )}
                        <Badge>
                          {t(s.source === "github" ? "list.fromGitHub" : "list.writtenHere")}
                        </Badge>
                        {!owned && <Badge tone="info">{s.ownerName}</Badge>}
                      </div>
                    </div>
                    <p className="text-muted-foreground">{s.description}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatSize(s.bodyBytes)} · {usageText(s)}
                    </p>
                    {updates?.get(s.id)?.state === "gone" && (
                      <p className="text-xs text-warn">{t("item.gone")}</p>
                    )}
                    {updates?.get(s.id)?.state === "update" && (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <Badge tone="info">{t("item.newerVersion")}</Badge>
                        {updates.get(s.id)!.edited ? (
                          <ConfirmButton
                            label={t("item.update")}
                            question={t("item.updateQuestion")}
                            confirmLabel={t("item.confirmUpdate")}
                            variant="outline"
                            onConfirm={() =>
                              run(async () => {
                                await skillsApi.updateFromSource(
                                  s.id,
                                  updates.get(s.id)!.latestRef,
                                  true,
                                );
                                setUpdates(undefined);
                              }, t("item.updatedKeptOld"))
                            }
                          />
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            type="button"
                            onClick={() =>
                              void run(async () => {
                                await skillsApi.updateFromSource(
                                  s.id,
                                  updates.get(s.id)!.latestRef,
                                  false,
                                );
                                setUpdates(undefined);
                              }, t("item.updated"))
                            }
                          >
                            {t("item.update")}
                          </Button>
                        )}
                      </div>
                    )}
                    {s.fileCount || (owned && !archivedView) ? (
                      <SkillFiles
                        id={s.id}
                        count={s.fileCount ?? 0}
                        owned={owned && !archivedView}
                        onChanged={() => setStatus(t("item.filesSaved"))}
                      />
                    ) : null}
                    {s.filesStatus === "pending" && (
                      <p className="text-xs text-muted-foreground">{t("item.filesPending")}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-3">
                      {s.botIds.length === 0 ? (
                        <p className="text-xs text-muted-foreground">{t("item.noBot")}</p>
                      ) : (
                        s.botIds.map((id) => {
                          const b = botsById.get(id);
                          return b ? <BotIdentity key={id} bot={b} size={20} /> : null;
                        })
                      )}
                    </div>
                    {historyOf === s.id && !archivedView && (
                      <SkillHistory skillId={s.id} onChanged={() => setStatus(t("item.putBack"))} />
                    )}
                    {attaching?.id === s.id && !archivedView && (
                      <div className="space-y-2 rounded-md border p-3">
                        <SearchBotPicker
                          filters={MINE}
                          selected={attaching.botIds}
                          onChange={(botIds) => setAttaching({ id: s.id, botIds })}
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            type="button"
                            onClick={() =>
                              void run(async () => {
                                await skillsApi.setBots(s.id, attaching.botIds);
                                setAttaching(undefined);
                              }, t("item.botsSaved"))
                            }
                          >
                            {t("item.saveBots")}
                          </Button>
                          <Button
                            size="sm"
                            type="button"
                            variant="outline"
                            onClick={() => setAttaching(undefined)}
                          >
                            {t("common:cancel")}
                          </Button>
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {archivedView && owned && (
                        <Button
                          size="sm"
                          variant="outline"
                          type="button"
                          onClick={() =>
                            void run(() => skillsApi.restore(s.id), t("item.restored"))
                          }
                        >
                          {t("item.restore")}
                        </Button>
                      )}
                      {owned && !archivedView && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            type="button"
                            onClick={() => setAttaching({ id: s.id, botIds: s.botIds })}
                          >
                            {t("item.bots")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            type="button"
                            onClick={() =>
                              void exportSkill(s.id).catch((err) => onError(errorMessage(err)))
                            }
                          >
                            {t("item.export")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            type="button"
                            aria-pressed={historyOf === s.id}
                            onClick={() => setHistoryOf(historyOf === s.id ? undefined : s.id)}
                          >
                            {t("item.history")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            type="button"
                            onClick={() =>
                              void skillsApi
                                .get(s.id)
                                .then(setEditing, (e) => onError(errorMessage(e)))
                            }
                          >
                            {t("common:edit")}
                          </Button>
                        </>
                      )}
                      {!archivedView && (
                        <ConfirmButton
                          label={t("common:remove")}
                          question={t("item.removeQuestion")}
                          confirmLabel={t("list.confirmRemove")}
                          variant="destructive"
                          onConfirm={() => run(() => skillsApi.archive(s.id), t("item.removed"))}
                        />
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
          {library.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={library.isFetchingNextPage}
              onMore={() => void library.fetchNextPage()}
            />
          )}
        </ul>
      </Panel>
    </div>
  );
}

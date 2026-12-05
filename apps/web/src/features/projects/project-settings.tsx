import { Alert } from "@g4rcez/components/alert";
import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { LoadMore } from "@/components/load-more";
import { PickerPages } from "@/components/picker-pages";
import { Button, Checkbox, Input, Radiobox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { flatItems } from "@/lib/page";
import { errorMessage, type Bot } from "../chat/chat-client";
import { Markdown } from "../chat/markdown";
import { MentionTextarea } from "../chat/mention";
import { useDebounced } from "../search/use-debounced";
import { ConfirmButton, Panel } from "../shared/ui";
import { LabelsEditor } from "../tasks/task-labels";
import { MemberPicker } from "./member-picker";
import {
  BRIEF_FIELDS,
  BRIEF_MAX,
  PROJECT_WATCH,
  projectsApi,
  projectsQueries,
  type Brief,
  type ProjectDetail,
  type ProjectPatch,
  type ProjectStatus,
} from "./projects-api";

const briefOf = (p: Brief): Brief => ({
  outcome: p.outcome,
  audience: p.audience,
  doneWhen: p.doneWhen,
  notIncluded: p.notIncluded,
});
const same = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/** Saves a change and puts the fresh project in the cache, so every section of the page shows it at once. */
function useSave(id: string) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function save(work: () => Promise<ProjectDetail>, done?: string) {
    setBusy(true);
    setError(undefined);
    try {
      qc.setQueryData(projectsQueries.detail(id).queryKey, await work());
      void qc.invalidateQueries({ queryKey: ["projects"] });
      if (done) toast.success(done);
      return true;
    } catch (x) {
      setError(errorMessage(x));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

/**
 * The four answers everyone on the project reads. The owner edits them in place; anyone else reads them. An answer nobody wrote is left
 * out for a reader and shown as an empty box for the owner.
 */
export function ProjectBrief({ project, botList }: { project: ProjectDetail; botList: Bot[] }) {
  const { t } = useTranslation(["projects"]);
  const { busy, error, save } = useSave(project.id);
  const [draft, setDraft] = useState<Brief>();
  const saved = briefOf(project);
  const shown = draft ?? saved;
  const dirty = BRIEF_FIELDS.some((f) => shown[f.key] !== saved[f.key]);
  if (project.role !== "owner") {
    const written = BRIEF_FIELDS.filter((f) => saved[f.key].trim());
    return (
      <Panel title={t("brief.title")}>
        {written.length ? (
          <dl className="space-y-3 text-sm">
            {written.map((f) => (
              <div key={f.key}>
                <dt className="font-medium">{t(f.questionKey)}</dt>
                <dd className="text-pretty text-muted-foreground">
                  <Markdown source={saved[f.key]} />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">{t("brief.nothing")}</p>
        )}
      </Panel>
    );
  }
  return (
    <Panel title={t("brief.title")} description={t("brief.description")}>
      <div className="grid gap-4 md:grid-cols-2">
        {BRIEF_FIELDS.map((f) => (
          <MentionTextarea
            key={f.key}
            title={t(f.questionKey)}
            bots={botList}
            rows={2}
            maxLength={BRIEF_MAX}
            placeholder={t(f.placeholderKey)}
            value={shown[f.key]}
            onChange={(text) => setDraft({ ...shown, [f.key]: text })}
          />
        ))}
      </div>
      {error && <Alert theme="danger">{error}</Alert>}
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>
            {t("brief.discard")}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void save(() => projectsApi.update(project.id, shown), t("brief.saved")).then(
                (ok) => ok && setDraft(undefined),
              )
            }
          >
            {t("brief.save")}
          </Button>
        </div>
      )}
    </Panel>
  );
}

const STATUS_CHOICES = [
  {
    status: "active",
    labelKey: "projects:settings.active",
    hintKey: "projects:settings.activeHint",
  },
  {
    status: "paused",
    labelKey: "projects:settings.onHold",
    hintKey: "projects:settings.onHoldHint",
  },
  { status: "done", labelKey: "projects:settings.done", hintKey: "projects:settings.doneHint" },
] as const satisfies readonly { status: ProjectStatus; labelKey: string; hintKey: string }[];

/** What only the owner changes: who is on the project, its rooms, its name and labels, how closely it is watched and whether it goes on. */
export function ProjectSettings({ project }: { project: ProjectDetail }) {
  return (
    <>
      <MembersPanel project={project} />
      <RoomsPanel project={project} />
      <DetailsPanel project={project} />
    </>
  );
}

function MembersPanel({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation(["projects"]);
  const { busy, error, save } = useSave(project.id);
  const savedBots = project.bots.map((b) => b.id);
  const savedPeople = project.people.map((p) => p.userId);
  const [draft, setDraft] = useState<{ bots: string[]; people: string[] }>();
  const shown = draft ?? { bots: savedBots, people: savedPeople };
  const dirty = !same(shown.bots, savedBots) || !same(shown.people, savedPeople);
  return (
    <Panel title={t("whoWorksOnIt")} description={t("settings.membersHint")}>
      <MemberPicker
        saved={project}
        bots={shown.bots}
        people={shown.people}
        onBots={(ids) => setDraft({ ...shown, bots: ids })}
        onPeople={(ids) => setDraft({ ...shown, people: ids })}
      />
      {error && <Alert theme="danger">{error}</Alert>}
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>
            {t("brief.discard")}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void save(() => projectsApi.setMembers(project.id, shown), t("settings.saved")).then(
                (ok) => ok && setDraft(undefined),
              )
            }
          >
            {t("settings.saveMembers")}
          </Button>
        </div>
      )}
    </Panel>
  );
}

function RoomsPanel({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation(["projects"]);
  const { busy, error, save } = useSave(project.id);
  const joined = useInfiniteQuery(projectsQueries.rooms(project.id));
  const joinedRooms = flatItems(joined.data);
  // The rooms that can be put on it, searched by the server.
  const [q, setQ] = useState("");
  const asked = useDebounced(q.trim(), 250);
  const open = useInfiniteQuery({
    ...projectsQueries.candidates("room", asked),
    placeholderData: keepPreviousData,
  });
  const mine = joinedRooms.map((r) => r.id);
  // The list is saved whole: nothing is ticked or unticked before every room of the project is read.
  const whole = Boolean(joined.data) && !joined.hasNextPage;
  // Rooms of this project that are closed are not candidates any more, but they stay listed until taken off.
  const rooms = [
    ...joinedRooms.map((r) => ({ id: r.id, title: r.title, projectId: project.id })),
    ...flatItems(open.data).filter((r) => !mine.includes(r.id)),
  ];
  const toggle = (id: string) =>
    void save(() =>
      projectsApi.setRooms(
        project.id,
        mine.includes(id) ? mine.filter((x) => x !== id) : [...mine, id],
      ),
    );
  return (
    <Panel title={t("settings.rooms")} description={t("settings.roomsHint")}>
      {rooms.length ? (
        <ul className="grid gap-1.5 md:grid-cols-2">
          {rooms.map((r) => {
            const room = joinedRooms.find((x) => x.id === r.id);
            return (
              <li key={r.id}>
                <label className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/[0.06]">
                  <Checkbox
                    checked={mine.includes(r.id)}
                    disabled={busy || !whole}
                    onChange={() => toggle(r.id)}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                  {room?.progressPercent != null && (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {room.progressPercent}%
                    </span>
                  )}
                  {r.projectId && r.projectId !== project.id && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {t("settings.otherProject")}
                    </span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        !asked &&
        !open.isPending &&
        !joined.isPending && (
          <p className="text-sm text-muted-foreground">{t("settings.noRooms")}</p>
        )
      )}
      {joined.hasNextPage && (
        <LoadMore
          hasMore
          loading={joined.isFetchingNextPage}
          onMore={() => void joined.fetchNextPage()}
        />
      )}
      <PickerPages
        label={t("settings.findRoom")}
        q={q}
        onSearch={setQ}
        long={(open.data?.pages.length ?? 0) > 1 || open.hasNextPage}
        hasMore={open.hasNextPage && !open.isPlaceholderData}
        loadingMore={open.isFetchingNextPage}
        more={() => void open.fetchNextPage()}
      />
      {error && <Alert theme="danger">{error}</Alert>}
    </Panel>
  );
}

function DetailsPanel({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation(["projects"]);
  const { busy, error, save } = useSave(project.id);
  const [name, setName] = useState<string>();
  const patch = (v: ProjectPatch, done?: string) =>
    save(() => projectsApi.update(project.id, v), done);
  const archived = project.status === "archived";
  return (
    <Panel title={t("settings.title")}>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const next = (name ?? project.name).trim();
          if (next && next !== project.name)
            void patch({ name: next }, t("settings.renamed")).then(
              (ok) => ok && setName(undefined),
            );
        }}
      >
        <Input
          title={t("name")}
          maxLength={120}
          container="min-w-48 flex-1 sm:max-w-md"
          value={name ?? project.name}
          onChange={(e) => setName(e.target.value)}
        />
        {name !== undefined && name.trim() !== project.name && (
          <Button type="submit" size="sm" disabled={busy || !name.trim()}>
            {t("settings.rename")}
          </Button>
        )}
      </form>
      <div className="space-y-1">
        <p className="text-sm font-medium">{t("settings.labels")}</p>
        <LabelsEditor
          labels={project.labels}
          known={[]}
          onChange={(labels) => void patch({ labels })}
        />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("settings.watch")}</legend>
        <div className="grid gap-2 md:grid-cols-3">
          {PROJECT_WATCH.map((w) => (
            <div key={w.watch} className="text-sm">
              <Radiobox
                name="project-watch"
                checked={project.watch === w.watch}
                disabled={busy}
                onChange={() => void patch({ watch: w.watch })}
              >
                {t(w.labelKey)}
              </Radiobox>
              <p className="pl-6 text-pretty text-muted-foreground">{t(w.hintKey)}</p>
            </div>
          ))}
        </div>
      </fieldset>
      {!archived && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("settings.status")}</legend>
          <div className="grid gap-2 md:grid-cols-3">
            {STATUS_CHOICES.map((s) => (
              <div key={s.status} className="text-sm">
                <Radiobox
                  name="project-status"
                  checked={project.status === s.status}
                  disabled={busy}
                  onChange={() => void patch({ status: s.status })}
                >
                  {t(s.labelKey)}
                </Radiobox>
                <p className="pl-6 text-pretty text-muted-foreground">{t(s.hintKey)}</p>
              </div>
            ))}
          </div>
        </fieldset>
      )}
      {error && <Alert theme="danger">{error}</Alert>}
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        {archived ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void patch({ status: "active" }, t("settings.isBack"))}
          >
            {t("settings.bringBack")}
          </Button>
        ) : (
          <ConfirmButton
            label={t("settings.archive")}
            question={t("settings.archiveQuestion")}
            confirmLabel={t("settings.archiveConfirm")}
            onConfirm={() => void patch({ status: "archived" }, t("settings.archived"))}
          />
        )}
        <p className="text-sm text-muted-foreground">{t("settings.neverDeleted")}</p>
      </div>
    </Panel>
  );
}

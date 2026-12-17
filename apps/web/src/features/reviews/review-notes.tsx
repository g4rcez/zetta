import { CheckCircleIcon, TrashIcon, XIcon } from "@phosphor-icons/react";

import { ActionHint } from "@/components/action-hint";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { MentionTextarea } from "../chat/mention";
import { clockOf, type NoteAnchor } from "./anchors";
import type { ReviewNote } from "./reviews-api";
import { NOTE_FILTERS, type NoteFilter } from "./review-search";

const FILTER_KEY = {
  all: "reviews:notes.allNotes",
  open: "reviews:notes.open",
  resolved: "reviews:notes.resolved",
} as const satisfies Record<NoteFilter, string>;

/** Which notes are listed: every one, the open ones, or the resolved ones. It is in the address. */
export function NoteFilterBar({
  filter,
  onFilter,
}: {
  filter: NoteFilter;
  onFilter: (next: NoteFilter) => void;
}) {
  const { t } = useTranslation(["reviews"]);
  return (
    <div role="group" aria-label={t("notes.filter")} className="flex flex-wrap gap-2">
      {NOTE_FILTERS.map((f) => (
        <Button
          key={f}
          size="xs"
          variant={filter === f ? "default" : "outline"}
          aria-pressed={filter === f}
          onClick={() => onFilter(f)}
        >
          {t(FILTER_KEY[f])}
        </Button>
      ))}
    </div>
  );
}

/** Where a note points, in words: a moment, a spot, an area, or the whole file. */
export function PlaceLabel({
  note,
}: {
  note: Pick<ReviewNote, "anchorKind" | "timeMs" | "x" | "y">;
}) {
  const { t } = useTranslation(["reviews"]);
  const parts = [
    note.timeMs !== null ? t("notes.at", { time: clockOf(note.timeMs) }) : "",
    note.anchorKind === "point" && note.x !== null && note.y !== null
      ? t("notes.spot", { x: Math.round(note.x * 100), y: Math.round(note.y * 100) })
      : "",
    note.anchorKind === "region" ? t("notes.area") : "",
  ].filter(Boolean);
  return <>{parts.length ? parts.join(" · ") : t("notes.wholeFile")}</>;
}

function NoteRow({
  n,
  note,
  onJump,
  onStatus,
  onRemove,
}: {
  n: number;
  note: ReviewNote;
  onJump: (ms: number) => void;
  onStatus: (note: ReviewNote, status: "open" | "resolved") => void;
  onRemove: (note: ReviewNote) => void;
}) {
  const { t } = useTranslation(["reviews"]);
  const resolved = note.status === "resolved";
  return (
    <li className="space-y-1.5 px-3 py-2.5 text-sm">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-2">
          <span
            aria-label={t("notes.pinNumber", { n })}
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary/10 font-semibold text-primary"
          >
            {n}
          </span>
          {note.timeMs !== null ? (
            <button
              type="button"
              className="truncate underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onJump(note.timeMs ?? 0)}
            >
              <PlaceLabel note={note} />
            </button>
          ) : (
            <span className="truncate">
              <PlaceLabel note={note} />
            </span>
          )}
        </span>
        {note.authorName && (
          <span className="truncate">{t("notes.by", { name: note.authorName })}</span>
        )}
      </div>
      <p
        className={`whitespace-pre-wrap text-pretty ${resolved ? "text-muted-foreground line-through" : ""}`}
      >
        {note.body}
      </p>
      <div className="flex items-center gap-1">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => onStatus(note, resolved ? "open" : "resolved")}
        >
          <CheckCircleIcon aria-hidden="true" className="size-4" />
          {resolved ? t("notes.reopen") : t("notes.resolve")}
        </Button>
        <ActionHint label={t("notes.remove")}>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("notes.remove")}
            onClick={() => onRemove(note)}
          >
            <TrashIcon aria-hidden="true" className="size-4" />
          </Button>
        </ActionHint>
      </div>
    </li>
  );
}

/** The notes of one version, numbered in the order they were written, so a number means the same note on the picture. */
export function NoteList({
  notes,
  numbers,
  onJump,
  onStatus,
  onRemove,
}: {
  notes: readonly ReviewNote[];
  /** A number for each note of the version, by id. */
  numbers: ReadonlyMap<string, number>;
  onJump: (ms: number) => void;
  onStatus: (note: ReviewNote, status: "open" | "resolved") => void;
  onRemove: (note: ReviewNote) => void;
}) {
  const { t } = useTranslation(["reviews"]);
  if (notes.length === 0) return <p className="text-sm text-muted-foreground">{t("notes.none")}</p>;
  return (
    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
      {notes.map((note) => (
        <NoteRow
          key={note.id}
          n={numbers.get(note.id) ?? 0}
          note={note}
          onJump={onJump}
          onStatus={onStatus}
          onRemove={onRemove}
        />
      ))}
    </ul>
  );
}

/** The position a note about to be written will have: a moment, a spot or an area, which can be taken off. */
function DraftPlace({ anchor, onClear }: { anchor: NoteAnchor; onClear: () => void }) {
  const { t } = useTranslation(["reviews"]);
  const timeMs = anchor.kind === "none" ? null : (anchor.timeMs ?? null);
  const x = anchor.kind === "point" ? anchor.x : null;
  const y = anchor.kind === "point" ? anchor.y : null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs text-primary">
      <PlaceLabel note={{ anchorKind: anchor.kind, timeMs, x, y }} />
      <ActionHint label={t("notes.clear")}>
        <Button size="icon-xs" variant="ghost" aria-label={t("notes.clear")} onClick={onClear}>
          <XIcon aria-hidden="true" className="size-3" />
        </Button>
      </ActionHint>
    </span>
  );
}

/** Writing a note. The position comes from a click or drag on the picture, or from the moment of the video when typing starts. */
export function NoteComposer({
  body,
  anchor,
  busy,
  error,
  onBody,
  onClear,
  onSubmit,
}: {
  body: string;
  anchor: NoteAnchor | null;
  busy: boolean;
  error: string | undefined;
  onBody: (text: string) => void;
  onClear: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation(["reviews"]);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {anchor && anchor.kind !== "none" && <DraftPlace anchor={anchor} onClear={onClear} />}
      <MentionTextarea
        title={t("notes.label")}
        placeholder={t("notes.placeholder")}
        rows={3}
        maxLength={2000}
        value={body}
        onChange={onBody}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || !body.trim()}>
        {busy ? t("notes.adding") : t("notes.add")}
      </Button>
    </form>
  );
}

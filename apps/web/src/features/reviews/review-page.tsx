import { ArrowLeftIcon, CheckIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

import { PageFrame } from "@/components/page-header";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorCode } from "../chat/chat-client";
import { Loading } from "../shared/ui";
import { stageKey, type NoteAnchor } from "./anchors";
import { NoteComposer, NoteFilterBar, NoteList } from "./review-notes";
import { noteFilterOf, withReviewSearch, type ReviewSearch } from "./review-search";
import { ImageStage, VideoStage, type Pin } from "./review-stage";
import { StatusChip } from "./reviews-page";
import {
  addNote,
  addVersion,
  anchorOfNote,
  decide,
  fileUrl,
  removeNote,
  removeReview,
  reviewQueries,
  setNoteStatus,
  uploadFile,
  type ReviewNote,
} from "./reviews-api";

/** Keys typed in a text box belong to the box, not to the player. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** One open review: the file with its notes pinned on it, the notes, the versions, and the decision. */
export function ReviewPage({
  reviewId,
  search,
  setSearch,
}: {
  reviewId: string;
  search: ReviewSearch;
  setSearch: (next: ReviewSearch, how: "push" | "replace") => void;
}) {
  const { t } = useTranslation(["reviews"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data, error } = useQuery(reviewQueries.one(reviewId));
  const video = useRef<HTMLVideoElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [anchor, setAnchor] = useState<NoteAnchor | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState<"note" | "decision" | "version" | "delete" | null>(null);
  const [problem, setProblem] = useState<string>();
  const [changeNote, setChangeNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const review = data?.review;
  const versions = data?.versions ?? [];
  const currentNumber =
    versions.find((v) => v.id === review?.currentVersionId)?.number ??
    Math.max(0, ...versions.map((v) => v.number));
  const shown = versions.find((v) => v.number === (search.v ?? currentNumber)) ?? versions.at(-1);
  const notes = useMemo(
    () => (data?.notes ?? []).filter((n) => n.versionId === shown?.id),
    [data?.notes, shown?.id],
  );
  const numbers = useMemo(() => new Map(notes.map((n, i) => [n.id, i + 1])), [notes]);
  const filter = noteFilterOf(search);
  const listed = notes.filter((n) => filter === "all" || n.status === filter);
  const pins: Pin[] = [
    ...notes
      .filter((n) => n.status === "open" && (n.anchorKind === "point" || n.anchorKind === "region"))
      .map((n) => ({ key: n.id, n: numbers.get(n.id) ?? null, anchor: anchorOfNote(n) })),
    ...(anchor && (anchor.kind === "point" || anchor.kind === "region")
      ? [{ key: "draft", n: null, anchor, draft: true }]
      : []),
  ];
  const markers = notes
    .filter((n) => n.timeMs !== null && n.status === "open")
    .map((n) => ({ key: n.id, timeMs: n.timeMs ?? 0 }));

  const refresh = () => qc.invalidateQueries({ queryKey: ["reviews"] });
  const act = async (
    kind: NonNullable<typeof busy>,
    work: () => Promise<unknown>,
    failed: string,
  ) => {
    setBusy(kind);
    setProblem(undefined);
    try {
      await work();
      await refresh();
      return true;
    } catch {
      setProblem(failed);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const jump = (ms: number) => {
    if (video.current) video.current.currentTime = ms / 1000;
    setCurrentMs(ms);
  };
  const onKey = (e: KeyboardEvent) => {
    if (typing(e.target) || review?.kind !== "video" || !video.current) return;
    const action = stageKey(e);
    if (!action) return;
    e.preventDefault();
    const el = video.current;
    if (action.type === "toggle") void (el.paused ? el.play() : el.pause());
    else if (action.type === "mute") el.muted = !el.muted;
    else {
      el.pause();
      el.currentTime = Math.max(
        0,
        Math.min(el.duration || Infinity, el.currentTime + action.byMs / 1000),
      );
    }
  };
  const typeNote = (text: string) => {
    setBody(text);
    // A note typed on a video is about the moment it was started at, unless a spot was picked.
    if (text && !anchor && review?.kind === "video") setAnchor({ kind: "time", timeMs: currentMs });
  };
  const send = async () => {
    if (!shown) return;
    const ok = await act(
      "note",
      () => addNote(reviewId, { body, anchor: anchor ?? { kind: "none" }, versionId: shown.id }),
      t("notes.addError"),
    );
    if (ok) {
      setBody("");
      setAnchor(null);
    }
  };
  const chooseVersion = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const kind = review?.kind === "video" ? "video/" : "image/";
    if (!file.type.startsWith(kind)) return setProblem(t("detail.versionKind"));
    const ok = await act(
      "version",
      async () => {
        const artifact = await uploadFile(file);
        await addVersion(reviewId, { artifactId: artifact.id, changeNote: changeNote.trim() });
      },
      t("detail.versionError"),
    );
    if (ok) {
      setChangeNote("");
      setSearch(withReviewSearch(search, { v: undefined }), "replace");
    }
  };
  const remove = async () => {
    const ok = await act("delete", () => removeReview(reviewId), t("detail.deleteError"));
    if (ok) await navigate({ to: "/reviews" });
  };

  if (error) {
    const missing = errorCode(error) === "NOT_FOUND";
    return (
      <PageFrame width="list">
        <p role="alert" className="text-sm text-destructive">
          {missing ? t("detail.notFound") : t("detail.loadError")}
        </p>
      </PageFrame>
    );
  }
  if (!data || !review || !shown) {
    return (
      <PageFrame width="list">
        <Loading />
      </PageFrame>
    );
  }
  const waiting = review.status === "in_review" || review.status === "draft";
  return (
    <PageFrame width="list">
      <Link
        to="/reviews"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-4" />
        {t("detail.back")}
      </Link>
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 flex-1 basis-64 text-2xl text-balance">{review.title}</h1>
        <StatusChip status={review.status} />
      </header>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* The stage takes the keys of the player while focus is on it, never while a note is being typed. */}
        <section
          aria-label={t("detail.stage")}
          tabIndex={0}
          className="min-w-0 space-y-3 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-ring"
          onKeyDown={onKey}
        >
          {review.kind === "video" ? (
            <VideoStage
              video={video}
              src={fileUrl(shown.artifactId)}
              title={review.title}
              pins={pins}
              currentMs={currentMs}
              onTime={setCurrentMs}
              onDuration={setDurationMs}
              onPick={setAnchor}
              markers={markers}
              durationMs={durationMs}
              onJump={jump}
            />
          ) : (
            <ImageStage
              src={fileUrl(shown.artifactId)}
              title={review.title}
              pins={pins}
              onPick={setAnchor}
            />
          )}
          <p className="text-xs text-muted-foreground">
            {review.kind === "video" ? t("player.help") : t("player.imageHelp")}
          </p>
        </section>
        <aside className="min-w-0 space-y-5">
          <div role="group" aria-label={t("detail.versionPicker")} className="flex flex-wrap gap-2">
            {versions.map((v) => (
              <Button
                key={v.id}
                size="xs"
                variant={v.id === shown.id ? "default" : "outline"}
                aria-pressed={v.id === shown.id}
                onClick={() =>
                  setSearch(
                    withReviewSearch(search, {
                      v: v.number === currentNumber ? undefined : v.number,
                    }),
                    "push",
                  )
                }
              >
                {t("detail.versionLabel", { n: v.number })}
              </Button>
            ))}
          </div>
          {shown.changeNote && (
            <p className="text-sm text-pretty">
              <span className="font-medium">{t("detail.whatChanged")}: </span>
              {shown.changeNote}
            </p>
          )}
          {waiting ? (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy !== null}
                onClick={() =>
                  void act("decision", () => decide(reviewId, "approve"), t("detail.decideError"))
                }
              >
                <CheckIcon aria-hidden="true" className="size-4" />
                {t("detail.approve")}
              </Button>
              <Button
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  void act("decision", () => decide(reviewId, "changes"), t("detail.decideError"))
                }
              >
                {t("detail.askChanges")}
              </Button>
            </div>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {review.status === "approved" ? t("detail.approved") : t("detail.changesAsked")}
            </p>
          )}
          <section aria-label={t("notes.region")} className="space-y-3">
            <h2 className="text-base font-medium">{t("notes.title")}</h2>
            <NoteFilterBar
              filter={filter}
              onFilter={(next) => setSearch(withReviewSearch(search, { notes: next }), "replace")}
            />
            <NoteList
              notes={listed}
              numbers={numbers}
              onJump={jump}
              onStatus={(note: ReviewNote, status) =>
                void act(
                  "note",
                  () => setNoteStatus(reviewId, note.id, status),
                  t("notes.resolveError"),
                )
              }
              onRemove={(note: ReviewNote) =>
                void act("note", () => removeNote(reviewId, note.id), t("notes.resolveError"))
              }
            />
            <NoteComposer
              body={body}
              anchor={anchor}
              busy={busy === "note"}
              error={problem && busy === null ? problem : undefined}
              onBody={typeNote}
              onClear={() => setAnchor(null)}
              onSubmit={() => void send()}
            />
          </section>
          <section className="space-y-2">
            <Input
              title={t("detail.changeNote")}
              name="changeNote"
              maxLength={1000}
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
            />
            <input
              ref={versionInput}
              type="file"
              accept={review.kind === "video" ? "video/*" : "image/*"}
              className="sr-only"
              aria-label={t("detail.newVersion")}
              onChange={(e) => void chooseVersion(e)}
            />
            <Button
              variant="outline"
              disabled={busy !== null}
              onClick={() => versionInput.current?.click()}
            >
              <UploadSimpleIcon aria-hidden="true" className="size-4" />
              {busy === "version" ? t("detail.addingVersion") : t("detail.newVersion")}
            </Button>
          </section>
          {confirmDelete ? (
            <div className="space-y-2 rounded-lg border p-3 text-sm">
              <p>{t("detail.deleteAsk")}</p>
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void remove()}
                >
                  {t("detail.deleteYes")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmDelete(false)}>
                  {t("detail.deleteNo")}
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
              {t("detail.delete")}
            </Button>
          )}
        </aside>
      </div>
    </PageFrame>
  );
}

import { CheckIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { EditorField } from "@/components/editor/editor";
import { clockOf, type NoteAnchor } from "../reviews/anchors";
import { anchorOfNote } from "../reviews/reviews-api";
import { ImageStage, VideoStage, type Pin } from "../reviews/review-stage";
import {
  mediaUrl,
  rememberName,
  rememberedName,
  sendDecision,
  sendNote,
  type PublicNote,
  type PublicReviewData,
} from "./public-api";

/** Where a note points, in words. */
function Place({ note }: { note: Pick<PublicNote, "anchorKind" | "timeMs" | "x" | "y"> }) {
  const { t } = useTranslation(["portalPublic"]);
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
}: {
  n: number;
  note: PublicNote;
  onJump: (ms: number) => void;
}) {
  const { t } = useTranslation(["portalPublic"]);
  return (
    <li className="space-y-1 px-3 py-2.5 text-sm">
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
              <Place note={note} />
            </button>
          ) : (
            <span className="truncate">
              <Place note={note} />
            </span>
          )}
        </span>
        {note.authorName && (
          <span className="truncate">{t("notes.by", { name: note.authorName })}</span>
        )}
      </div>
      {/* Text, never HTML: what a client writes is shown as written. */}
      <p className="whitespace-pre-wrap text-pretty break-words">{note.body}</p>
    </li>
  );
}

/** One review on the client's page: the file with its pins, the notes written so far, a form for a new one, and the decision. */
export function PublicReview({
  token,
  review,
  canDecide,
}: {
  token: string;
  review: PublicReviewData;
  canDecide: boolean;
}) {
  const { t } = useTranslation(["portalPublic"]);
  const qc = useQueryClient();
  const video = useRef<HTMLVideoElement>(null);
  const [number, setNumber] = useState<number>();
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [anchor, setAnchor] = useState<NoteAnchor | null>(null);
  const [body, setBody] = useState("");
  const [name, setName] = useState(rememberedName);
  const [busy, setBusy] = useState<"note" | "decision" | null>(null);
  const [problem, setProblem] = useState<string>();
  const [sent, setSent] = useState(false);

  const currentNumber =
    review.versions.find((v) => v.id === review.currentVersionId)?.number ??
    Math.max(0, ...review.versions.map((v) => v.number));
  const shown =
    review.versions.find((v) => v.number === (number ?? currentNumber)) ?? review.versions.at(-1);
  const notes = useMemo(
    () => review.notes.filter((n) => n.versionId === shown?.id),
    [review.notes, shown?.id],
  );
  const pins: Pin[] = [
    ...notes
      .filter((n) => n.anchorKind === "point" || n.anchorKind === "region")
      .map((n, i) => ({ key: n.id, n: i + 1, anchor: anchorOfNote(n) })),
    ...(anchor && (anchor.kind === "point" || anchor.kind === "region")
      ? [{ key: "draft", n: null, anchor, draft: true }]
      : []),
  ];
  const markers = notes
    .filter((n) => n.timeMs !== null)
    .map((n) => ({ key: n.id, timeMs: n.timeMs ?? 0 }));
  if (!shown) return null;

  const refresh = () => qc.invalidateQueries({ queryKey: ["portal-public", token] });
  const jump = (ms: number) => {
    if (video.current) video.current.currentTime = ms / 1000;
    setCurrentMs(ms);
  };
  const typeNote = (text: string) => {
    setBody(text);
    setSent(false);
    if (text && !anchor && review.kind === "video") setAnchor({ kind: "time", timeMs: currentMs });
  };
  const send = async () => {
    setBusy("note");
    setProblem(undefined);
    try {
      rememberName(name.trim());
      await sendNote(token, review.id, {
        body,
        name: name.trim(),
        anchor: anchor ?? { kind: "none" },
        versionId: shown.id,
      });
      setBody("");
      setAnchor(null);
      setSent(true);
      await refresh();
    } catch {
      setProblem(t("notes.error"));
    } finally {
      setBusy(null);
    }
  };
  const decide = async (decision: "approve" | "changes") => {
    setBusy("decision");
    setProblem(undefined);
    try {
      await sendDecision(token, review.id, decision);
      await refresh();
    } catch {
      setProblem(t("review.decideError"));
    } finally {
      setBusy(null);
    }
  };

  const src = mediaUrl(token, review.id, shown.id);
  const waiting = review.status === "in_review" || review.status === "draft";
  return (
    <article aria-label={review.title} className="space-y-4">
      <h2 className="text-xl text-balance">{review.title}</h2>
      <section aria-label={t("review.stage")} className="space-y-2">
        {review.kind === "video" ? (
          <VideoStage
            video={video}
            src={src}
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
          <ImageStage src={src} title={review.title} pins={pins} onPick={setAnchor} />
        )}
        <p className="text-xs text-muted-foreground">{t("review.help")}</p>
      </section>
      {review.versions.length > 1 && (
        <div role="group" aria-label={t("review.versions")} className="flex flex-wrap gap-2">
          {review.versions.map((v) => (
            <Button
              key={v.id}
              size="xs"
              variant={v.id === shown.id ? "default" : "outline"}
              aria-pressed={v.id === shown.id}
              onClick={() => setNumber(v.number)}
            >
              {t("review.version", { n: v.number })}
            </Button>
          ))}
        </div>
      )}
      {shown.changeNote && (
        <p className="text-sm text-pretty">
          <span className="font-medium">{t("review.whatChanged")}: </span>
          {shown.changeNote}
        </p>
      )}
      <section aria-label={t("notes.title")} className="space-y-3">
        <h3 className="text-base font-medium">{t("notes.title")}</h3>
        {notes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("notes.none")}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {notes.map((note, i) => (
              <NoteRow key={note.id} n={i + 1} note={note} onJump={jump} />
            ))}
          </ul>
        )}
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Input
            title={t("notes.name")}
            name="name"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {/* Plain on purpose: a client has no bots or teams to mention, and the picker would look for them. */}
          <EditorField
            title={t("notes.label")}
            placeholder={t("notes.placeholder")}
            rows={3}
            maxLength={2000}
            value={body}
            onChange={typeNote}
          />
          {anchor && anchor.kind !== "none" && (
            <p className="flex items-center gap-2 text-xs text-primary">
              <Place
                note={{
                  anchorKind: anchor.kind,
                  timeMs: anchor.timeMs ?? null,
                  x: anchor.kind === "point" ? anchor.x : null,
                  y: anchor.kind === "point" ? anchor.y : null,
                }}
              />
              <Button size="xs" variant="ghost" onClick={() => setAnchor(null)}>
                {t("notes.clear")}
              </Button>
            </p>
          )}
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          {sent && (
            <p role="status" className="text-sm text-success">
              {t("notes.sent")}
            </p>
          )}
          <Button type="submit" disabled={busy !== null || !body.trim() || !name.trim()}>
            {busy === "note" ? t("notes.sending") : t("notes.send")}
          </Button>
        </form>
      </section>
      {canDecide &&
        (waiting ? (
          <div className="space-y-2 rounded-lg border p-3">
            <p className="text-sm font-medium">{t("review.waiting")}</p>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy !== null} onClick={() => void decide("approve")}>
                <CheckIcon aria-hidden="true" className="size-4" />
                {t("review.approve")}
              </Button>
              <Button
                variant="outline"
                disabled={busy !== null}
                onClick={() => void decide("changes")}
              >
                {t("review.askChanges")}
              </Button>
            </div>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {review.status === "approved" ? t("review.approved") : t("review.changesAsked")}
          </p>
        ))}
    </article>
  );
}

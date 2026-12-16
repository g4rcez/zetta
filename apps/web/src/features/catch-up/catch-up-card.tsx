import { Alert } from "@g4rcez/components/alert";
import { Link } from "@tanstack/react-router";
import { motion, useDragControls, useIsPresent, useReducedMotion } from "motion/react";
import { lazy, Suspense, useState, type ReactNode, type Ref } from "react";

import type { DecisionKind } from "@zetta/core/attention-kinds";
import type { CatchUpContext } from "@zetta/core/catch-up";
import { Shortcut } from "@g4rcez/components";
import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import type { Bot } from "../chat/chat-client";
import { MentionField } from "../chat/mention";
import { relativeTime } from "../shared/relative-time";
import { Badge, Loading } from "../shared/ui";
import type { CatchUpCard } from "./catch-up-api";
import { FeedbackMarks } from "../brief/feedback-marks";

// The plugin's own setup panel is large (Google, Telegram, the install forms): it loads only when a card needs it.
const PluginSetup = lazy(() =>
  import("../plugins/plugin-page").then((m) => ({ default: m.PluginSetup })),
);
/** Cards about a plugin that stopped working: the plugin's configuration is attached, so the fix is made in the card. */
const PLUGIN_KINDS: readonly DecisionKind[] = ["connection_lost", "inbound_stopped"];

/** How far a card is dragged, in pixels, before it counts as a swipe. */
const SWIPE_PX = 120;

/** Why a card leaves the front of the queue. It leaves toward the side of that decision; `gone` (decided elsewhere) only fades. */
export type CardExit = "act" | "deny" | "skip" | "gone";
const EXIT_TO = { act: { x: 24 }, deny: { x: -24 }, skip: { y: -8 }, gone: {} } as const;
/** The same curve and length as `--ease-out` and `--duration-base` in index.css. */
const CARD_TRANSITION = { duration: 0.18, ease: [0.23, 1, 0.32, 1] } as const;
const cardVariants = (reduce: boolean) => ({
  enter: reduce ? { opacity: 0 } : { opacity: 0, scale: 0.98 },
  shown: { opacity: 1, x: 0, y: 0, scale: 1 },
  exit: (how: CardExit) => (reduce ? { opacity: 0 } : { opacity: 0, ...EXIT_TO[how] }),
});

const PLACEHOLDER_KEY: Partial<
  Record<DecisionKind, `catchUp:card.placeholder.${"room" | "request" | "optional"}`>
> = {
  room_stuck: "catchUp:card.placeholder.room",
  room_failed: "catchUp:card.placeholder.room",
  permission_request: "catchUp:card.placeholder.request",
  task_ask: "catchUp:card.placeholder.optional",
  loop_paused: "catchUp:card.placeholder.optional",
};

function ContextLines({ context }: { context: CatchUpContext }) {
  const { t } = useTranslation(["catchUp"]);
  const lines = [
    context.subject,
    context.status,
    context.pending ? t("card.waiting", { count: context.pending }) : undefined,
    context.extra,
  ].filter((l): l is string => Boolean(l));
  if (lines.length === 0) return null;
  return (
    <ul className="space-y-1 rounded-lg bg-muted/50 px-3 py-2 text-sm text-pretty">
      {lines.map((l) => (
        <li key={l} className="break-words">
          {l}
        </li>
      ))}
    </ul>
  );
}

/** A key hint on a button. Phones have no keyboard, so it hides there. */
function Key({ children }: { children: string }) {
  return (
    <span className="ml-2 hidden text-xs opacity-70 sm:inline">
      <Shortcut value={children} />
    </span>
  );
}

/** "Skip for now": the card stays pending and goes to the back. It sits in the action row of every kind of card. */
export function SkipButton({ onSkip }: { onSkip: () => void }) {
  const { t } = useTranslation(["catchUp"]);
  return (
    <Button variant="outline" onClick={onSkip}>
      {t("card.skip")}
      <Key>J</Key>
    </Button>
  );
}

/**
 * One decision card, big and with its context: who asks, what it is about, and the two things the person can do. The buttons carry
 * `data-catch-up` so the page's keys (A, D) press the same buttons a click does, for every kind of card.
 */
export function DecisionCard({
  card,
  bot,
  bots,
  busy,
  error,
  isAdmin,
  onAct,
  onDeny,
  onChanged,
  onRecheck,
  onSkip,
}: {
  card: CatchUpCard;
  bot: Bot | undefined;
  bots: Bot[];
  busy: boolean;
  error: string | undefined;
  isAdmin: boolean;
  /** `seen` is the token of the suggested text this card shows, when it shows one. */
  onAct: (text: string, seen: string | undefined) => void;
  onDeny: () => void;
  /** The plugin was configured or connected: refresh what the queue shows. */
  onChanged: () => void;
  /** "Check again": look at the queue again; if the card is still needed it goes to the back and the next one shows. */
  onRecheck: () => void;
  /** Absent when there is no other card to go to. */
  onSkip: (() => void) | undefined;
}) {
  const { t } = useTranslation(["catchUp"]);
  const [text, setText] = useState("");
  // The plugin's setup is long (Google asks for permissions per service): it opens on request, so the card stays about the problem.
  const [setupOpen, setSetupOpen] = useState(false);
  const { act, actLabel, denyLabel, input } = card.actions;
  const takesText = input === "text" || input === "optional_text";
  const missingText = input === "text" && text.trim() === "";
  // "Reconnect" has nothing to run here: the person fixes it in the plugin panel below, and this asks the queue to look again.
  const reconnect = act === "reconnect";
  const plugin = PLUGIN_KINDS.includes(card.kind) ? card.context.plugin : undefined;
  return (
    <article
      aria-label={card.title}
      className="space-y-4 rounded-2xl border bg-card p-5 shadow-sm sm:p-6"
    >
      <header className="flex items-start justify-between gap-3">
        {bot ? (
          <BotIdentity bot={bot} size={32} sub={relativeTime(card.createdAt)} />
        ) : (
          <span className="text-sm text-muted-foreground">{relativeTime(card.createdAt)}</span>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {card.urgency === "now" && <Badge tone="danger">{t("card.now")}</Badge>}
          {card.occurrences > 1 && (
            <Badge tone="warning">{t("card.happened", { count: card.occurrences })}</Badge>
          )}
        </div>
      </header>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-balance">{card.title}</h2>
        {card.detail &&
          (card.kind === "device_approval" ? (
            // The person decides on exactly this command, folder or site: shown as written, not as a caption.
            <pre className="rounded-lg border bg-muted/40 px-3 py-2 font-mono text-sm break-words whitespace-pre-wrap text-foreground">
              {card.detail}
            </pre>
          ) : (
            <p className="whitespace-pre-wrap text-sm text-pretty text-muted-foreground">
              {card.detail}
            </p>
          ))}
      </div>
      <ContextLines context={card.context} />
      {card.context.suggestion && (
        // What an accept writes, shown as it will be written. It scrolls inside the card, so it can be read from the keyboard too.
        <pre
          tabIndex={0}
          aria-label={t("card.suggestedText")}
          className="max-h-64 overflow-auto rounded-lg border bg-muted/40 px-3 py-2 font-mono text-sm break-words whitespace-pre-wrap text-foreground"
        >
          {card.context.suggestion.text}
        </pre>
      )}
      {card.nextAction && <p className="text-sm text-pretty">{card.nextAction}</p>}
      {plugin && (
        <section
          aria-label={t("card.setUp", { plugin })}
          className="space-y-3 rounded-xl border bg-muted/30 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              size="sm"
              variant={setupOpen ? "outline" : "default"}
              aria-expanded={setupOpen}
              onClick={() => setSetupOpen((open) => !open)}
            >
              {setupOpen ? t("card.hideSetUp") : t("card.showSetUp")}
            </Button>
            <Link
              to="/plugins/$pluginId"
              params={{ pluginId: plugin }}
              className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {t("card.openPluginPage")}
            </Link>
          </div>
          {setupOpen && (
            <Suspense fallback={<Loading />}>
              <PluginSetup pluginId={plugin} isAdmin={isAdmin} onChanged={onChanged} />
            </Suspense>
          )}
        </section>
      )}
      {takesText && (
        <div data-catch-up-input>
          <MentionField
            bots={bots}
            value={text}
            onChange={setText}
            rows={3}
            disabled={busy}
            placeholder={t(PLACEHOLDER_KEY[card.kind] ?? "catchUp:card.write")}
            aria-label={actLabel}
            wrapperClassName="rounded-lg border bg-background px-3 py-2"
          />
        </div>
      )}
      {error && <Alert theme="danger">{error}</Alert>}
      {card.botId && card.kind !== "raising_paused" && (
        <FeedbackMarks key={card.id} cardId={card.id} initial={card.feedback ?? null} />
      )}
      <footer className="flex flex-wrap items-center justify-between gap-2">
        {card.resultLink && card.kind !== "update_available" ? (
          <Link
            to={card.resultLink as never}
            className="text-sm text-muted-foreground underline underline-offset-2"
          >
            {card.kind === "service_install" ? t("card.openPlugin") : t("card.openChat")}
          </Link>
        ) : (
          <span />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {onSkip && <SkipButton onSkip={onSkip} />}
          <Button variant="destructive" disabled={busy} data-catch-up="deny" onClick={onDeny}>
            {denyLabel}
            <Key>D</Key>
          </Button>
          <Button
            variant={act === "open_chat" || reconnect ? "default" : "success"}
            disabled={busy || missingText}
            data-catch-up="act"
            onClick={() =>
              reconnect ? onRecheck() : onAct(text.trim(), card.context.suggestion?.seen)
            }
          >
            {actLabel}
            <Key>A</Key>
          </Button>
        </div>
      </footer>
    </article>
  );
}

/**
 * Lets a touch swipe decide the card: right acts (only when one tap is enough), left denies. A mouse never drags it, and a drag that
 * starts on a control, a link or the text box is left to that control. The card snaps back; the page does the rest.
 */
export function SwipeShell({
  canAct,
  onAct,
  onDeny,
  children,
  ref,
}: {
  canAct: boolean;
  onAct: () => void;
  onDeny: () => void;
  children: ReactNode;
  /** AnimatePresence measures the card through it, to take a leaving card out of the page flow. */
  ref?: Ref<HTMLDivElement>;
}) {
  const present = useIsPresent();
  const controls = useDragControls();
  const reduce = useReducedMotion();
  return (
    <motion.div
      ref={ref}
      // A leaving card is only a picture: no clicks, no focus, nothing for a screen reader.
      inert={!present}
      variants={cardVariants(Boolean(reduce))}
      initial="enter"
      animate="shown"
      exit="exit"
      transition={CARD_TRANSITION}
      drag="x"
      dragControls={controls}
      dragListener={false}
      dragSnapToOrigin
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={reduce ? 0 : 0.25}
      className="touch-pan-y"
      onPointerDown={(e) => {
        const target = e.target as HTMLElement;
        if (e.pointerType !== "touch") return;
        if (target.closest("button, a, input, textarea, select, [contenteditable], .cm-editor"))
          return;
        controls.start(e);
      }}
      onDragEnd={(_, info) => {
        if (info.offset.x > SWIPE_PX && canAct) onAct();
        else if (info.offset.x < -SWIPE_PX) onDeny();
      }}
    >
      {children}
    </motion.div>
  );
}

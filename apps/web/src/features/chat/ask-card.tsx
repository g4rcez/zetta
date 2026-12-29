import { CheckIcon, QuestionIcon } from "@phosphor-icons/react";
import { cn } from "@zetta/ui/lib/utils";
import { answerText, pickedOptions, type AskQuestion, type AskSpec } from "@zetta/render/ask";
import { mentionsAsText } from "@zetta/core/mentions";
import { useContext, useMemo, useState } from "react";

import { BotsContext } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";

import type { Bot } from "./chat-client";
import { MentionField } from "./mention";
import { useSetupActions } from "./setup-actions";

const toggled = (picks: string[], option: string, mode: AskQuestion["mode"]) => {
  if (picks.includes(option)) return picks.filter((p) => p !== option);
  return mode === "single" ? [option] : [...picks, option];
};

/** What one question is answered with: typed words replace the pick of a single choice and join the picks of a multiple one. */
const answerOf = (q: AskQuestion, picks: string[], typed: string) => {
  const own = typed.trim();
  if (!own) return picks;
  return q.mode === "single" ? [own] : [...picks, own];
};

function AskOption({
  label,
  picked,
  disabled,
  onPick,
}: {
  label: string;
  picked: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={picked}
        disabled={disabled}
        onClick={onPick}
        className={cn(
          "flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm",
          "focus-visible:outline-2 focus-visible:outline-ring enabled:hover:bg-accent",
          picked && "border-primary bg-primary/10",
        )}
      >
        <span className="min-w-0 flex-1 break-words">{label}</span>
        {picked && <CheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />}
      </button>
    </li>
  );
}

function AskItem({
  question,
  picks,
  typed,
  open,
  bots,
  onPick,
  onType,
  onEnter,
}: {
  question: AskQuestion;
  picks: string[];
  typed: string;
  /** false once answered, or where the card cannot send: no options to press and no text box. */
  open: boolean;
  bots: Bot[];
  onPick: (option: string) => void;
  onType: (text: string) => void;
  onEnter: () => void;
}) {
  const { t } = useTranslation(["chat"]);
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 break-words text-sm font-semibold">{question.question}</legend>
      {question.options.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {question.options.map((o) => (
            <AskOption
              key={o}
              label={o}
              picked={picks.includes(o)}
              disabled={!open}
              onPick={() => onPick(o)}
            />
          ))}
        </ul>
      )}
      {open && (
        <MentionField
          aria-label={t("askCard.yourAnswer", { question: question.question })}
          value={typed}
          onChange={onType}
          bots={bots}
          placeholder={question.options.length ? t("askCard.orType") : t("askCard.type")}
          rows={1}
          maxLength={2000}
          wrapperClassName="rounded-md border bg-background focus-within:outline-2 focus-within:outline-ring"
          // Enter sends and Shift+Enter adds a line, like the chat.
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
            e.preventDefault();
            onEnter();
          }}
          className="block min-h-9 w-full bg-transparent px-2.5 py-2 text-sm leading-5 [--editor-max-height:10rem]"
        />
      )}
    </fieldset>
  );
}

/**
 * A bot's question inside its message (```zetta:ask). The answer goes out as an ordinary message of the person, which starts the
 * bot's next turn; `answer` is the person's next message, so an answered card stays closed after a reload. Outside a chat that can
 * send, the card only shows the question.
 */
export function AskCard({ data, answer }: { data: AskSpec; answer?: string | undefined }) {
  const { t } = useTranslation(["chat"]);
  const actions = useSetupActions();
  const byId = useContext(BotsContext);
  const bots = useMemo(() => [...byId.values()] as Bot[], [byId]);
  const [picks, setPicks] = useState<string[][]>(() => data.questions.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => data.questions.map(() => ""));
  const [sent, setSent] = useState<string>();
  const reply = answer ?? sent;
  const open = reply === undefined && actions !== null;
  const only = data.questions.length === 1 ? data.questions[0]! : undefined;
  // One choice to make: the click on it is the answer.
  const instant = only?.mode === "single" && only.options.length > 0;
  const answers = data.questions.map((q, i) => answerOf(q, picks[i]!, typed[i]!));
  const ready = answers.every((a) => a.length > 0);

  const send = (values: string[][]) => {
    if (!open || values.some((a) => !a.length)) return;
    const text = answerText(data, values);
    setSent(text);
    actions.say(text);
  };
  const setAt = <T,>(list: T[], index: number, value: T) =>
    list.map((x, i) => (i === index ? value : x));
  const pick = (index: number, option: string) => {
    if (instant) {
      setPicks([[option]]);
      send([[option]]);
      return;
    }
    const q = data.questions[index]!;
    setPicks((p) => setAt(p, index, toggled(p[index]!, option, q.mode)));
    if (q.mode === "single") setTyped((typed) => setAt(typed, index, ""));
  };

  return (
    <section
      aria-label={t("askCard.label")}
      className="flex w-full max-w-md items-start gap-2 rounded-lg border bg-card p-3"
    >
      <QuestionIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {data.questions.map((q, i) => (
          <AskItem
            key={i}
            question={q}
            picks={reply === undefined ? picks[i]! : [...pickedOptions(data, i, reply)]}
            typed={typed[i]!}
            open={open}
            bots={bots}
            onPick={(option) => pick(i, option)}
            onType={(value) => setTyped((typed) => setAt(typed, i, value))}
            onEnter={() => send(answers)}
          />
        ))}
        {reply !== undefined ? (
          <p
            role="status"
            // Only an answer sent just now: an answered card read again from history appears at once.
            className={`line-clamp-3 break-words text-xs text-muted-foreground ${sent === undefined ? "" : "enter-rise"}`}
          >
            {t("askCard.answered", { answer: mentionsAsText(reply) })}
          </p>
        ) : (
          open &&
          (!instant || typed[0]!.trim()) && (
            <Button
              size="sm"
              className="self-start"
              disabled={!ready}
              onClick={() => send(answers)}
            >
              {t("askCard.send")}
            </Button>
          )
        )}
      </div>
    </section>
  );
}

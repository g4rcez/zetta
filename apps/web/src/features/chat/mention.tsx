import { ChatsIcon, UsersIcon } from "@phosphor-icons/react";
import { cn } from "@zetta/ui/lib/utils";
import type { EditorView } from "@codemirror/view";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { legacyMentions, mentionIds, mentionToken, parseMentions } from "@zetta/core/mentions";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { BotAvatar } from "@/components/bot-avatar";
import { BotStatusDot } from "@/components/bot-status";
import {
  Editor,
  EditorField,
  type EditorFieldProps,
  type EditorProps,
} from "@/components/editor/editor";
import { CaretPopup } from "@/components/editor/caret-popup";
import { mentionChips, refreshMentionChips } from "@/components/editor/mention-chips";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { shownBotRole } from "@/lib/bot-role";

import { discussionsQueries } from "../discussions/discussions-api";
import { teamsQueries } from "../teams/teams-api";
import type { Bot } from "./chat-client";
import { matchTrigger } from "./triggers";
import { botQueries, useBotsById } from "./use-bots";

/** The word that follows `@` for a bot: its name without spaces. Only the picker's hint and a hand-typed `@Name` use it; the text names a bot by id. */
export const mentionKey = (name: string) => name.replace(/\s+/g, "");

/**
 * The bots that `text` tags, in the order of `bots`: by the id in a mention token (`[@Dev](bot:<id>)`), so a rename keeps working,
 * or by a hand-typed `@Name` (the server turns it into a token when it stores the text).
 */
export function mentionedBots(text: string, bots: Bot[]): Bot[] {
  const ids = new Set(mentionIds(text, "bot"));
  const keys = new Set(
    legacyMentions(text)
      .filter((m) => m.sigil === "@")
      .map((m) => m.key),
  );
  return bots.filter((b) => ids.has(b.id) || keys.has(mentionKey(b.name).toLowerCase()));
}

/** `text` with every tag of `bot` removed, token or hand-typed `@Name`. */
export function withoutMention(text: string, bot: Bot): string {
  const key = mentionKey(bot.name).toLowerCase();
  const found = [
    ...parseMentions(text).filter((m) => m.kind === "bot" && m.id === bot.id),
    ...legacyMentions(text).filter((m) => m.sigil === "@" && m.key === key),
  ].sort((a, b) => b.index - a.index);
  return found
    .reduce((out, m) => out.slice(0, m.index) + out.slice(m.index + m.length), text)
    .replace(/ {2,}/g, " ")
    .trim();
}

/** `text` with the mention token of `bot` added at the end, unless the bot is already tagged. */
export function withMention(text: string, bot: Bot): string {
  if (mentionedBots(text, [bot]).length) return text;
  const pad = text && !/\s$/.test(text) ? " " : "";
  return `${text}${pad}${mentionToken("bot", bot.id, bot.name)} `;
}

/** What `#` offers: a team or a room, shown by its name. */
type Tag = { id: string; name: string; kind: "team" | "room" };

const isTag = (x: Bot | Tag): x is Tag => x.kind === "team" || x.kind === "room";

type State = {
  char: "@" | "#";
  query: string;
  at: number;
  index: number;
};

const NO_BOTS: Bot[] = [];

/** `all`: `@` asks the server for every bot that matches. `given`: only `bots` can be tagged (the members of a room). */
export type MentionScope = "all" | "given";

/**
 * The `@bot` and `#team`/`#room` picker of a text box: finds the `@word` or `#word` before the caret, lists the matching bots, teams or rooms, and writes the choice into the text.
 * The chat composer and the new-room form share it, so `@` and `#` behave the same everywhere.
 *
 * `bots` is what the screen already holds: their names draw the chips at once, and they are offered while the server's answer is on its
 * way. No screen holds every bot, so the server finds the rest.
 */
export function useMention({
  bots = NO_BOTS,
  scope = "all",
  viewRef,
  onError,
}: {
  bots?: Bot[] | undefined;
  scope?: MentionScope | undefined;
  viewRef: RefObject<EditorView | null>;
  onError?: (e: unknown) => void;
}) {
  const [state, setState] = useState<State>();
  // Bots are searched by what follows `@`.
  const handle = state?.char === "@" && scope === "all" ? state.query : undefined;
  const search = useInfiniteQuery({
    ...botQueries.list({ q: handle || undefined, search: "handle", setup: "ready" }),
    enabled: handle !== undefined,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const matched = useMemo(
    () => (handle === undefined ? [] : flatItems(search.data)),
    [handle, search.data],
  );
  // Tokens already in the text may name bots this screen does not hold: those are read by id, for their chips.
  const [unnamed, setUnnamed] = useState<readonly string[]>([]);
  const looked = useBotsById(unnamed);
  const missed = useRef(new Set<string>());
  // Teams come a page at a time: the server finds the ones that match what follows `#`.
  const teamSearch = state?.char === "#" ? state.query : undefined;
  const found = useInfiniteQuery({
    ...teamsQueries.list({ q: teamSearch }),
    enabled: teamSearch !== undefined,
    placeholderData: keepPreviousData,
  });
  // And rooms the same way.
  const foundRooms = useInfiniteQuery({
    ...discussionsQueries.list({ kind: "room", q: teamSearch || undefined }),
    enabled: teamSearch !== undefined,
    placeholderData: keepPreviousData,
  });
  const failed = found.error ?? foundRooms.error;
  useEffect(() => {
    if (failed) onError?.(failed);
  }, [failed]);
  const tags = useMemo<Tag[]>(
    () => [
      ...flatItems(found.data).map((t) => ({ id: t.id, name: t.name, kind: "team" as const })),
      ...flatItems(foundRooms.data).map((d) => ({
        id: d.id,
        name: d.title,
        kind: "room" as const,
      })),
    ],
    [found.data, foundRooms.data],
  );
  // A team picked earlier may not be in the search on screen: its name is kept.
  const seen = useRef(new Map<string, string>());
  for (const tag of tags) seen.current.set(tag.id, tag.name);
  for (const b of matched) seen.current.set(b.id, b.name);
  // Mention tokens in the text are drawn as chips with the current name of the bot, team or room.
  const names = useRef(new Map<string, string>());
  names.current = new Map([
    ...seen.current,
    ...looked.bots.map((b) => [b.id, b.name] as const),
    ...bots.map((b) => [b.id, b.name] as const),
  ]);
  const extensions = useMemo(
    () =>
      mentionChips((id) => {
        const name = names.current.get(id);
        if (name === undefined && !missed.current.has(id)) {
          missed.current.add(id);
          // The chips are drawn inside the editor's own update: ask afterwards.
          queueMicrotask(() => setUnnamed([...missed.current]));
        }
        return name;
      }),
    [],
  );
  useEffect(() => {
    viewRef.current?.dispatch({ effects: refreshMentionChips.of(null) });
  }, [bots, tags, looked.bots, viewRef]);
  const startsWith = (name: string) =>
    mentionKey(name).toLowerCase().startsWith(state!.query.toLowerCase());
  const botCandidates =
    state?.char === "@"
      ? [...new Map([...matched, ...bots].map((b) => [b.id, b])).values()].filter(
          (b) => b.onboarded && startsWith(b.name),
        )
      : [];
  const tagCandidates = state?.char === "#" ? tags.filter((t) => startsWith(t.name)) : [];
  const candidates: (Bot | Tag)[] = [...botCandidates, ...tagCandidates].slice(0, 6);
  const close = () => setState(undefined);
  const track = (text: string, caret: number) => {
    const bot = matchTrigger(text, caret, "@"),
      team = bot ? undefined : matchTrigger(text, caret, "#");
    const m = bot ? { ...bot, char: "@" as const } : team && { ...team, char: "#" as const };
    setState(m ? { ...m, index: 0 } : undefined);
  };
  function pick(b: Bot | Tag) {
    const view = viewRef.current;
    if (!state || !view) return;
    const end = state.at + 1 + state.query.length,
      insert = `${mentionToken(isTag(b) ? b.kind : "bot", b.id, b.name)} `;
    view.dispatch({
      changes: { from: state.at, to: end, insert },
      selection: { anchor: state.at + insert.length },
    });
    view.focus();
    setState(undefined);
  }
  /** Handles the arrows, Enter, Tab and Escape while the list is open. Returns true when it took the key. */
  function onKeyDown(e: KeyboardEvent): boolean {
    if (!state || !candidates.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      setState({ ...state, index: (state.index + d + candidates.length) % candidates.length });
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(candidates[state.index]!);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setState(undefined);
      return true;
    }
    return false;
  }
  return { track, close, onKeyDown, extensions, state, candidates, pick, viewRef };
}

type Mention = ReturnType<typeof useMention>;

/** The open picker of `useMention`, at the `@` or `#` in the text. `placement` is the side tried first. */
export function MentionPopup({
  mention: { state, candidates, pick, viewRef },
  placement,
}: {
  mention: Pick<Mention, "state" | "candidates" | "pick"> & Partial<Pick<Mention, "viewRef">>;
  placement: "above" | "below";
}) {
  const { t } = useTranslation(["chat"]);
  return state && candidates.length > 0 ? (
    <CaretPopup viewRef={viewRef} at={state.at} side={placement}>
      <ul
        role="listbox"
        aria-label={state.char === "@" ? t("composer.mentionBot") : t("mention.teamOrRoom")}
        className="p-1"
      >
        <li className="px-2 py-1 text-xs font-medium text-muted-foreground" role="presentation">
          {state.char === "@" ? t("mention.bots") : t("mention.teamsAndRooms")}
        </li>
        {candidates.map((b, i) => (
          <li
            key={`${isTag(b) ? b.kind : "bot"}-${b.id}`}
            role="option"
            aria-selected={i === state.index}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(b);
            }}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
              i === state.index ? "bg-accent text-accent-foreground" : "hover:bg-muted",
            )}
          >
            {isTag(b) ? (
              b.kind === "team" ? (
                <UsersIcon className="size-5 shrink-0 text-muted-foreground" />
              ) : (
                <ChatsIcon className="size-5 shrink-0 text-muted-foreground" />
              )
            ) : (
              <BotAvatar
                bot={b}
                size={20}
                square
                badge={<BotStatusDot botId={b.id} className="size-2 border-popover" />}
              />
            )}
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className="font-medium">{b.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {state.char}
                  {mentionKey(b.name)}
                </span>
              </span>
              {!isTag(b) && (
                <span className="block truncate text-xs text-muted-foreground">
                  {shownBotRole(b)}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </CaretPopup>
  ) : null;
}

type MentionProps = {
  /** Bots the screen already holds (see `useMention`); the picker finds the others itself. */
  bots?: Bot[] | undefined;
  scope?: MentionScope | undefined;
  onKeyDown?: ((e: KeyboardEvent) => void) | undefined;
  onBlur?: (() => void) | undefined;
};

/**
 * A form text box where typing `@` offers the bots and `#` the teams and rooms, like the chat message box.
 * Controlled with `value` and `onChange`, or uncontrolled in a `<form>` with `name` and `defaultValue` (the form reads it as before).
 */
export function MentionTextarea({
  bots,
  scope,
  className,
  onKeyDown,
  onBlur,
  ...rest
}: Omit<EditorFieldProps, "viewRef" | "onSelect" | "onBlur" | "onKeyDown"> & MentionProps) {
  const viewRef = useRef<EditorView | null>(null);
  const mention = useMention({ bots, scope, viewRef });
  return (
    <div className={cn("relative", className)}>
      <EditorField
        {...rest}
        viewRef={viewRef}
        extensions={mention.extensions}
        onSelect={mention.track}
        // While the list is open it owns the arrows, Enter, Tab and Escape.
        onKeyDown={(e) => {
          if (!mention.onKeyDown(e)) onKeyDown?.(e);
        }}
        onBlur={() => {
          mention.close();
          onBlur?.();
        }}
      />
      <MentionPopup mention={mention} placement="below" />
    </div>
  );
}

/**
 * The chat's text box and nothing else: the editor where `@` offers the bots and `#` the teams and rooms. Style it with
 * `className` (the editor) and `wrapperClassName` (the box around it and its list); the caller adds its own button and shortcuts.
 */
export function MentionField({
  bots,
  scope,
  wrapperClassName,
  onKeyDown,
  onBlur,
  ...rest
}: Omit<EditorProps, "viewRef" | "onSelect" | "onBlur" | "onKeyDown"> &
  MentionProps & { wrapperClassName?: string }) {
  const viewRef = useRef<EditorView | null>(null);
  const mention = useMention({ bots, scope, viewRef });
  return (
    <div className={cn("relative", wrapperClassName)}>
      <Editor
        {...rest}
        viewRef={viewRef}
        extensions={mention.extensions}
        onSelect={mention.track}
        // While the list is open it owns the arrows, Enter, Tab and Escape.
        onKeyDown={(e) => {
          if (!mention.onKeyDown(e)) onKeyDown?.(e);
        }}
        onBlur={() => {
          mention.close();
          onBlur?.();
        }}
      />
      <MentionPopup mention={mention} placement="below" />
    </div>
  );
}

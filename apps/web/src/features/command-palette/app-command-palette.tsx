import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CommandPalette, type CommandItemTypes } from "@g4rcez/components";
import {
  PulseIcon,
  CameraIcon,
  KeyIcon,
  ChatIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  ScalesIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  SunIcon,
  SunDimIcon,
  FlowArrowIcon,
  PauseIcon,
  GearSixIcon,
  MicrophoneIcon,
  PhoneIcon,
  PlayIcon,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";

import { BotAvatar } from "@/components/bot-avatar";
import { appLinks } from "@/components/app-links";
import { useTheme } from "@/components/theme-provider";
import { useToggleAgents } from "@/features/agents/pause-agents";
import { usePreferences } from "@/features/preferences/preferences";
import { useIsAdmin } from "@/features/updates/updates-api";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import type { Theme } from "@/features/preferences/theme";

import type { Bot } from "../chat/chat-client";
import { chatQueries } from "../chat/chat-queries";
import { botQueries, useBots, useBotsById, useChief } from "../chat/use-bots";
import {
  hitTarget,
  KIND_KEY,
  plainSnippet,
  searchQueries,
  type SearchHit,
} from "../search/search-api";
import { useDebounced } from "../search/use-debounced";
import { isRailTab, studioTabs, type StudioTab } from "../studio/studio-tabs";

/**
 * Global ⌘K / Ctrl+K palette for the signed-in shell. Every `shortcut` below is also a global hotkey (the library registers them),
 * skipped while typing in an input or textarea. Hotkeys use Alt: ⌘/Ctrl+digit and most ⌘ letters belong to the browser, and
 * Alt+e/i/n/u are dead keys on macOS (they never reach the page as a letter), so those stay unbound.
 */
type Action = Extract<CommandItemTypes, { type: "shortcut" }>["action"];

const NO_HITS: SearchHit[] = [];
const RECENT = 8; // conversations listed before typing; searching looks through all of them
const RECENT_CHATS = { kind: "chat", sort: "recent" } as const;
const isMac = () => /Mac|iPod|iPhone|iPad/.test(navigator.userAgent);
function PaletteIcon({ icon: Icon }: { icon: PhosphorIcon }) {
  return <Icon className="size-4" aria-hidden="true" />;
}

const STUDIO_ICONS: Partial<Record<StudioTab, PhosphorIcon>> = {
  workflows: FlowArrowIcon,
  decisions: ScalesIcon,
  accounts: KeyIcon,
  snapshots: CameraIcon,
  phone: PhoneIcon,
  voice: MicrophoneIcon,
  settings: GearSixIcon,
  activity: PulseIcon,
};

export function AppCommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation(["commandPalette", "shell", "search"]);
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { set: setPreferences } = usePreferences();
  const admin = useIsAdmin();
  const { paused, toggle: toggleAgents } = useToggleAgents();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const searching = text.trim() !== "";

  // Server search over everything the user owns, once they stop typing. The old results stay until the new ones come.
  const q = useDebounced(text.trim(), 250);
  const searchOn = open && q.length >= 2;
  const found = useQuery({
    ...searchQueries.hits(q, 12),
    enabled: searchOn,
    placeholderData: keepPreviousData,
  });
  const hits = searchOn ? (found.data ?? NO_HITS) : NO_HITS;

  // The library's own Mod+K binding ignores inputs and textareas; this one also works from the chat composer and closes the palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() !== "k" ||
        e.altKey ||
        e.shiftKey ||
        !(isMac() ? e.metaKey : e.ctrlKey)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      onOpenChange(!open);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, onOpenChange]);

  // Bots and conversations load once up front (so per-bot hotkeys work before the first open) and load again on every open
  // when they are older than the query's stale time; the previous list stays visible meanwhile.
  // The chief, the first page of bots, and what the server finds for the typed words: no list holds every bot.
  const { chief } = useChief();
  const firstBots = useBots();
  const matchedBots = useBots(undefined, q ? { q, search: "card" } : undefined, {
    enabled: open && q !== "",
  });
  const chatsQuery = useInfiniteQuery(chatQueries.conversations(RECENT_CHATS));
  const botChatsQuery = useQuery(chatQueries.botChats());
  useEffect(() => {
    if (!open) return;
    void qc.prefetchInfiniteQuery(botQueries.list());
    void qc.prefetchInfiniteQuery(chatQueries.conversations(RECENT_CHATS));
    void qc.prefetchQuery(chatQueries.botChats());
  }, [open, qc]);
  // Only the first page of the latest chats is held: typing also asks the server for the older ones whose title matches.
  const matches = useInfiniteQuery({
    ...chatQueries.conversations({ ...RECENT_CHATS, q: q || undefined }),
    enabled: open && searching && q !== "",
    placeholderData: keepPreviousData,
  });
  const botChats = botChatsQuery.data;
  const recentRows = chatsQuery.data;
  const matchRows = open && searching && q ? matches.data : undefined;
  // What the server matched for exactly what is typed: it may have matched a role or a description the palette does not filter on.
  const matched = q && q === text.trim() && !matchedBots.stale ? matchedBots.bots : undefined;
  const botRows = useMemo(
    () => [
      ...new Map(
        [...(chief ? [chief] : []), ...firstBots.bots, ...(matched ?? [])].map((b) => [b.id, b]),
      ).values(),
    ],
    [chief, firstBots.bots, matched],
  );
  // The bots of the chats listed, so a chat is also found by its bot's name.
  const chatBots = useBotsById(
    open ? [...flatItems(recentRows), ...flatItems(matchRows)].map((c) => c.botId) : [],
  ).bots;

  const commands = useMemo((): CommandItemTypes[] => {
    const go =
      (to: () => Promise<void>): Action =>
      ({ setOpen }) => {
        setOpen(false);
        void to();
      };
    const bots = [...botRows].sort(
      (a, b) => Number(b.kind === "chief") - Number(a.kind === "chief"),
    );
    const serverMatched = new Set(matched?.map((b) => b.id));
    const recent = flatItems(recentRows);
    const seen = new Set(recent.map((c) => c.id));
    const chats = searching
      ? [...recent, ...flatItems(matchRows).filter((c) => !seen.has(c.id))]
      : recent.slice(0, RECENT);
    const botName = new Map([...bots, ...chatBots].map((b) => [b.id, b.name]));
    // The bot's latest conversation, or an empty draft when it has none.
    const openBot = (bot: Bot): Action => {
      const latest = botChats?.[bot.id]?.newest;
      return latest
        ? go(() => navigate({ to: "/chat/{-$chatId}", params: { chatId: latest.id }, search: {} }))
        : go(() =>
            navigate({
              to: "/chat/{-$chatId}",
              params: { chatId: "new" },
              search: { bot: bot.id },
            }),
          );
    };
    const theme =
      (value: Theme): Action =>
      ({ setOpen }) => {
        setOpen(false);
        setPreferences({ theme: value });
      };

    const q = text.trim();
    // The words a command is also found by, besides its title: one message per command, split on spaces.
    const words = (
      id:
        | "goTo"
        | "agents"
        | "newChat"
        | "newBot"
        | "conversation"
        | "toggleTheme"
        | "theme"
        | "systemTheme",
    ) => t(`keywords.${id}`).split(" ");
    const found: CommandItemTypes[] = hits.map((h) => ({
      type: "shortcut",
      title: `${t(KIND_KEY[h.kind])} · ${h.kind === "message" ? plainSnippet(h.snippet).slice(0, 80) : h.title}`,
      // The library filters by title and hint; the server already matched, so the typed text keeps the hit visible.
      hint: [q],
      Icon: (
        <PaletteIcon
          icon={h.kind === "message" || h.kind === "conversation" ? ChatIcon : MagnifyingGlassIcon}
        />
      ),
      action: go(() => {
        const target = hitTarget(h);
        return navigate({
          to: target.to,
          params: target.params as never,
          search: (target.search ?? {}) as never,
        } as never);
      }),
    }));
    return [
      ...(found.length > 0
        ? [
            { type: "group" as const, title: t("groups.results"), items: found },
            {
              type: "group" as const,
              title: t("groups.search"),
              items: [
                {
                  type: "shortcut" as const,
                  title: t("commands.seeAll", { query: q }),
                  hint: [q],
                  Icon: <PaletteIcon icon={MagnifyingGlassIcon} />,
                  action: go(() => navigate({ to: "/search", search: { q } })),
                },
              ],
            },
          ]
        : []),
      {
        type: "group",
        title: t("groups.goTo"),
        // The Server page is for whoever runs the server; it is last, so the other shortcuts keep their numbers.
        items: appLinks
          .filter((link) => admin || !("adminOnly" in link))
          .map((link, i) => ({
            type: "shortcut",
            title: t(link.labelKey),
            hint: words("goTo"),
            shortcut: `Alt + ${i + 1}`,
            Icon: <PaletteIcon icon={link.icon} />,
            action: go(() =>
              navigate({
                to: link.to as string,
                params: ("params" in link ? link.params : undefined) as never,
              }),
            ),
          })),
      },
      {
        type: "group",
        title: t("groups.agents"),
        items: [
          {
            type: "shortcut",
            title: paused ? t("shell:agents.resume") : t("shell:agents.pause"),
            hint: words("agents"),
            Icon: <PaletteIcon icon={paused ? PlayIcon : PauseIcon} />,
            action: ({ setOpen }) => {
              setOpen(false);
              void toggleAgents();
            },
          },
        ],
      },
      {
        type: "group",
        title: t("groups.studio"),
        items: studioTabs
          .filter((tab) => !isRailTab(tab.slug))
          .map((tab) => ({
            type: "shortcut",
            title: tab.label,
            hint: ["studio", tab.slug],
            Icon: <PaletteIcon icon={STUDIO_ICONS[tab.slug] ?? MonitorIcon} />,
            action: go(() => navigate({ to: "/studio/$tab", params: { tab: tab.slug } })),
          })),
      },
      {
        type: "group",
        title: t("groups.create"),
        items: [
          // An empty draft per bot; the chief's keeps the Alt+C hotkey.
          ...bots.map((bot): CommandItemTypes => ({
            type: "shortcut",
            title: t("commands.newChatWith", { name: bot.name }),
            hint: [...words("newChat"), bot.kind],
            ...(bot.kind === "chief" ? { shortcut: "Alt + c" } : {}),
            Icon: <PaletteIcon icon={NotePencilIcon} />,
            action: go(() =>
              navigate({
                to: "/chat/{-$chatId}",
                params: { chatId: "new" },
                search: { bot: bot.id },
              }),
            ),
          })),
          {
            type: "shortcut",
            title: t("commands.newBot"),
            hint: words("newBot"),
            shortcut: "Alt + b",
            Icon: <PaletteIcon icon={PlusIcon} />,
            action: go(() => navigate({ to: "/bots/new" })),
          },
        ],
      },
      ...(bots.length > 0
        ? [
            {
              type: "group" as const,
              title: t("groups.bots"),
              items: bots.map((bot): CommandItemTypes => ({
                type: "shortcut",
                title: t("commands.chatWith", { name: bot.name }),
                hint: ["bot", bot.kind, bot.description, ...(serverMatched.has(bot.id) ? [q] : [])],
                Icon: <BotAvatar bot={bot} size={16} />,
                action: openBot(bot),
              })),
            },
          ]
        : []),
      ...(chats.length > 0
        ? [
            {
              type: "group" as const,
              title: t("groups.recent"),
              items: chats.map((c): CommandItemTypes => ({
                type: "shortcut",
                title: c.title || t("commands.untitled"),
                hint: [...words("conversation"), botName.get(c.botId) ?? ""],
                Icon: <PaletteIcon icon={ChatIcon} />,
                action: go(() =>
                  navigate({ to: "/chat/{-$chatId}", params: { chatId: c.id }, search: {} }),
                ),
              })),
            },
          ]
        : []),
      {
        type: "group",
        title: t("groups.appearance"),
        items: [
          {
            type: "shortcut",
            title: t("commands.toggleTheme"),
            hint: words("toggleTheme"),
            shortcut: "Alt + t",
            Icon: <PaletteIcon icon={SunDimIcon} />,
            action: theme(resolvedTheme === "dark" ? "light" : "dark"),
          },
          {
            type: "shortcut",
            title: t("commands.lightTheme"),
            hint: words("theme"),
            Icon: <PaletteIcon icon={SunIcon} />,
            action: theme("light"),
          },
          {
            type: "shortcut",
            title: t("commands.darkTheme"),
            hint: words("theme"),
            Icon: <PaletteIcon icon={MoonIcon} />,
            action: theme("dark"),
          },
          {
            type: "shortcut",
            title: t("commands.systemTheme"),
            hint: words("systemTheme"),
            Icon: <PaletteIcon icon={MonitorIcon} />,
            action: theme("system"),
          },
        ],
      },
    ];
  }, [
    botRows,
    matched,
    chatBots,
    botChats,
    recentRows,
    matchRows,
    searching,
    text,
    hits,
    navigate,
    resolvedTheme,
    setPreferences,
    paused,
    toggleAgents,
    admin,
    t,
  ]);

  return (
    <CommandPalette
      open={open}
      loading={open && ((!firstBots.listed && !firstBots.error) || chatsQuery.isPending)}
      commands={commands}
      onChangeVisibility={onOpenChange}
      onChangeText={setText}
      emptyMessage={t("empty")}
    />
  );
}

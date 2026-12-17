import { ArrowLeftIcon } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { thinkingFor } from "@zetta/harness/models";
import { toast } from "@/lib/notify";

import { BOT_ROLE_MAX } from "@zetta/core/bot-role";
import { AdvancedSection } from "@/components/advanced-section";
import { BotAvatar } from "@/components/bot-avatar";
import { Button, Input, Modal, Select } from "@/components/ui";
import { Trans, t, useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { useNavMode } from "../preferences/preferences";
import { Empty, Loading, Panel } from "../shared/ui";
import {
  DEFAULT_CHOICE,
  OutputStylePicker,
  type StyleChoice,
} from "../output-styles/output-style-picker";

import { BotAvatarPicker } from "./bot-avatar-picker";
import { BotAccounts } from "./bot-accounts";
import { BotApprovalRules } from "./bot-approval-rules";
import { BotBudget } from "./bot-budget";
import { BotSharingPanel } from "../bot-sharing/bot-sharing-panel";
import { BotPlacementPanel } from "../devices/bot-placement-panel";
import { BotRoutines } from "./bot-routines";
import { BotOriginSection } from "../bots/bot-origin";
import { BotDecision } from "./bot-decision";
import { BotHooks } from "./bot-hooks";
import { ChatMemoryForm } from "./chat-memory-form";
import { isAllowedModel, modelOptions } from "./bot-presets";
import { registeredBotSections } from "./bot-sections";
import "../claude/register"; // per-bot Claude Code permissions, skills and sub-agents
import "../code/register";
import "../computer/register";
import "../discussions/register";
import "../inbound/register";
import "../mail/register"; // the bot's own e-mail address
import "../voice/register"; // the voice of the Listen button
import "../phone/register"; // the bot's phone number
import "../plugins/register";
import "../bot-quality/register"; // history, saved tests and the numbers of a bot
import "../learning/register"; // what the bot learned from you: its lessons
import "../brief/register"; // what is worth raising with you, from your marks on its cards
import "../bot-stats/register"; // routines, calls, messages, tasks and a chart of a bot
import "../org/register"; // the seats a bot holds in the company chart
import "../teams/register"; // the teams a bot belongs to and leads
import {
  chatClient,
  errorMessage,
  type Bot,
  type BotAvatarValue,
  type BotPatch,
  type Folder,
} from "./chat-client";
import { changeBot, removeBot } from "./bot-cache";
import { MentionTextarea } from "./mention";
import { useSidebarData } from "./sidebar-data";
import { useBot, useBots } from "./use-bots";
import { BotEngineChoice } from "../engine-accounts/bot-engine-choice";
import { engineAccountsQueries } from "../engine-accounts/engine-accounts-api";
import { useEngineChoices } from "../engine-accounts/engine-choices";
import { EnginePicker } from "../engine-accounts/engine-picker";
import { AguiAgentSelect } from "../engine-accounts/agui-agents";
import { ENGINE_DEFAULT, thinkingOptions } from "../engine-accounts/thinking";
import { claudeApi, claudeQueries } from "../claude/claude-api";

const UNGROUPED = "__ungrouped";

type Common = {
  bot: Bot;
  bots: Bot[];
  spaces: Folder[];
  onBotChange: (b: Bot) => void;
  notify: (m: string) => void;
};

/** Saves a subset of fields; each section owns its own form, so saving one never touches another section's draft. */
function useSave(bot: Bot, onBotChange: (b: Bot) => void, notify: (m: string) => void) {
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  /** `after` runs once the bot is saved, for a setting kept apart from it; its failure is shown like the bot's. */
  async function save(patch: BotPatch, after?: () => Promise<unknown>) {
    setError(undefined);
    setSaving(true);
    try {
      const saved = await chatClient.updateBot(bot.id, bot.version, patch);
      onBotChange(saved);
      await after?.();
      notify(t("chat:settings.saved"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return { error, setError, saving, save };
}

const saveRow = "flex flex-wrap items-center justify-end gap-3 border-t pt-4";
const Failure = ({ error }: { error?: string | undefined }) =>
  error ? (
    <p role="alert" className="mr-auto text-xs text-destructive">
      {error}
    </p>
  ) : null;

export function GeneralForm({ bot, spaces, onBotChange, notify }: Common) {
  const { t } = useTranslation(["chat"]);
  const { error, setError, saving, save } = useSave(bot, onBotChange, notify);
  const [harness, setHarness] = useState(bot.harness);
  const [model, setModel] = useState(bot.model ?? "");
  const [fallback, setFallback] = useState(bot.fallbackHarness ?? "");
  const [fallbackModel, setFallbackModel] = useState(bot.fallbackModel ?? "");
  useEffect(() => {
    setHarness(bot.harness);
    setModel(bot.model ?? "");
    setFallback(bot.fallbackHarness ?? "");
    setFallbackModel(bot.fallbackModel ?? "");
  }, [bot.id, bot.version]);
  // The thinking level is kept with the engine settings, not on the bot: read it, and write it only when it was changed here.
  const queryClient = useQueryClient();
  const settings = useQuery(claudeQueries.settings(bot.id));
  const [picked, setPicked] = useState<string>();
  const storedThinking = settings.data?.config.effort;
  const savedThinking = thinkingFor(harness, storedThinking) ?? "";
  const thinking = picked === undefined ? savedThinking : (thinkingFor(harness, picked) ?? "");
  const levels = thinkingOptions(harness);
  useEffect(() => setPicked(undefined), [bot.id, bot.version]);
  const engines = useEngineChoices([bot.harness, harness, bot.fallbackHarness ?? "", fallback]);
  async function saveThinking() {
    const current = await claudeApi.get(bot.id);
    await claudeApi.save(bot.id, { ...current.config, effort: thinking || null });
    await queryClient.invalidateQueries({ queryKey: claudeQueries.settings(bot.id).queryKey });
  }
  // A bot with no AI (decision) or no provider (fixture) has no limit to run into.
  const canFallBack = harness !== "fixture" && harness !== "decision";
  // A fallback is a CLI engine: a remote agent is never one.
  const fallbackChoices = engines.filter(
    (o) =>
      o.value !== "fixture" && o.value !== "decision" && o.value !== "ag-ui" && o.value !== harness,
  );
  const fallbackModels = modelOptions(
    fallback,
    bot.fallbackHarness === fallback ? bot.fallbackModel : null,
  );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const changed = picked !== undefined && settings.data && thinking !== savedThinking;
    const patch = {
      name: String(data.get("name") ?? "").trim() || bot.name,
      role: String(data.get("role") ?? "").trim(),
      description: String(data.get("description") ?? ""),
      harness: String(data.get("harness") ?? "fixture"),
      model: String(data.get("model") ?? "").trim() || null,
      fallbackHarness: canFallBack ? String(data.get("fallbackHarness") ?? "") || null : null,
      fallbackModel: canFallBack ? String(data.get("fallbackModel") ?? "").trim() || null : null,
    };
    void save(patch, async () => {
      if (changed) await saveThinking();
      // The account section below offers the accounts of the bot's engine: it is read again once the engine may have changed.
      await queryClient.invalidateQueries({
        queryKey: engineAccountsQueries.choice(bot.id).queryKey,
      });
    });
  }
  return (
    <div className="space-y-5">
      <form
        key={`${bot.id}-${bot.version}`}
        onSubmit={submit}
        className="grid gap-4 md:grid-cols-2"
      >
        <Input
          title={t("settings.general.name")}
          name="name"
          defaultValue={bot.name}
          maxLength={80}
          required
        />
        <div className="space-y-1">
          <Input
            title={t("settings.general.role")}
            name="role"
            required={false}
            defaultValue={bot.role ?? ""}
            maxLength={BOT_ROLE_MAX}
            placeholder={shownBotRole(bot)}
          />
          <p className="text-xs text-pretty text-muted-foreground">
            {t("settings.general.roleHelp")}
          </p>
        </div>
        <Input
          title={t("settings.general.description")}
          container="md:col-span-2"
          name="description"
          defaultValue={bot.description}
          maxLength={2048}
          placeholder={t("settings.general.descriptionPlaceholder")}
        />
        {harness === "decision" && (
          <p className="text-xs text-muted-foreground md:col-span-2">
            {t("settings.general.noAi")}
          </p>
        )}
        <AdvancedSection className="md:col-span-2">
          <div className="grid gap-4 md:grid-cols-2">
            <EnginePicker
              title={t("settings.general.harness")}
              name="harness"
              className="md:col-span-2"
              value={harness}
              choices={engines}
              onPick={(next) => {
                setHarness(next);
                if (!isAllowedModel(next, model)) setModel("");
                if (next === fallback) {
                  setFallback("");
                  setFallbackModel("");
                }
              }}
            />
            <p className="-mt-2 text-xs text-muted-foreground md:col-span-2">
              <Trans
                t={t}
                i18nKey="settings.general.enginesListed"
                components={{
                  add: (
                    <Link
                      to="/studio/$tab"
                      params={{ tab: "accounts" }}
                      className="underline underline-offset-2"
                    />
                  ),
                }}
              />
            </p>
            {harness === "ag-ui" ? (
              <AguiAgentSelect
                container="md:col-span-2"
                name="model"
                value={model}
                onChange={setModel}
              />
            ) : (
              harness !== "fixture" && (
                <Select
                  title={t("settings.general.model")}
                  container="md:col-span-2"
                  required={false}
                  name="model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  options={modelOptions(harness, bot.harness === harness ? bot.model : null)}
                />
              )
            )}
            {levels.length > 0 && (
              <div className="space-y-1 md:col-span-2">
                <Select
                  title={t("settings.general.thinking")}
                  required={false}
                  name="thinking"
                  disabled={!settings.data}
                  value={thinking || ENGINE_DEFAULT}
                  onChange={(e) => setPicked(e.target.value)}
                  options={levels}
                />
                <p className="text-xs text-pretty text-muted-foreground">
                  {t("settings.general.thinkingHelp")}
                </p>
              </div>
            )}
            {canFallBack && (
              <>
                <EnginePicker
                  title={t("settings.general.fallback")}
                  name="fallbackHarness"
                  className="md:col-span-2"
                  value={fallback}
                  choices={[
                    { value: "", label: t("settings.general.noFallback") },
                    ...fallbackChoices,
                  ]}
                  onPick={(next) => {
                    setFallback(next);
                    setFallbackModel("");
                  }}
                />
                {fallback && fallbackModels.length > 1 ? (
                  <Select
                    title={t("settings.general.fallbackModel")}
                    required={false}
                    name="fallbackModel"
                    value={fallbackModel}
                    onChange={(e) => setFallbackModel(e.target.value)}
                    options={fallbackModels}
                  />
                ) : null}
                <p className="text-xs text-muted-foreground md:col-span-2">
                  {t("settings.general.fallbackHelp")}
                </p>
              </>
            )}
          </div>
        </AdvancedSection>
        <div className={`${saveRow} md:col-span-2`}>
          <Failure error={error} />
          <Button type="submit" size="sm" disabled={saving}>
            {t("settings.general.save")}
          </Button>
        </div>
      </form>
      <BotEngineChoice botId={bot.id} />
      {spaces.length > 0 && (
        <Select
          title={t("settings.general.folder")}
          required={false}
          value={bot.folderId ?? UNGROUPED}
          onChange={(e) =>
            void chatClient
              .moveBot(bot.id, e.target.value === UNGROUPED ? null : e.target.value)
              .then(
                (b) => onBotChange({ ...bot, folderId: b.folderId }),
                (x) => setError(errorMessage(x)),
              )
          }
          options={[
            { value: UNGROUPED, label: t("settings.general.ungrouped") },
            ...spaces.map((w) => ({ value: w.id, label: w.name })),
          ]}
        />
      )}
    </div>
  );
}

function AvatarForm({ bot, onBotChange, notify }: Common) {
  const { t } = useTranslation(["chat"]);
  const { error, saving, save } = useSave(bot, onBotChange, notify);
  const [draft, setDraft] = useState<BotAvatarValue | null>(bot.avatar ?? null);
  return (
    <div className="space-y-4">
      <BotAvatarPicker botId={bot.id} kind={bot.kind} value={draft} onChange={setDraft} />
      <div className={saveRow}>
        <Failure error={error} />
        <Button
          type="button"
          size="sm"
          disabled={saving || JSON.stringify(draft) === JSON.stringify(bot.avatar ?? null)}
          onClick={() => void save({ avatar: draft })}
        >
          {t("settings.picture.save")}
        </Button>
      </div>
    </div>
  );
}

function PersonalityForm({ bot, bots, onBotChange, notify }: Common) {
  const { t } = useTranslation(["chat"]);
  const { error, saving, save } = useSave(bot, onBotChange, notify);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void save({
      personality: String(data.get("personality") ?? ""),
      instructions: String(data.get("instructions") ?? ""),
    });
  }
  return (
    <form key={`${bot.id}-${bot.version}`} onSubmit={submit} className="space-y-4">
      <MentionTextarea
        title={t("settings.personality.personality")}
        name="personality"
        bots={bots}
        defaultValue={bot.personality}
        rows={5}
        maxLength={4096}
      />
      <MentionTextarea
        title={t("settings.personality.instructions")}
        name="instructions"
        bots={bots}
        defaultValue={bot.instructions}
        rows={12}
        maxLength={16384}
      />
      <div className={saveRow}>
        <Failure error={error} />
        <Button type="submit" size="sm" disabled={saving}>
          {t("settings.personality.save")}
        </Button>
      </div>
    </form>
  );
}

const LEARN_OPTIONS = [
  { value: "auto", labelKey: "settings.learning.auto" },
  { value: "suggest", labelKey: "settings.learning.suggest" },
  { value: "off", labelKey: "settings.learning.off" },
] as const;

/** Autolearn: once a day the bot reads what you said to it and proposes lessons; this says what happens to them. */
function LearningForm({ bot, onBotChange, notify }: Common) {
  const { t } = useTranslation(["chat"]);
  const { error, saving, save } = useSave(bot, onBotChange, notify);
  const saved = bot.autoLearn ?? "auto";
  const [mode, setMode] = useState(saved);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save({ autoLearn: mode });
  }
  return (
    <form key={`${bot.id}-${bot.version}`} onSubmit={submit} className="space-y-4">
      <Select
        title={t("settings.learning.label")}
        name="autoLearn"
        required={false}
        value={mode}
        onChange={(e) => setMode(e.target.value as typeof mode)}
        options={LEARN_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
      />
      <p className="text-xs text-muted-foreground">{t("settings.learning.help")}</p>
      <div className={saveRow}>
        <Failure error={error} />
        <Button type="submit" size="sm" disabled={saving || mode === saved}>
          {t("settings.learning.save")}
        </Button>
      </div>
    </form>
  );
}

/** How much of a chat the bot remembers: the form lives in chat-memory-form.tsx, this keeps its save. */
function ChatMemorySection({ bot, onBotChange, notify }: Common) {
  const { error, saving, save } = useSave(bot, onBotChange, notify);
  return (
    <ChatMemoryForm bot={bot} saving={saving} error={error} onSave={(patch) => void save(patch)} />
  );
}

function OutputStyleForm({ bot, onBotChange, notify }: Common) {
  const { t } = useTranslation(["chat"]);
  const { error, saving, save } = useSave(bot, onBotChange, notify);
  const saved: StyleChoice = {
    outputStyle: bot.outputStyle ?? DEFAULT_CHOICE.outputStyle,
    outputStyleId: bot.outputStyleId ?? null,
  };
  const [choice, setChoice] = useState<StyleChoice>(saved);
  const unchanged =
    choice.outputStyle === saved.outputStyle && choice.outputStyleId === saved.outputStyleId;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(choice);
  }
  return (
    <form key={`${bot.id}-${bot.version}`} onSubmit={submit} className="space-y-4">
      <OutputStylePicker name={`output-style-${bot.id}`} value={choice} onChange={setChoice} />
      <div className={saveRow}>
        <Failure error={error} />
        <Button type="submit" size="sm" disabled={saving || unchanged}>
          {t("settings.outputStyle.save")}
        </Button>
      </div>
    </form>
  );
}

function DeleteForm({ bot }: { bot: Bot }) {
  const { t } = useTranslation(["chat"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function remove() {
    const confirmed = await Modal.confirm<boolean>({
      title: t("deleteBot.title", { name: bot.name }),
      description: t("deleteBot.description"),
      confirm: { text: t("deleteBot.confirm"), theme: "danger" },
    });
    if (!confirmed) return;
    setError(undefined);
    setBusy(true);
    try {
      await chatClient.deleteBot(bot.id);
      toast.success(t("deleteBot.done", { name: bot.name }));
      // Leave first: dropped earlier, the page would say the bot is missing for a moment.
      await navigate({ to: "/chat/{-$chatId}", params: { chatId: undefined }, search: {} });
      removeBot(qc, bot.id);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <div className={saveRow}>
      <Failure error={error} />
      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={busy}
        onClick={() => void remove()}
      >
        {t("deleteBot.confirm")}
      </Button>
    </div>
  );
}

/**
 * Sections that only power users change. In the simple view each one starts folded under an "Advanced" block (one click opens it, and so
 * does its entry in the left list); in the full view they show as plain sections, as they always did.
 */
const ADVANCED_SECTIONS: ReadonlySet<string> = new Set([
  "chat-memory",
  "hooks",
  "decision",
  "claude",
  "inbound",
  "code",
  "computer",
]);

function SectionFold({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation(["chat"]);
  const full = useNavMode() === "full";
  if (full) return <>{children}</>;
  return <AdvancedSection title={t("settings.advanced", { title })}>{children}</AdvancedSection>;
}

/** The fold directly inside a section's anchor, when the person's view put one there. */
const foldOf = (anchor: HTMLElement | null) =>
  Array.from(anchor?.children ?? []).find((c) => c.tagName === "DETAILS") as
    | HTMLDetailsElement
    | undefined;

/** The section that deletes the bot. It closes the page, and the list marks it apart. */
const DANGER_SECTION = "delete";
/** The statistics open the page and are not a setting: a rule separates them from the sections below. */
const STATS_SECTION = "stats";

/** Whether a rule goes above entry `i` of the list: after the statistics, and before the danger section. */
const startsNewRun = (items: readonly { id: string }[], i: number) =>
  i > 0 && (items[i - 1]!.id === STATS_SECTION || items[i]!.id === DANGER_SECTION);

type Entry = {
  id: string;
  title: string;
  description?: string;
  /** Renders its own card, so the page adds no panel around it. */
  bare?: boolean;
  node: ReactNode;
};

/** Order and grouping of the page. A registered section missing here lands in "More", so a new one still shows up. */
/** The bot page's tabs (the `tab` search param), each a set of sections. A section not listed here shows under Setup. */
export const BOT_TABS = [
  {
    id: "setup",
    labelKey: "settings.tabs.setup",
    ids: [
      "stats", // the first thing on the bot's page; the setup sections follow on scroll
      "general",
      "sharing",
      "picture",
      "personality",
      "chat-memory",
      "output-style",
      "voice",
      "budget",
      "origin",
      "teams",
      "peers",
      "delete",
    ],
  },
  {
    id: "skills",
    labelKey: "settings.tabs.skills",
    ids: ["claude", "learning", "lessons", "raising", "hooks", "decision"],
  },
  {
    id: "plugins",
    labelKey: "settings.tabs.plugins",
    ids: ["plugins", "accounts", "inbound", "bot-address", "database"],
  },
  { id: "routines", labelKey: "settings.tabs.routines", ids: ["routines"] },
  {
    id: "computer",
    labelKey: "settings.tabs.computer",
    ids: ["code", "computer", "computer-copies"],
  },
  { id: "approvals", labelKey: "settings.tabs.approvals", ids: ["approvals"] },
  {
    id: "quality",
    labelKey: "settings.tabs.quality",
    ids: ["progress", "performance", "saved-tests", "history"],
  },
] as const;
export type BotTab = (typeof BOT_TABS)[number]["id"];
export const parseBotTab = (v: unknown): BotTab | undefined =>
  BOT_TABS.some((t) => t.id === v && t.id !== "setup") ? (v as BotTab) : undefined;

function SectionBody({ entry: e }: { entry: Entry }) {
  const body = e.bare ? (
    e.node
  ) : (
    <Panel title={e.title} {...(e.description ? { description: e.description } : {})}>
      {e.node}
    </Panel>
  );
  return ADVANCED_SECTIONS.has(e.id) ? <SectionFold title={e.title}>{body}</SectionFold> : body;
}

function useActiveSection(root: React.RefObject<HTMLElement | null>, ids: string[]) {
  const [active, setActive] = useState(ids[0]);
  const key = ids.join(",");
  useEffect(() => {
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (items) => {
        for (const item of items)
          if (item.isIntersecting) visible.add(item.target.id);
          else visible.delete(item.target.id);
        const first = ids.find((id) => visible.has(id));
        if (first) setActive(first);
      },
      { root: root.current, rootMargin: "-10% 0px -70% 0px" },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [key]);
  return [active, setActive] as const;
}

function SettingsBody({
  bot,
  bots,
  spaces,
  onBotChange,
  notify,
  tab,
  onTab,
}: Common & {
  tab: BotTab;
  onTab: (t: BotTab) => void;
}) {
  const { t } = useTranslation(["chat", "botSharing", "devices"]);
  const scroller = useRef<HTMLDivElement>(null);
  const common = { bot, bots, spaces, onBotChange, notify };
  const entries: Entry[] = [
    {
      id: "general",
      title: t("settings.sections.general.title"),
      description: t("settings.sections.general.description"),
      node: <GeneralForm {...common} />,
    },
    {
      id: "picture",
      title: t("settings.sections.picture.title"),
      description: t("settings.sections.picture.description"),
      node: <AvatarForm key={`${bot.id}-${bot.version}`} {...common} />,
    },
    ...(bot.kind === "specialist" && bot.canShare
      ? [
          {
            id: "sharing",
            title: t("botSharing:title"),
            description: t("botSharing:description"),
            node: <BotSharingPanel bot={bot} onBotChange={onBotChange} notify={notify} />,
          },
        ]
      : []),
    // Claude Code only: it is the one engine that can run on one of the owner's computers.
    ...(bot.kind === "specialist" && bot.canEdit && bot.harness === "claude-code"
      ? [
          {
            id: "placement",
            title: t("devices:placement.title"),
            description: t("devices:placement.description"),
            node: <BotPlacementPanel bot={bot} notify={notify} />,
          },
        ]
      : []),
    {
      id: "personality",
      title: t("settings.sections.personality.title"),
      description: t("settings.sections.personality.description"),
      node: <PersonalityForm {...common} />,
    },
    {
      id: "output-style",
      title: t("settings.sections.outputStyle.title"),
      description: t("settings.sections.outputStyle.description"),
      node: <OutputStyleForm key={`${bot.id}-${bot.version}`} {...common} />,
    },
    {
      id: "chat-memory",
      title: t("settings.sections.chatMemory.title"),
      description: t("settings.sections.chatMemory.description"),
      node: <ChatMemorySection {...common} />,
    },
    ...(bot.origin
      ? [
          {
            id: "origin",
            title: t("settings.sections.origin.title"),
            description: t("settings.sections.origin.description"),
            node: <BotOriginSection origin={bot.origin} />,
          },
        ]
      : []),
    {
      id: "accounts",
      title: t("settings.sections.accounts.title"),
      bare: true,
      node: <BotAccounts bot={bot} onBotChange={onBotChange} />,
    },
    {
      id: "hooks",
      title: t("settings.sections.hooks.title"),
      bare: true,
      node: <BotHooks bot={bot} />,
    },
    {
      id: "learning",
      title: t("settings.sections.learning.title"),
      description: t("settings.sections.learning.description"),
      node: (
        <LearningForm
          bot={bot}
          bots={bots}
          spaces={spaces}
          onBotChange={onBotChange}
          notify={notify}
        />
      ),
    },
    {
      id: "routines",
      title: t("settings.sections.routines.title"),
      description: t("settings.sections.routines.description"),
      node: <BotRoutines bot={bot} />,
    },
    ...(bot.kind === "specialist" && bot.canEdit
      ? [
          {
            id: "budget",
            title: t("settings.sections.budget.title"),
            description: t("settings.sections.budget.description"),
            node: <BotBudget bot={bot} notify={notify} />,
          },
        ]
      : []),
    {
      id: "approvals",
      title: t("settings.sections.approvals.title"),
      description: t("settings.sections.approvals.description"),
      node: <BotApprovalRules bot={bot} notify={notify} />,
    },
    {
      id: "decision",
      title: t("settings.sections.decision.title"),
      bare: true,
      node: <BotDecision bot={bot} />,
    },
    ...(bot.kind === "specialist"
      ? [
          {
            id: "delete",
            title: t("settings.sections.delete.title"),
            description: t("settings.sections.delete.description"),
            node: <DeleteForm bot={bot} />,
          },
        ]
      : []),
    ...registeredBotSections().map((s) => ({
      id: s.id,
      title: s.title,
      node: s.render({ bot, bots, onBotChange, notify }),
    })),
  ];
  const byId = new Map(entries.map((e) => [e.id, e]));
  const grouped = new Set<string>(BOT_TABS.flatMap((g) => g.ids));
  const groups = BOT_TABS.map((g) => ({
    id: g.id,
    labelKey: g.labelKey,
    items: g.ids.flatMap((id) => byId.get(id) ?? []),
  })).filter((g) => g.items.length > 0);
  // Sections no tab names (a new registered one) show under Setup.
  const extra = entries.filter((e) => !grouped.has(e.id));
  if (extra.length && groups[0])
    groups[0] = { ...groups[0], items: [...groups[0].items, ...extra] };
  // Deleting the bot is the last thing on the page and the last in the list, apart from the rest.
  for (const g of groups)
    g.items.sort((a, b) => Number(a.id === DANGER_SECTION) - Number(b.id === DANGER_SECTION));
  const current = BOT_TABS.find((t) => t.id === tab) ?? BOT_TABS[0];
  const shown = groups.filter((g) => g.id === current.id);
  const ids = shown.flatMap((g) => g.items.map((e) => e.id));
  const [active, setActive] = useActiveSection(scroller, ids);
  const jump = (id: string) => (event: React.MouseEvent) => {
    event.preventDefault();
    setActive(id);
    const anchor = document.getElementById(id);
    // A folded section opens first, so the jump lands on its content and not on a closed line.
    const fold = foldOf(anchor);
    if (fold) fold.open = true;
    anchor?.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  };
  return (
    <div ref={scroller} className="h-full overflow-y-auto">
      <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-5 p-4 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-10 md:p-8">
        <nav
          aria-label={t("settings.sectionsNav")}
          className="sticky top-0 z-10 -mx-4 -mt-4 bg-background px-4 py-2 md:top-8 md:z-auto md:m-0 md:self-start md:p-0"
        >
          <Link
            to="/chat/{-$chatId}"
            params={{ chatId: undefined }}
            search={{ bot: bot.id }}
            className="mb-3 hidden items-center gap-1 px-3 text-sm text-muted-foreground hover:text-foreground md:inline-flex"
          >
            <ArrowLeftIcon aria-hidden className="size-4" /> {t("settings.backToChat")}
          </Link>
          <div
            role="tablist"
            aria-label={t("settings.label")}
            className="flex gap-1 overflow-x-auto [scrollbar-width:none] md:flex-col md:overflow-visible"
          >
            {BOT_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === current.id}
                onClick={() => onTab(item.id)}
                className={`flex shrink-0 touch-manipulation items-center whitespace-nowrap rounded-md px-3 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring ${item.id === current.id ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </div>
          <div className="mt-3 hidden gap-1 border-t pt-3 md:block md:space-y-0.5">
            {shown.map((g) => (
              <div key={g.id}>
                {g.items.map((e, i) => (
                  <Fragment key={e.id}>
                    {startsNewRun(g.items, i) && (
                      <div role="separator" className="my-2 h-px bg-border" />
                    )}
                    <a
                      href={`#${e.id}`}
                      onClick={jump(e.id)}
                      aria-current={active === e.id ? "true" : undefined}
                      className={`relative flex shrink-0 touch-manipulation items-center whitespace-nowrap rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring ${active === e.id ? "bg-accent font-medium text-accent-foreground" : e.id === DANGER_SECTION ? "text-destructive hover:bg-destructive/10" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
                    >
                      {e.title}
                    </a>
                  </Fragment>
                ))}
              </div>
            ))}
          </div>
        </nav>
        <div className="min-w-0 space-y-8">
          <header className="space-y-3 border-b pb-5">
            <Link
              to="/chat/{-$chatId}"
              params={{ chatId: undefined }}
              search={{ bot: bot.id }}
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:hidden"
            >
              <ArrowLeftIcon aria-hidden className="size-4" /> {t("settings.backToChat")}
            </Link>
            <div className="flex items-start gap-3">
              <BotAvatar bot={bot} size={40} />
              <div className="min-w-0">
                <h1 className="text-2xl text-balance">
                  {t("settings.heading", { name: bot.name })}
                </h1>
                <p className="text-sm text-pretty text-muted-foreground">
                  {[
                    bot.kind === "chief" ? t("bot.chief") : t("bot.specialist"),
                    bot.harness === "fixture"
                      ? t("settings.offlineTest")
                      : `${bot.harness}${bot.model ? ` · ${bot.model}` : ""}`,
                    bot.description,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
          </header>
          {shown.map((g) => (
            <div key={g.id} className="space-y-4" role="tabpanel" aria-label={t(g.labelKey)}>
              <h2 className="label-mono">{t(g.labelKey)}</h2>
              {g.items.map((e) => (
                <div key={e.id} id={e.id} className="scroll-mt-16 md:scroll-mt-8">
                  <SectionBody entry={e} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Full page for one bot's settings. Non-owners only see the accounts they need to connect. */
export function BotSettingsPage({
  botId,
  tab = "setup",
  onTab = () => {},
}: {
  botId: string;
  tab?: BotTab;
  onTab?: (t: BotTab) => void;
}) {
  const { t } = useTranslation(["chat", "botSharing"]);
  const { spaces } = useSidebarData();
  const qc = useQueryClient();
  const { bot, loaded, error } = useBot(botId);
  // The bots the sections name in their text (the first page and this one); their pickers ask the server.
  const { bots } = useBots([botId]);
  const onBotChange = (next: Bot) =>
    changeBot(qc, next.id, (b) => ({ ...b, ...next, canEdit: b.canEdit }));
  const notify = (m: string) => toast.success(m);
  useEffect(() => {
    if (error) toast.error(errorMessage(error), { id: "bots-load" });
  }, [error]);
  if (!bot && !loaded)
    return (
      <div className="mx-auto max-w-3xl p-4 md:p-8">
        <Loading />
      </div>
    );
  if (!bot)
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-4 md:p-8">
        <Empty>{t("settings.missing")}</Empty>
        <Link
          to="/chat/{-$chatId}"
          params={{ chatId: undefined }}
          search={{}}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden className="size-4" /> {t("settings.backToChat")}
        </Link>
      </div>
    );
  if (!bot.canEdit)
    return (
      <div className="mx-auto max-w-3xl space-y-5 p-4 md:p-8">
        <Link
          to="/chat/{-$chatId}"
          params={{ chatId: undefined }}
          search={{ bot: bot.id }}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden className="size-4" /> {t("settings.backToChat")}
        </Link>
        <h1 className="text-2xl text-balance">{t("settings.accountsFor", { name: bot.name })}</h1>
        <BotAccounts bot={bot} onBotChange={onBotChange} />
        {bot.kind === "specialist" && bot.canShare && (
          <Panel title={t("botSharing:title")} description={t("botSharing:description")}>
            <BotSharingPanel bot={bot} onBotChange={onBotChange} notify={notify} />
          </Panel>
        )}
      </div>
    );
  return (
    <SettingsBody
      tab={tab}
      onTab={onTab}
      bot={bot}
      bots={bots}
      spaces={spaces}
      onBotChange={onBotChange}
      notify={notify}
    />
  );
}

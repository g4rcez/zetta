import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { thinkingFor } from "@zetta/harness/models";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  WarningCircleIcon,
  FilePlusIcon,
  PencilLineIcon,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";

import { BOT_ROLE_MAX } from "@zetta/core/bot-role";
import { AdvancedSection } from "@/components/advanced-section";
import { BotAvatar, type AvatarValue } from "@/components/bot-avatar";
import { EngineLogo } from "@/components/engine-logo";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { Button, Input, Progress, Select } from "@/components/ui";
import { intlLocale, Trans, useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import "../code/register";
import "../computer/register";
import "../plugins/register";
import "../discussions/register";
import "../inbound/register";
import { BotAccounts } from "../chat/bot-accounts";
import { BotAvatarPicker } from "../chat/bot-avatar-picker";
import { BotDecision } from "../chat/bot-decision";
import { BotHooks } from "../chat/bot-hooks";
import { duplicateOf, isAllowedModel, modelOptions } from "../chat/bot-presets";
import { claudeApi } from "../claude/claude-api";
import { useEngineChoices } from "../engine-accounts/engine-choices";
import { AguiAgentName, AguiAgentSelect } from "../engine-accounts/agui-agents";
import { ENGINE_DEFAULT, thinkingOptions } from "../engine-accounts/thinking";
import { registeredBotSections } from "../chat/bot-sections";
import { addBot, changeBot } from "../chat/bot-cache";
import {
  ApiError,
  chatClient,
  errorMessage,
  type Bot,
  type OutputStyleKey,
} from "../chat/chat-client";
import { cachedBot, useBots, useChief, type BotFilters } from "../chat/use-bots";
import { isUuid } from "../shared/search-params";
import { OutputStylePicker } from "../output-styles/output-style-picker";
import { styleLabel } from "../output-styles/output-styles-api";
import { MentionTextarea } from "../chat/mention";
import { botSharingApi, type SharingVisibility } from "../bot-sharing/bot-sharing-api";
import { PeoplePicker } from "../bot-sharing/people-picker";
import { VisibilityChoice } from "../bot-sharing/visibility-choice";
import { Badge, Choice } from "../shared/ui";
import { harnessQueries } from "../studio/studio-queries";
import { usePlugins } from "../plugins/plugins-api";
import {
  BOT_TEMPLATES,
  TEMPLATE_CATEGORIES,
  sameAvatar,
  shownTemplate,
  templateAccess,
  templateById,
  templateInput,
  templateTools,
  type BotTemplate,
} from "./bot-templates";
import { TemplatePreview, type TemplateEngine } from "./template-preview";
import type { BotsNewSearch } from "./bots-new-search";
import { grokApi, localTimezone, type BotImportDraft } from "./grok-api";
import { GrokCatalog, GrokPreviewPanel } from "./grok-market";
import { GrokReview } from "./grok-review";
import { extractActions, reviewInstructions, reviewScore } from "./instruction-review";
import { FRESH_INTERVIEW, type InterviewState } from "./interview-flow";
import { InstructionsInterview } from "./instructions-interview";
import { Response } from "../chat/response";
import { Alert } from "@g4rcez/components/alert";
import { IconHint } from "@/components/icon-hint";
import { EngineInstallFor } from "../engine-accounts/engine-setup";

export type Draft = {
  name: string;
  /** What the bot does for the team, in a few words; shown beside its name in pickers. */
  role?: string;
  description: string;
  harness: string;
  model: string;
  personality: string;
  instructions: string;
  outputStyle: OutputStyleKey;
  outputStyleId: string | null;
  visibility: SharingVisibility;
  /** The people a `people` bot is shared with, picked in the identity step. */
  shareWith: string[];
};
const BLANK: Draft = {
  name: "",
  role: "",
  description: "",
  harness: "fixture",
  model: "",
  personality: "",
  instructions: "",
  outputStyle: "default",
  outputStyleId: null,
  visibility: "team",
  shareWith: [],
};

/** Steps before "Create" edit a local draft; steps after it configure the bot that now exists (plugins, accounts and extras need its id). */
const STEPS = (
  [
    "start",
    "identity",
    "engine",
    "instructions",
    "review",
    "plugins",
    "accounts",
    "extras",
    "done",
  ] as const
).map((id) => ({ id }));
const CREATE_AT = STEPS.findIndex((s) => s.id === "review");

/** The main harnesses get their own row; the rest share one group of small choices. A product keeps its `name`. */
const PRIMARY_HARNESSES = [
  {
    id: "claude-code",
    // Not translated: a product name.
    name: "Claude Code",
    badgeKey: "bots:engine.recommended",
    blurbKey: "bots:engine.claudeBlurb",
  },
  { id: "decision", nameKey: "bots:engine.decision", blurbKey: "bots:engine.decisionBlurb" },
  { id: "fixture", nameKey: "bots:engine.fixture", blurbKey: "bots:engine.fixtureBlurb" },
] as const;
/** A flat tile for choices that are not a bot (start blank). Templates show the picture the bot will get. */
const ArtTile = ({ icon: Icon, tint }: { icon: PhosphorIcon; tint: string }) => (
  <span
    aria-hidden="true"
    className={`grid size-11 shrink-0 place-items-center rounded-lg ${tint}`}
  >
    <Icon className="size-5" />
  </span>
);

/** Full-page, step-by-step "new bot" experience: explains each choice, reviews the instructions, then wires plugins, accounts and extras. */
export function BotOnboarding({
  search = {},
  setSearch = () => {},
}: {
  /** The Grok Bot marketplace view (source, search, category, pick) as the address holds it. */
  search?: BotsNewSearch;
  setSearch?: (
    patch: Partial<Record<keyof BotsNewSearch, string | undefined>>,
    options?: { replace?: boolean },
  ) => void;
} = {}) {
  const { t } = useTranslation(["bots", "common"]);
  const navigate = useNavigate();
  // A bot added here is written into the loaded lists, so it shows in the sidebar at once.
  const qc = useQueryClient();
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [effort, setEffort] = useState("");
  const [origin, setOrigin] = useState<string>("blank");
  // The bots the steps name in their text: the first page, the one being copied and the one being made.
  const [bot, setBot] = useState<Bot>();
  const { bots } = useBots([origin, bot?.id]);
  const [avatar, setAvatar] = useState<AvatarValue | null>(null);
  const [interview, setInterview] = useState<InterviewState>(FRESH_INTERVIEW);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  // A marketplace bot adapted into a draft the person is reviewing, and what the page is doing about it.
  const [grokDraft, setGrokDraft] = useState<BotImportDraft | null>(null);
  const [grokWork, setGrokWork] = useState<"idle" | "adapting" | "creating">("idle");
  const reviewing = grokDraft !== null && !bot;
  // The engine the person did not pick yet follows what works here: Claude Code when it is ready, else the offline test engine.
  const engineChosen = useRef(false);
  const harnesses = useQuery(harnessQueries.list());
  const claudeReady = harnesses.data?.some(
    (h) => h.harness === "claude-code" && h.status === "ready",
  );
  useEffect(() => {
    if (claudeReady && !engineChosen.current && !bot)
      setDraft((d) => (d.harness === "fixture" ? { ...d, harness: "claude-code", model: "" } : d));
  }, [claudeReady, bot]);
  const set = (patch: Partial<Draft>) => {
    if (patch.harness !== undefined) engineChosen.current = true;
    setDraft((d) => ({ ...d, ...patch }));
  };
  const picked = templateById(origin);
  const template = picked && shownTemplate(picked);
  const engine: TemplateEngine =
    draft.harness === "fixture"
      ? { label: t("wizard.offlineEngine"), ready: false }
      : // Not translated: a product name, or the engine's own id.
        { label: draft.harness === "claude-code" ? "Claude Code" : draft.harness, ready: true };
  // `t`: the checks are worded in the language shown.
  const checks = useMemo(
    () => reviewInstructions(draft.personality, draft.instructions),
    [draft.personality, draft.instructions, t],
  );
  const current = STEPS[step]!;
  // A bot shared with some people needs at least one of them: without it the choice would only be saved as private.
  const needsPeople = draft.visibility === "people" && draft.shareWith.length === 0;
  const canNext = current.id === "identity" ? draft.name.trim().length > 0 && !needsPeople : true;

  function choose(id: string) {
    setOrigin(id);
    if (id === "blank") {
      setDraft((d) => ({
        ...BLANK,
        name: d.name,
        role: d.role ?? "",
        description: d.description,
      }));
      return;
    }
    const found = templateById(id);
    if (found) {
      const chosen = shownTemplate(found);
      // Switching templates replaces what the last one filled in; a name or description the person typed is kept.
      const previous = template;
      setDraft((d) => ({
        ...d,
        personality: chosen.personality,
        instructions: chosen.instructions,
        outputStyle: chosen.outputStyle,
        outputStyleId: null,
        role: !d.role || d.role === previous?.role ? chosen.role : d.role,
        description:
          !d.description || d.description === previous?.description
            ? chosen.description
            : d.description,
        name: !d.name || d.name === previous?.title ? chosen.title : d.name,
      }));
      // Keep a picture the person chose themselves; take the template's when there is none or it was the last template's.
      setAvatar((a) => (a === null || sameAvatar(a, previous?.avatar) ? chosen.avatar : a));
      return;
    }
    // The bot to copy was picked from a list or a search, so a cache holds it.
    const source = cachedBot(qc, id);
    if (source) {
      setDraft({ ...duplicateOf(source), role: source.role ?? "", shareWith: [] });
      setAvatar(source.avatar ?? null);
    }
  }
  /** Creates the bot from the draft. With `fromTemplate`, the template's own settings (computer use, code access) come along. */
  async function create(fromTemplate?: BotTemplate) {
    if (busy || !draft.name.trim() || needsPeople) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await chatClient.createBot({
        ...(fromTemplate ? templateInput(fromTemplate) : {}),
        avatar,
        name: draft.name.trim(),
        role: (draft.role ?? "").trim(),
        description: draft.description,
        // A bot shared with some people starts private and is shared right after, with the list the bot needs to exist for.
        visibility: draft.visibility === "people" ? "private" : draft.visibility,
        harness: draft.harness,
        model: draft.model.trim() || null,
        personality: draft.personality,
        instructions: draft.instructions,
        outputStyle: draft.outputStyle,
        outputStyleId: draft.outputStyleId,
      });
      let shared = created;
      let sharingNotSaved = "";
      if (draft.visibility === "people") {
        try {
          const result = await botSharingApi.set(
            created.id,
            created.version,
            "people",
            draft.shareWith,
          );
          shared = { ...created, visibility: result.visibility, version: result.version };
        } catch {
          sharingNotSaved = ` ${t("notice.sharingNotSaved")}`;
        }
      }
      const level = thinkingFor(draft.harness, effort);
      // The bot exists either way: a level that could not be saved is said, and can be set in its settings.
      const levelNotSaved = level
        ? await claudeApi
            .get(created.id)
            .then((c) => claudeApi.save(created.id, { ...c.config, effort: level }))
            .then(
              () => "",
              () => ` ${t("notice.levelNotSaved")}`,
            )
        : "";
      setBot(shared);
      addBot(qc, shared);
      // Suggested plugins are the next useful thing to set up; with none, go straight to the test drive.
      setStep(fromTemplate && fromTemplate.tools.length === 0 ? STEPS.length - 1 : CREATE_AT + 1);
      setNotice(`${t("notice.created", { name: created.name })}${levelNotSaved}${sharingNotSaved}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  /** Has the person's Chief adapt a marketplace bot into a draft to review. Nothing is created yet; it can take a minute or two. */
  async function adaptGrok(id: string) {
    if (grokWork !== "idle") return;
    setGrokWork("adapting");
    setError(undefined);
    try {
      setGrokDraft(await grokApi.analyze(id, localTimezone()));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setGrokWork("idle");
    }
  }
  /** Creates what the reviewed draft says, then carries on at the plugins step with the bot that now exists. */
  async function createFromGrok() {
    if (!grokDraft || grokWork !== "idle") return;
    setGrokWork("creating");
    setError(undefined);
    try {
      const result = await grokApi.install(grokDraft);
      const created = await chatClient.bot(result.bot.id).catch((e) => {
        if (e instanceof ApiError && e.status === 404) throw new Error(t("notice.notOpened"));
        throw e;
      });
      setBot(created);
      addBot(qc, created);
      setDraft({
        ...BLANK,
        name: created.name,
        role: created.role ?? "",
        description: created.description,
        harness: created.harness,
        model: created.model ?? "",
        personality: created.personality,
        instructions: created.instructions,
        visibility: created.visibility,
        shareWith: [],
      });
      setAvatar(grokDraft.avatar);
      const running = result.routines.filter((r) => r.state === "active").length;
      const paused = result.routines.length - running;
      setGrokDraft(null);
      setStep(CREATE_AT + 1);
      const states = [
        t("notice.running", { count: running }),
        ...(paused ? [t("notice.paused", { count: paused })] : []),
      ].join(", ");
      const imported = t(result.routines.length ? "notice.importedStates" : "notice.imported", {
        name: created.name,
        skills: t("notice.skills", { count: result.skills.length }),
        notes: t("notice.notes", { count: result.notes }),
        routines: t("notice.routines", { count: result.routines.length }),
        states,
      });
      const needs = result.integrations.length
        ? ` ${t("notice.needs", { names: result.integrations.map((i) => i.name).join(", ") })}`
        : "";
      setNotice(`${imported}${needs}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setGrokWork("idle");
    }
  }
  const go = (to: number) => {
    setError(undefined);
    setStep(to);
  };
  const replaceBot = (b: Bot) => {
    setBot((prev) => ({ ...prev, ...b, canEdit: true }));
    changeBot(qc, b.id, (x) => ({ ...x, ...b, canEdit: true }));
  };
  // "new" opens an empty chat with this bot; a bare /chat ignores ?bot= and reopens the last chat.
  const finish = () =>
    void navigate(
      bot
        ? { to: "/chat/{-$chatId}", params: { chatId: "new" }, search: { bot: bot.id } }
        : { to: "/chat/{-$chatId}" },
    );
  const reachable = (i: number) =>
    reviewing
      ? false
      : bot
        ? i > CREATE_AT
        : i <= step || (i <= CREATE_AT && draft.name.trim().length > 0);
  const progress = Math.round(((step + 1) / STEPS.length) * 100);

  return (
    <div className="h-full overflow-y-auto">
      <div className="grid min-h-full w-full grid-rows-[auto_1fr] lg:grid-cols-[15rem_minmax(0,1fr)] lg:grid-rows-[1fr] lg:gap-12 lg:px-8 xl:gap-16 xl:px-12">
        <aside className="px-4 pt-4 lg:sticky lg:top-0 lg:self-start lg:px-0 lg:pt-8">
          <Link
            to="/chat/{-$chatId}"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ArrowLeftIcon className="size-4" aria-hidden="true" />
            {bot ? t("wizard.backToChat") : t("common:cancel")}
          </Link>
          <div className="mt-6 flex items-baseline justify-between gap-2">
            <h1 className="text-sm font-semibold">{t("newBot")}</h1>
            <span className="text-xs tabular-nums text-muted-foreground">
              {t("wizard.count", { step: step + 1, total: STEPS.length })}
            </span>
          </div>
          {/* Hidden from assistive technology: the step count above already says it. */}
          <div className="mt-2" aria-hidden="true">
            <Progress
              value={progress}
              label={t("wizard.count", { step: step + 1, total: STEPS.length })}
            />
          </div>
          <nav aria-label={t("wizard.stepsNav")} className="mt-5 hidden lg:block">
            <StepGroup
              label={t("wizard.groupCreate")}
              from={0}
              to={CREATE_AT}
              step={step}
              reachable={reachable}
              onGo={go}
            />
            <StepGroup
              label={t("wizard.groupConnect")}
              from={CREATE_AT + 1}
              to={STEPS.length - 1}
              step={step}
              reachable={reachable}
              onGo={go}
            />
          </nav>
        </aside>

        <main className="flex min-w-0 flex-col px-4 lg:px-0">
          <header className="flex items-start gap-4 pt-6 pb-8 lg:pt-16">
            {(bot || draft.name.trim()) && (
              <BotAvatar
                bot={bot ?? { id: "new-bot", avatar }}
                size={44}
                square
                className="mt-0.5 shrink-0"
              />
            )}
            <div className="min-w-0">
              <h2 className="text-2xl font-semibold tracking-tight text-balance">
                {reviewing ? t("wizard.reviewingTitle") : t(`steps.${current.id}.question`)}
              </h2>
              <p className="mt-1.5 max-w-[72ch] text-pretty text-muted-foreground">
                {reviewing ? t("wizard.reviewingLede") : t(`steps.${current.id}.lede`)}
              </p>
            </div>
          </header>
          <div className="flex-1 space-y-4 pb-10">
            {notice && (
              <Alert theme="success" onClose={() => setNotice(undefined)}>
                {notice}
              </Alert>
            )}
            {error && !reviewing && <Alert theme="danger">{error}</Alert>}

            {reviewing && grokDraft ? (
              <GrokReview
                draft={grokDraft}
                onChange={setGrokDraft}
                bots={bots}
                busy={grokWork === "creating"}
                error={error}
                onBack={() => {
                  setError(undefined);
                  setGrokDraft(null);
                }}
                onCreate={() => void createFromGrok()}
              />
            ) : (
              <>
                {current.id === "start" && (
                  <StartStep
                    origin={origin}
                    onChoose={choose}
                    engine={engine}
                    busy={busy}
                    onCreate={(t) => void create(t)}
                    onCustomize={() => go(step + 1)}
                    search={search}
                    setSearch={setSearch}
                    adapting={grokWork === "adapting"}
                    onAdapt={(id) => void adaptGrok(id)}
                  />
                )}
                {current.id === "identity" && (
                  <IdentityStep draft={draft} set={set} avatar={avatar} setAvatar={setAvatar} />
                )}
                {current.id === "engine" && (
                  <div className="space-y-4">
                    <EngineStep draft={draft} set={set} effort={effort} setEffort={setEffort} />
                    <EngineInstallFor engine={draft.harness} />
                  </div>
                )}
                {current.id === "instructions" && (
                  <InstructionsStep
                    draft={draft}
                    set={set}
                    avatar={avatar}
                    interview={interview}
                    setInterview={setInterview}
                    checks={checks}
                  />
                )}
                {current.id === "review" && (
                  <ReviewStep draft={draft} checks={checks} onEdit={go} template={template} />
                )}
                {current.id === "plugins" && bot && (
                  <PluginsStep
                    bot={bot}
                    bots={bots}
                    onBotChange={replaceBot}
                    notify={setNotice}
                    template={template}
                  />
                )}
                {current.id === "accounts" && bot && (
                  <Guided
                    good={[t("accounts.good.own"), t("accounts.good.name")]}
                    bad={[t("accounts.bad.shared"), t("accounts.bad.unused")]}
                  >
                    <AdvancedSection title={t("accounts.title")}>
                      <BotAccounts bot={bot} onBotChange={replaceBot} />
                    </AdvancedSection>
                  </Guided>
                )}
                {current.id === "extras" && bot && (
                  <ExtrasStep bot={bot} bots={bots} onBotChange={replaceBot} />
                )}
                {current.id === "done" && bot && (
                  <DoneStep bot={bot} draft={draft} checks={checks} template={template} />
                )}
              </>
            )}
          </div>

          {!reviewing && (
            <footer className="sticky bottom-0 -mx-4 flex items-center justify-between gap-2 border-t bg-background px-4 py-3 lg:mx-0 lg:px-0">
              <Button
                type="button"
                variant="ghost"
                disabled={step === 0 || step === CREATE_AT + 1}
                onClick={() => go(step - 1)}
              >
                <ArrowLeftIcon />
                {t("wizard.back")}
              </Button>
              <div className="flex items-center gap-2">
                {current.id === "identity" && !canNext && (
                  <span className="hidden text-xs text-muted-foreground sm:inline">
                    {t("wizard.needName")}
                  </span>
                )}
                {step > CREATE_AT && step < STEPS.length - 1 && (
                  <Button type="button" variant="ghost" onClick={() => go(step + 1)}>
                    {t("wizard.skip")}
                  </Button>
                )}
                {step < CREATE_AT && !(current.id === "start" && search.source === "grok") && (
                  <Button type="button" disabled={!canNext} onClick={() => go(step + 1)}>
                    {current.id === "start" && template
                      ? t("wizard.customize")
                      : t("wizard.continue")}
                    <ArrowRightIcon />
                  </Button>
                )}
                {step === CREATE_AT && (
                  <Button
                    type="button"
                    disabled={busy || !draft.name.trim() || needsPeople}
                    onClick={() => void create(picked)}
                  >
                    {busy ? t("wizard.creating") : t("wizard.createBot")}
                  </Button>
                )}
                {step > CREATE_AT && step < STEPS.length - 1 && (
                  <Button type="button" onClick={() => go(step + 1)}>
                    {t("wizard.continue")}
                    <ArrowRightIcon />
                  </Button>
                )}
                {step === STEPS.length - 1 && (
                  <Button type="button" onClick={finish}>
                    {t("wizard.startChatting")}
                    <ArrowRightIcon />
                  </Button>
                )}
              </div>
            </footer>
          )}
        </main>
      </div>
    </div>
  );
}

function StepGroup({
  label,
  from,
  to,
  step,
  reachable,
  onGo,
}: {
  label: string;
  from: number;
  to: number;
  step: number;
  reachable: (i: number) => boolean;
  onGo: (i: number) => void;
}) {
  const { t } = useTranslation(["bots"]);
  return (
    <div className="mb-5">
      <p className="mb-1 px-2 text-xs text-muted-foreground">{label}</p>
      <ol className="space-y-px">
        {STEPS.slice(from, to + 1).map((s, k) => {
          const i = from + k;
          const active = i === step;
          const done = i < step;
          const open = reachable(i);
          return (
            <li key={s.id}>
              <button
                type="button"
                disabled={!open || active}
                aria-current={active ? "step" : undefined}
                onClick={() => onGo(i)}
                className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring ${active ? "bg-accent font-medium text-accent-foreground" : open ? "text-foreground/80 hover:bg-muted" : "cursor-default text-muted-foreground/60"}`}
              >
                <span
                  aria-hidden="true"
                  className={`grid size-5 shrink-0 place-items-center rounded-full text-xs tabular-nums ${done ? "bg-primary text-primary-foreground" : active ? "ring-1 ring-primary text-primary" : "ring-1 ring-border"}`}
                >
                  {done ? <CheckIcon className="size-3" /> : i + 1}
                </span>
                <span className="truncate">{t(`steps.${s.id}.title`)}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Whether a step shows its "what works / what to avoid" column. */
type Tips = "beside" | "hidden";

/** A step body with quiet "what works / what to avoid" guidance beside it (below it on narrow screens). */
function Guided({
  good,
  bad,
  children,
  aside,
  tips = "beside",
}: {
  good: string[];
  bad: string[];
  children: ReactNode;
  tips?: Tips | undefined;
  /** Replaces the tips column (the start step shows the chosen template there). */
  aside?: ReactNode;
}) {
  const { t } = useTranslation(["bots"]);
  // Inside a chat card there is no room beside the fields.
  if (tips === "hidden") return <div className="min-w-0 space-y-6 text-sm">{children}</div>;
  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_18rem] xl:gap-12">
      <div className="min-w-0 space-y-8 text-sm">{children}</div>
      {aside ?? (
        <aside
          aria-label={t("tips.label")}
          className="space-y-5 border-t pt-6 text-sm leading-relaxed xl:border-t-0 xl:border-l xl:pt-0 xl:pl-6"
        >
          <TipList title={t("tips.works")} tone="text-success" items={good} />
          <TipList title={t("tips.avoid")} tone="text-warn" items={bad} />
        </aside>
      )}
    </div>
  );
}
function TipList({ title, tone, items }: { title: string; tone: string; items: string[] }) {
  return (
    <div>
      <h3 className={`mb-1.5 text-xs font-medium ${tone}`}>{title}</h3>
      <ul className="space-y-2 text-muted-foreground">
        {items.map((item) => (
          <li key={item} className="text-pretty">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A labelled section inside a step: tight label-to-content, generous space between sections (set by the parent). */
function Group({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="space-y-3">
      <div>
        <h3 className="font-medium">{label}</h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const SOURCES = [
  { id: "templates", labelKey: "bots:start.templatesTab" },
  { id: "grok", labelKey: "bots:start.grokTab" },
] as const;

/** Where the bot starts from. The choice is in the address, so a link opens the marketplace view directly. */
function SourceTabs({
  value,
  onChange,
}: {
  value: "templates" | "grok";
  onChange: (s: "templates" | "grok") => void;
}) {
  const { t } = useTranslation(["bots"]);
  return (
    <div role="tablist" aria-label={t("start.sourceTabs")} className="flex gap-1 border-b">
      {SOURCES.map((s) => (
        <button
          key={s.id}
          type="button"
          role="tab"
          aria-selected={value === s.id}
          onClick={() => onChange(s.id)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring ${value === s.id ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
        >
          {t(s.labelKey)}
        </button>
      ))}
    </div>
  );
}

/** Only a bot of the person's own can be copied: the others do not carry their instructions. */
const MINE: BotFilters = { owner: "me" };

function StartStep({
  origin,
  onChoose,
  engine,
  busy,
  onCreate,
  onCustomize,
  search,
  setSearch,
  adapting,
  onAdapt,
}: {
  origin: string;
  onChoose: (id: string) => void;
  engine: TemplateEngine;
  busy: boolean;
  onCreate: (t: BotTemplate) => void;
  onCustomize: () => void;
  search: BotsNewSearch;
  setSearch: (
    patch: Partial<Record<keyof BotsNewSearch, string | undefined>>,
    options?: { replace?: boolean },
  ) => void;
  /** The person's Chief is adapting a marketplace bot. */
  adapting: boolean;
  onAdapt: (id: string) => void;
}) {
  const { t } = useTranslation(["bots"]);
  const grok = search.source === "grok";
  const copying = isUuid(origin);
  const haveOwn = useBots([], MINE).bots.length > 0;
  const found = templateById(origin);
  const chosen = found && shownTemplate(found);
  const previewRef = useRef<HTMLElement>(null);
  const chosenId = found?.id;
  const shown = useRef(chosenId);
  useEffect(() => {
    // Below the lg breakpoint the preview sits under the gallery: bring it into view when the choice changes.
    if (chosenId && shown.current !== chosenId && !window.matchMedia("(min-width: 1024px)").matches)
      previewRef.current?.scrollIntoView({ block: "nearest" });
    shown.current = chosenId;
  }, [chosenId]);
  const { catalog } = usePlugins(() => {});
  // A suggestion this install's catalog does not know is left out; a required one stays, because hiding it would hide the requirement.
  const tools = chosen
    ? templateTools(chosen).flatMap((tool) => {
        const meta = catalog?.find((c) => c.id === tool.id);
        return meta || tool.need === "required"
          ? [{ id: tool.id, name: meta?.name ?? tool.id, why: tool.why, need: tool.need }]
          : [];
      })
    : [];
  return (
    <Guided
      good={
        grok
          ? [t("start.grokGood.open"), t("start.grokGood.read")]
          : [t("start.good.template"), t("start.good.copy")]
      }
      bad={
        grok
          ? [t("start.grokBad.routines"), t("start.grokBad.trust")]
          : [t("start.bad.oneBot"), t("start.bad.asIs")]
      }
      aside={
        grok ? (
          search.grok ? (
            <GrokPreviewPanel id={search.grok} busy={adapting} onAdapt={onAdapt} />
          ) : undefined
        ) : chosen ? (
          <aside
            ref={previewRef}
            aria-label={t("start.chosenTemplate")}
            className="xl:sticky xl:top-8 xl:self-start"
          >
            <TemplatePreview
              template={chosen}
              engine={engine}
              tools={tools}
              busy={busy}
              onCreate={() => onCreate(found!)}
              onCustomize={onCustomize}
            />
          </aside>
        ) : undefined
      }
    >
      <SourceTabs
        value={grok ? "grok" : "templates"}
        onChange={(s) => setSearch({ source: s === "grok" ? "grok" : undefined })}
      />
      {grok ? (
        <GrokCatalog
          q={search.q ?? ""}
          category={search.category ?? ""}
          picked={search.grok}
          onQuery={(q) => setSearch({ q: q || undefined }, { replace: true })}
          onCategory={(category) => setSearch({ category: category || undefined })}
          onPick={(id) => setSearch({ grok: id })}
        />
      ) : (
        <div role="radiogroup" aria-label={t("start.starting")} className="space-y-8">
          <Group label={t("start.fromTemplate")} hint={t("start.fromTemplateHint")}>
            <div className="space-y-6">
              {TEMPLATE_CATEGORIES.map((c) => (
                <section key={c.id} aria-label={t(c.labelKey)} className="space-y-2">
                  <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t(c.labelKey)}
                  </h4>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3">
                    {BOT_TEMPLATES.filter((item) => item.category === c.id)
                      .map(shownTemplate)
                      .map((item) => (
                        <Choice
                          key={item.id}
                          name="origin"
                          value={item.id}
                          checked={origin === item.id}
                          onSelect={onChoose}
                          title={item.title}
                          art={
                            <BotAvatar
                              bot={{ id: item.id, avatar: item.avatar }}
                              size={44}
                              square
                              className="shrink-0"
                            />
                          }
                        >
                          {item.description}
                        </Choice>
                      ))}
                  </div>
                </section>
              ))}
            </div>
          </Group>
          <Group label={t("start.fromScratch")}>
            <Choice
              name="origin"
              value="blank"
              checked={origin === "blank"}
              onSelect={onChoose}
              art={<ArtTile icon={FilePlusIcon} tint="bg-muted text-muted-foreground" />}
              title={t("start.blank")}
            >
              {t("start.blankHint")}
            </Choice>
          </Group>
          {haveOwn && (
            <Group label={t("start.copy")} hint={t("start.copyHint")}>
              <div className="max-w-md">
                <SearchBotSelect
                  label={t("start.botToCopy")}
                  placeholder={t("start.chooseBot")}
                  filters={MINE}
                  value={copying ? origin : ""}
                  onChange={(botId) => botId && onChoose(botId)}
                />
              </div>
            </Group>
          )}
        </div>
      )}
    </Guided>
  );
}

export function IdentityStep({
  draft,
  set,
  avatar,
  setAvatar,
  kind,
  roleChoices,
  tips,
  visibility = "offered",
}: {
  draft: Draft;
  set: (p: Partial<Draft>) => void;
  avatar: AvatarValue | null;
  setAvatar: (v: AvatarValue | null) => void;
  kind?: "chief" | "specialist";
  tips?: Tips;
  /** `fixed`: who may chat with this bot is not a choice here (a Chief is its owner's). */
  visibility?: "offered" | "fixed";
  /** The roles of the company chart: one click fills the Role field. Given to a person who joined a company that drew its chart. */
  roleChoices?: readonly string[];
}) {
  const { t } = useTranslation(["bots", "botSharing"]);
  return (
    <Guided
      tips={tips}
      good={[
        t("identity.good.name"),
        t("identity.good.description"),
        t("identity.good.visibility"),
      ]}
      bad={[t("identity.bad.generic"), t("identity.bad.empty")]}
    >
      <div className="grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Input
          title={t("identity.name")}
          value={draft.name}
          onChange={(e) => set({ name: e.target.value })}
          maxLength={80}
          required
          placeholder={t("identity.namePlaceholder")}
        />
        <Input
          title={t("identity.description")}
          required={false}
          value={draft.description}
          onChange={(e) => set({ description: e.target.value })}
          maxLength={2048}
          placeholder={t("identity.descriptionPlaceholder")}
        />
      </div>
      <div className="max-w-md space-y-1">
        <Input
          title={t("identity.role")}
          required={false}
          value={draft.role ?? ""}
          onChange={(e) => set({ role: e.target.value })}
          maxLength={BOT_ROLE_MAX}
          placeholder={shownBotRole({
            description: draft.description,
            ...(kind ? { kind } : {}),
          })}
        />
        <p className="text-xs text-pretty text-muted-foreground">{t("identity.roleHelp")}</p>
        {roleChoices && roleChoices.length > 0 && (
          <div role="group" aria-label={t("identity.companyRoles")} className="space-y-1 pt-1">
            <p className="text-xs font-medium text-muted-foreground">
              {t("identity.companyRoles")}
            </p>
            <div className="flex flex-wrap gap-2">
              {roleChoices.map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={draft.role === r}
                  onClick={() => set({ role: r })}
                  className={`min-h-6 rounded-full border px-3 py-1 text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${draft.role === r ? "border-primary bg-primary/[0.06]" : ""}`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <Group label={t("identity.picture")}>
        <BotAvatarPicker botId="new-bot" kind={kind} value={avatar} onChange={setAvatar} />
      </Group>
      {visibility === "offered" && (
        <Group label={t("identity.who")}>
          <VisibilityChoice value={draft.visibility} onChange={(v) => set({ visibility: v })} />
          {draft.visibility === "people" && (
            <PeoplePicker
              chosen={draft.shareWith}
              onChange={(ids) => set({ shareWith: ids })}
              hideYou
            />
          )}
        </Group>
      )}
    </Guided>
  );
}

export function EngineStep({
  draft,
  set,
  effort,
  setEffort,
  tips,
}: {
  draft: Draft;
  set: (p: Partial<Draft>) => void;
  tips?: Tips;
  /** The thinking level. Empty = the engine's default. Given only where it can be saved with the bot. */
  effort?: string;
  setEffort?: (v: string) => void;
}) {
  const { t } = useTranslation(["bots"]);
  const pick = (h: string) =>
    set({ harness: h, model: isAllowedModel(h, draft.model) ? draft.model : "" });
  const takesModel = draft.harness !== "fixture";
  const levels = thinkingOptions(draft.harness);
  const takesEffort = levels.length > 0 && setEffort !== undefined;
  // Only what this server has is offered; with nothing installed, Claude Code stays so there is something to set up.
  const engines = useEngineChoices([draft.harness], "claude-code");
  const listed = new Set(engines.map((e) => e.value));
  const primary = PRIMARY_HARNESSES.filter((h) => listed.has(h.id));
  const others = engines.filter((e) => !PRIMARY_HARNESSES.some((p) => p.id === e.value));
  return (
    <Guided
      tips={tips}
      good={[t("engine.good.claude"), t("engine.good.fixture"), t("engine.good.model")]}
      bad={[t("engine.bad.fixture"), t("engine.bad.biggest")]}
    >
      <div role="radiogroup" aria-label={t("engine.label")}>
        <div className="grid gap-3 sm:grid-cols-2">
          {primary.map((h) => (
            <Choice
              key={h.id}
              name="harness"
              value={h.id}
              checked={draft.harness === h.id}
              onSelect={pick}
              title={
                <span className="flex items-center gap-2">
                  <EngineLogo harness={h.id} />
                  {"nameKey" in h ? t(h.nameKey) : h.name}
                  {"badgeKey" in h && <Badge tone="success">{t(h.badgeKey)}</Badge>}
                </span>
              }
            >
              {t(h.blurbKey)}
            </Choice>
          ))}
        </div>
      </div>
      {(takesModel || takesEffort) && (
        <section
          aria-label={t("engine.settings", { engine: draft.harness })}
          className="mt-6 space-y-3 rounded-lg border bg-card p-4"
        >
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <EngineLogo harness={draft.harness} />
            {t("engine.modelAndThinking")}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {takesModel &&
              (draft.harness === "ag-ui" ? (
                <AguiAgentSelect value={draft.model} onChange={(model) => set({ model })} />
              ) : (
                <Select
                  title={t("engine.model")}
                  required={false}
                  value={draft.model}
                  onChange={(e) => set({ model: e.target.value })}
                  options={modelOptions(draft.harness, draft.model)}
                />
              ))}
            {takesEffort && (
              <Select
                title={t("engine.thinking")}
                required={false}
                value={thinkingFor(draft.harness, effort) ?? ENGINE_DEFAULT}
                onChange={(e) => setEffort(e.target.value)}
                options={levels}
              />
            )}
          </div>
          {takesEffort && (
            <p className="text-xs text-pretty text-muted-foreground">{t("engine.thinkingHelp")}</p>
          )}
        </section>
      )}
      {others.length > 0 && (
        <AdvancedSection
          {...(others.some((e) => e.value === draft.harness) ? { defaultOpen: true } : {})}
          className="mt-6"
        >
          <Group label={t("engine.more")} hint={t("engine.moreHint")}>
            <div role="radiogroup" aria-label={t("engine.other")} className="flex flex-wrap gap-2">
              {others.map((e) => (
                <label
                  key={e.value}
                  className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring ${draft.harness === e.value ? "border-primary bg-primary/[0.06] text-foreground" : "text-muted-foreground hover:border-foreground/25 hover:text-foreground"}`}
                >
                  <input
                    type="radio"
                    name="harness"
                    value={e.value}
                    checked={draft.harness === e.value}
                    onChange={() => pick(e.value)}
                    className="sr-only"
                  />
                  <EngineLogo harness={e.value} size={14} />
                  {e.label}
                  {e.note && <span className="text-xs">{e.note}</span>}
                </label>
              ))}
            </div>
          </Group>
        </AdvancedSection>
      )}
    </Guided>
  );
}

export function InstructionsStep({
  draft,
  set,
  avatar,
  interview,
  setInterview,
  checks,
}: {
  draft: Draft;
  set: (p: Partial<Draft>) => void;
  avatar: AvatarValue | null;
  interview: InterviewState;
  setInterview: (s: InterviewState | ((s: InterviewState) => InterviewState)) => void;
  checks: ReturnType<typeof reviewInstructions>;
}) {
  const { chief } = useChief();
  const hasDraft = draft.instructions.trim().length > 0 || draft.personality.trim().length > 0;
  return (
    <div className="h-[min(44rem,76dvh)] min-h-0 text-sm">
      <InstructionsInterview
        interviewer={draft.harness === "decision" ? chief : undefined}
        engine={{
          harness: draft.harness,
          model: draft.model || null,
          name: draft.name,
          description: draft.description,
          avatar,
        }}
        state={interview}
        setState={setInterview}
        draft={{
          personality: draft.personality,
          instructions: draft.instructions,
          outputStyle: draft.outputStyle,
        }}
        footer={
          hasDraft || interview.manual ? (
            <ConfigPreview
              draft={draft}
              set={set}
              avatar={avatar}
              interview={interview}
              checks={checks}
            />
          ) : undefined
        }
        onDraft={(d) =>
          set({
            instructions: d.instructions,
            ...(d.personality !== undefined ? { personality: d.personality } : {}),
            ...(d.outputStyle ? { outputStyle: d.outputStyle, outputStyleId: null } : {}),
          })
        }
      />
    </div>
  );
}

/** The bot's configuration as it stands, inside the setup chat after the questions: it updates while the person talks. */
export function ConfigPreview({
  draft,
  set,
  avatar,
  interview,
  checks,
}: {
  draft: Draft;
  set: (p: Partial<Draft>) => void;
  avatar: AvatarValue | null;
  interview: InterviewState;
  checks: ReturnType<typeof reviewInstructions>;
}) {
  const { t } = useTranslation(["bots"]);
  const { bots } = useBots();
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState(false);
  const actions = useMemo(
    () => (interview.summary.length ? interview.summary : extractActions(draft.instructions)),
    [interview.summary, draft.instructions],
  );
  const hasDraft = draft.instructions.trim().length > 0 || draft.personality.trim().length > 0;
  const edit = editing || interview.manual;
  const score = reviewScore(checks);
  const todo = checks.filter((c) => !c.ok);
  return (
    <section
      aria-label={t("preview.label")}
      className="mx-4 mb-4 overflow-hidden rounded-lg border bg-background"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <BotAvatar bot={{ id: "new-bot", avatar }} size={24} square className="shrink-0" />
        <h2 className="min-w-0 flex-1 truncate text-base font-bold leading-tight">
          {draft.name.trim() || t("newBot")}
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {t("preview.label")}
          </span>
        </h2>
        {interview.status === "thinking" && (
          <span role="status" className="text-xs text-muted-foreground">
            {t("preview.updating")}
          </span>
        )}
        {(hasDraft || interview.manual) && (
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing((e) => !e)}>
            <PencilLineIcon className="size-4" aria-hidden="true" />
            {edit ? t("preview.doneEditing") : t("preview.editText")}
          </Button>
        )}
      </header>
      <div className="space-y-6 p-4">
        {hasDraft || interview.manual ? (
          <>
            {actions.length > 0 && (
              <section aria-label={t("preview.willDo")} className="space-y-2">
                <h3 className="text-base font-semibold">{t("preview.willDoTitle")}</h3>
                <ul className="grid gap-2">
                  {actions.map((a, i) => (
                    <li key={i} className="flex gap-2 rounded-lg border bg-card p-3 text-pretty">
                      <CheckIcon
                        className="mt-0.5 size-4 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                      <span>{a}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {edit ? (
              <div className="space-y-6">
                <MentionTextarea
                  title={t("preview.personality")}
                  required={false}
                  bots={bots}
                  value={draft.personality}
                  onChange={(personality) => set({ personality })}
                  rows={4}
                  maxLength={4096}
                  placeholder={t("preview.personalityPlaceholder")}
                />
                <MentionTextarea
                  title={t("preview.instructions")}
                  required={false}
                  bots={bots}
                  value={draft.instructions}
                  onChange={(instructions) => set({ instructions })}
                  rows={14}
                  maxLength={16384}
                  placeholder={t("preview.instructionsPlaceholder")}
                />
              </div>
            ) : (
              <div className="space-y-4">
                <article
                  aria-label={t("preview.personality")}
                  className="rounded-lg border bg-card p-4"
                >
                  <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("preview.personality")}
                  </h3>
                  {draft.personality.trim() ? (
                    <Response text={draft.personality} />
                  ) : (
                    <p className="text-muted-foreground">{t("preview.notSet")}</p>
                  )}
                </article>
                <article
                  aria-label={t("preview.instructions")}
                  className="rounded-lg border bg-card p-4"
                >
                  <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("preview.instructions")}
                  </h3>
                  {draft.instructions.trim() ? (
                    <Response text={draft.instructions} />
                  ) : (
                    <p className="text-muted-foreground">{t("preview.notSet")}</p>
                  )}
                </article>
              </div>
            )}
            <div className="text-xs text-muted-foreground">
              <p className="flex flex-wrap items-center gap-x-2">
                <span>
                  {t("preview.quality", {
                    good: checks.length - todo.length,
                    total: checks.length,
                    score,
                  })}
                </span>
                <button
                  type="button"
                  aria-expanded={details}
                  onClick={() => setDetails((d) => !d)}
                  className="underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {details
                    ? t("preview.hideDetails")
                    : todo.length
                      ? t("preview.seeToImprove", { number: todo.length })
                      : t("preview.seeDetails")}
                </button>
              </p>
              {details && (
                <div className="mt-3 max-w-md text-sm">
                  <ReviewCard checks={checks} />
                </div>
              )}
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">{t("preview.waiting")}</p>
        )}
        <section aria-label={t("preview.outputStyle")} className="space-y-3">
          <div>
            <h3 className="text-base font-semibold">{t("preview.outputStyle")}</h3>
            <p className="text-muted-foreground">{t("preview.outputStyleHint")}</p>
          </div>
          <OutputStylePicker
            name="output-style-new-bot"
            value={{ outputStyle: draft.outputStyle, outputStyleId: draft.outputStyleId }}
            onChange={set}
          />
        </section>
      </div>
    </section>
  );
}

function ReviewCard({ checks }: { checks: ReturnType<typeof reviewInstructions> }) {
  const { t } = useTranslation(["bots"]);
  const score = reviewScore(checks);
  const tone = score >= 85 ? "success" : score >= 55 ? "warn" : "danger";
  return (
    <section aria-label={t("checks.label")} className="rounded-lg border bg-card p-4 text-sm">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="font-medium">{t("checks.title")}</h3>
        <span className="text-xs tabular-nums text-muted-foreground">
          {t("checks.count", { good: checks.filter((c) => c.ok).length, total: checks.length })}
        </span>
      </div>
      <Progress className="mb-4" label={t("checks.meter")} value={score} tone={tone} />
      <ul className="space-y-3">
        {checks.map((c) => (
          <li key={c.id} className="flex gap-2">
            {c.ok ? (
              <IconHint label={t("checks.good")}>
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" />
              </IconHint>
            ) : (
              <IconHint label={t("checks.needsWork")}>
                <WarningCircleIcon className="mt-0.5 size-4 shrink-0 text-warn" />
              </IconHint>
            )}
            <div className="min-w-0">
              <p className={c.ok ? "text-muted-foreground" : "font-medium"}>{c.label}</p>
              {!c.ok && <p className="text-xs text-pretty text-muted-foreground">{c.fix}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One line of the review: what was chosen, and a button that jumps back to the step that sets it. */
function ReviewRow({
  label,
  step,
  onEdit,
  children,
}: {
  label: string;
  step: number;
  onEdit: (step: number) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation(["bots", "common"]);
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-start gap-3 py-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
      {/* No hint: it shows the text Edit. */}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label={t("review.edit", { field: label.toLocaleLowerCase(intlLocale()) })}
        onClick={() => onEdit(step)}
      >
        {t("common:edit")}
      </Button>
    </div>
  );
}

export function ReviewStep({
  draft,
  checks,
  onEdit,
  template,
}: {
  draft: Draft;
  checks: ReturnType<typeof reviewInstructions>;
  onEdit: (step: number) => void;
  /** The template the draft started from: its computer use and code access are applied when the bot is created. */
  template?: BotTemplate;
}) {
  const { t } = useTranslation(["bots", "botSharing", "engineAccounts"]);
  const idx = (id: (typeof STEPS)[number]["id"]) => STEPS.findIndex((s) => s.id === id);
  const missing = checks.filter((c) => !c.ok);
  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_20rem] xl:gap-12">
      <div className="min-w-0 space-y-6 text-sm">
        <dl className="divide-y border-y">
          <ReviewRow label={t("review.name")} step={idx("identity")} onEdit={onEdit}>
            <span className="font-medium">{draft.name}</span>
          </ReviewRow>
          <ReviewRow label={t("review.description")} step={idx("identity")} onEdit={onEdit}>
            {draft.description || <span className="text-muted-foreground">{t("review.none")}</span>}
          </ReviewRow>
          <ReviewRow label={t("review.visibility")} step={idx("identity")} onEdit={onEdit}>
            {t(`botSharing:choice.${draft.visibility}`)}
            {draft.visibility === "people" && (
              <span className="text-muted-foreground">
                {` · ${t("botSharing:review.people", { count: draft.shareWith.length })}`}
              </span>
            )}
          </ReviewRow>
          <ReviewRow label={t("review.engine")} step={idx("engine")} onEdit={onEdit}>
            {draft.harness === "ag-ui" ? (
              // The agent by its name, never its id.
              <>
                {`${t("engineAccounts:engine.agui")} · `}
                <AguiAgentName id={draft.model} />
              </>
            ) : (
              `${draft.harness === "fixture" ? t("engine.fixture") : draft.harness}${draft.model ? ` · ${draft.model}` : ""}`
            )}
          </ReviewRow>
          <ReviewRow label={t("review.personality")} step={idx("instructions")} onEdit={onEdit}>
            {draft.personality ? (
              <span className="line-clamp-3 whitespace-pre-wrap">{draft.personality}</span>
            ) : (
              <span className="text-muted-foreground">{t("review.empty")}</span>
            )}
          </ReviewRow>
          <ReviewRow label={t("review.instructions")} step={idx("instructions")} onEdit={onEdit}>
            {draft.instructions ? (
              <span className="line-clamp-6 whitespace-pre-wrap">{draft.instructions}</span>
            ) : (
              <span className="text-muted-foreground">{t("review.empty")}</span>
            )}
          </ReviewRow>
          <ReviewRow label={t("review.outputStyle")} step={idx("instructions")} onEdit={onEdit}>
            {styleLabel(draft.outputStyle)}
          </ReviewRow>
          {template &&
            templateAccess(template).map((x) => (
              <div
                key={x.label}
                className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 py-3"
              >
                <dt className="text-muted-foreground">{x.label}</dt>
                <dd className="min-w-0 break-words">
                  {x.value}
                  <span className="ml-2 text-xs text-muted-foreground">
                    {t("review.fromTemplate", { name: template.title })}
                  </span>
                </dd>
              </div>
            ))}
        </dl>
        {draft.harness === "fixture" && <Alert theme="warn">{t("review.fixture")}</Alert>}
        {missing.length > 0 && (
          <p className="text-muted-foreground">
            {t("review.suggestionsLeft", { count: missing.length })}
          </p>
        )}
      </div>
      <aside className="self-start xl:sticky xl:top-8">
        <ReviewCard checks={checks} />
      </aside>
    </div>
  );
}

export function PluginsStep({
  bot,
  bots,
  onBotChange,
  notify,
  template,
}: {
  bot: Bot;
  bots: Bot[];
  onBotChange: (b: Bot) => void;
  notify: (m: string) => void;
  template?: BotTemplate;
}) {
  const { t } = useTranslation(["bots"]);
  const plugins = registeredBotSections().find((s) => s.id === "plugins");
  const { catalog } = usePlugins(() => {});
  const wanted = template
    ? templateTools(template).flatMap((tool) => {
        const meta = catalog?.find((c) => c.id === tool.id);
        return meta || tool.need === "required"
          ? [{ id: tool.id, name: meta?.name ?? tool.id, why: tool.why, need: tool.need }]
          : [];
      })
    : [];
  return (
    <Guided
      good={[t("plugins.good.only"), t("plugins.good.name")]}
      bad={[t("plugins.bad.every"), t("plugins.bad.write")]}
    >
      {template && wanted.length > 0 && (
        <section aria-label={t("plugins.forTemplate")} className="rounded-lg border bg-card p-4">
          <h3 className="mb-2 font-medium">
            {wanted.some((tool) => tool.need === "required")
              ? t("plugins.needs", { name: template.title })
              : t("plugins.worksWith", { name: template.title })}
          </h3>
          <ul className="space-y-2">
            {wanted.map((tool) => (
              <li key={tool.id} className="flex flex-wrap items-baseline gap-x-2">
                <strong className="font-medium">{tool.name}</strong>
                {tool.need === "required" && <Badge tone="warning">{t("plugins.required")}</Badge>}
                <span className="text-muted-foreground">{tool.why}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">{t("plugins.install")}</p>
        </section>
      )}
      {plugins?.render({ bot, bots, onBotChange, notify })}
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey="plugins.more"
          components={{
            studio: (
              <Link
                to="/studio/$tab"
                params={{ tab: "plugins" }}
                className="underline underline-offset-2"
              />
            ),
          }}
        />
      </p>
    </Guided>
  );
}

/** A folded section of optional setup: its title, why you would want it, and the controls. It starts folded for everyone: the step is the "skip it unless you need it" one. */
function ExtraSection({
  title,
  why,
  children,
}: {
  title: string;
  why: string;
  children: ReactNode;
}) {
  return (
    <AdvancedSection title={title} defaultOpen={false}>
      <p className="text-xs text-pretty text-muted-foreground">{why}</p>
      {children}
    </AdvancedSection>
  );
}

function ExtrasStep({
  bot,
  bots,
  onBotChange,
}: {
  bot: Bot;
  bots: Bot[];
  onBotChange: (b: Bot) => void;
}) {
  const { t } = useTranslation(["bots"]);
  const computer = registeredBotSections().find((s) => s.id === "computer");
  return (
    <Guided
      good={[t("extras.good.off"), t("extras.good.hooks")]}
      bad={[t("extras.bad.desktop"), t("extras.bad.routing")]}
    >
      <div className="space-y-3">
        {computer && (
          <ExtraSection title={t("extras.computer")} why={t("extras.computerWhy")}>
            {computer.render({ bot, bots, onBotChange, notify: () => {} })}
          </ExtraSection>
        )}
        <ExtraSection title={t("extras.hooks")} why={t("extras.hooksWhy")}>
          <BotHooks bot={bot} />
        </ExtraSection>
        <ExtraSection title={t("extras.routing")} why={t("extras.routingWhy")}>
          <BotDecision bot={bot} />
        </ExtraSection>
      </div>
    </Guided>
  );
}

function DoneStep({
  bot,
  draft,
  checks,
  template,
}: {
  bot: Bot;
  draft: Draft;
  checks: ReturnType<typeof reviewInstructions>;
  template?: BotTemplate;
}) {
  const { t } = useTranslation(["bots"]);
  const first = draft.instructions ? extractActions(draft.instructions)[0] : undefined;
  const left = checks.filter((c) => !c.ok).length;
  const tips = [
    {
      title: t("done.mainJob"),
      body: first ? t("done.exercise", { action: first }) : t("done.mainJobBody"),
    },
    { title: t("done.edgeCase"), body: t("done.edgeCaseBody") },
    {
      title: t("done.iterate"),
      body: left === 0 ? t("done.passed") : t("done.remain", { count: left }),
    },
  ];
  return (
    <div className="space-y-8 text-sm">
      <div className="flex items-center gap-4">
        <BotAvatar bot={bot} size={56} square />
        <div>
          <p className="text-lg font-semibold">{bot.name}</p>
          <p className="text-muted-foreground">{bot.description || t("done.ready")}</p>
        </div>
      </div>
      {template && (
        <section aria-label={t("done.tryAsking")} className="space-y-2">
          <h3 className="font-medium">{t("done.tryAsking")}</h3>
          <ul className="space-y-1.5 text-pretty text-muted-foreground">
            {template.starters.map((q) => (
              <li key={q}>“{q}”</li>
            ))}
          </ul>
        </section>
      )}
      <ol className="grid gap-x-8 divide-y border-y lg:grid-cols-3 lg:divide-y-0">
        {tips.map((tip, i) => (
          <li key={tip.title} className="flex gap-3 py-3">
            <span
              aria-hidden="true"
              className="grid size-5 shrink-0 place-items-center rounded-full text-xs tabular-nums ring-1 ring-border"
            >
              {i + 1}
            </span>
            <div>
              <p className="font-medium">{tip.title}</p>
              <p className="text-pretty text-muted-foreground">{tip.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

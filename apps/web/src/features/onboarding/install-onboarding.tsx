import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { thinkingFor, thinkingLevels } from "@zetta/harness/models";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { ACCOUNT_ENGINE_LABELS, isAccountEngine } from "@zetta/core/engine-accounts";

import { Button } from "@/components/ui";
import { Logo } from "@/components/logo";
import { ModeToggle } from "@/components/mode-toggle";
import UserMenu from "@/components/user-menu";
import { useTranslation } from "@/i18n";
import { invalidateAuthGuard } from "@/lib/auth-guard";
import { getIdentityError, identityClient, isRootIdentity } from "@/lib/identity-client";
import { type Draft } from "../bots/bot-onboarding";
import { LayaSwitch } from "../studio/laya-switch";
import { Plugins } from "../studio/plugins";
import type { PluginsSearch } from "../studio/plugins-filters";
import { reviewInstructions } from "../bots/instruction-review";
import type { Interview } from "../bots/instructions-interview";
import { FRESH_INTERVIEW, isFinished, type InterviewState } from "../bots/interview-flow";
import { isAllowedModel } from "../chat/bot-presets";
import { call, chatClient, errorMessage, type Bot } from "../chat/chat-client";
import { refreshBots } from "../chat/bot-cache";
import { botQueries } from "../chat/use-bots";
import { Composer } from "../chat/composer";
import { flatItems } from "@/lib/page";
import { claudeApi } from "../claude/claude-api";
import { EngineAccountArea } from "../engine-accounts/agent-accounts";
import { useEngineChoices } from "../engine-accounts/engine-choices";
import { EngineInstallFor } from "../engine-accounts/engine-setup";
import { orgQueries } from "../org/org-api";
import { type AvatarValue } from "@/components/bot-avatar";
import {
  askOptions,
  checkAnswer,
  engineName,
  fieldOf,
  firstPromptOf,
  isMemberStep,
  isPromptId,
  keyHelp,
  MASKED,
  matchChoice,
  neighbour,
  onboardingLines,
  promptsFor,
  questionsFor,
  stepOf,
  type Answers,
  type Facts,
  type PromptId,
  type Try,
} from "./chat-flow";
import { installationApi, installationQueries, type NetworkMode } from "./installation-api";
import { InstructionsChapter } from "./instructions-chapter";
import { ActionCard, KeyCard, ModelFields, PasswordCard, PictureField } from "./onboarding-cards";
import { OnboardingProgress } from "./onboarding-progress";
import { OnboardingThread, typingPause } from "./onboarding-thread";
import { PRE_ACCOUNT_STEPS, type OnboardingStep } from "./steps";

const STORE = "zetta.onboarding";
/** The Chief's answers that are not saved on the server until the personality step ends. */
type ChiefAnswers = Pick<Draft, "name" | "description" | "role" | "harness" | "model">;
/**
 * What this tab remembers so a refresh continues at the same question. Never a password; the setup key only until the account exists.
 * Removed when the setup ends.
 */
type Stored = {
  key: string;
  mode: NetworkMode;
  url: string;
  name: string;
  email: string;
  prompt: PromptId | "";
  /** The bot these answers are about: another person's answers in the same tab are not used. */
  bot: string;
  chief: ChiefAnswers | null;
  effort: string;
};
const EMPTY: Stored = {
  key: "",
  mode: "local",
  url: "",
  name: "",
  email: "",
  prompt: "",
  bot: "",
  chief: null,
  effort: "",
};
const text = (value: unknown) => (typeof value === "string" ? value : "");
/** The setup key in an address like `/onboarding#key=...` (the desktop app opens its own server that way), or "". */
export function keyFromHash(hash: string): string {
  const key = new URLSearchParams(hash.replace(/^#/, "")).get("key");
  return key?.trim() ?? "";
}
function readStored(): Stored {
  const fromHash = typeof window === "undefined" ? "" : keyFromHash(window.location.hash);
  if (fromHash) {
    // Taken from the address once, then kept for this tab only; the address no longer shows it.
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    const stored: Stored = { ...EMPTY, key: fromHash };
    writeStored(stored);
    return stored;
  }
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
    if (raw && typeof raw === "object") {
      const r = raw as Record<string, unknown>;
      const c =
        r.chief && typeof r.chief === "object" ? (r.chief as Record<string, unknown>) : null;
      return {
        key: text(r.key),
        mode: r.mode === "network" ? "network" : "local",
        url: text(r.url),
        name: text(r.name),
        email: text(r.email),
        prompt: isPromptId(r.prompt) ? r.prompt : "",
        bot: text(r.bot),
        chief:
          c && text(c.harness)
            ? {
                name: text(c.name),
                description: text(c.description),
                role: text(c.role),
                harness: text(c.harness),
                model: text(c.model),
              }
            : null,
        effort: text(r.effort),
      };
    }
  } catch {}
  return EMPTY;
}
// Opened at its network address (after `bun run setup --mode lan`): that address is the one other devices use.
function networkOrigin(): string {
  const { protocol, hostname, origin } = window.location;
  return protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)
    ? origin
    : "";
}
function writeStored(value: Stored | null) {
  try {
    if (value) sessionStorage.setItem(STORE, JSON.stringify(value));
    else sessionStorage.removeItem(STORE);
  } catch {}
}

/** A call to the identity service; its failure is said in that service's own words. */
const identity = <T,>(request: Promise<T>): Promise<T> =>
  request.catch((e: unknown) => {
    throw new Error(getIdentityError(e));
  });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const short = (value: string, max = 40) =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
const QUIET =
  "inline-flex min-h-6 items-center gap-1 rounded-md underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";
/** A quick answer of a question: what the card shows, and what picking it (or typing it) does. */
type Choice = { label: string; onPick: () => void };

const draftOf = (b: Bot): Draft => ({
  name: b.name,
  description: b.description,
  role: b.role ?? "",
  harness: b.harness,
  model: b.model ?? "",
  personality: b.personality,
  instructions: b.instructions,
  outputStyle: b.outputStyle ?? "default",
  outputStyleId: b.outputStyleId ?? null,
  visibility: "private",
  shareWith: [],
});

export function InstallOnboarding({ requested }: { requested?: OnboardingStep | undefined }) {
  const { t } = useTranslation(["onboarding", "common"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  // The step the address asked for when the page opened.
  const [wanted] = useState(requested);
  const [prompt, setPrompt] = useState<PromptId | null>(null);
  const [member, setMember] = useState(false);
  // A person who joined a company that drew its chart picks their Chief's role from the chart's own titles.
  const orgView = useQuery({ ...orgQueries.get(), enabled: member }).data;
  const roleChoices = useMemo(
    () => [...new Set((orgView?.positions ?? []).map((p) => p.title.trim()).filter(Boolean))],
    [orgView],
  );
  const [busy, setBusy] = useState(false);
  /** Why the page could not open, and a number that asks it to try again. */
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  /** What was said about each question before its answer: wrong answers, help, failures. */
  const [tries, setTries] = useState<Partial<Record<PromptId, Try[]>>>({});
  const [typing, setTyping] = useState<"on" | "off">("off");
  const [closing, setClosing] = useState<"on" | "off">("off");
  // A setup step, not a page of its own: the plugin filters stay in this state, not in the address.
  const [pluginsSearch, setPluginsSearch] = useState<PluginsSearch>({});
  const [catalog, setCatalog] = useState<"closed" | "open">("closed");
  const [choosing, setChoosing] = useState<"no" | "yes">("no");
  /** The server asked for a restart after the network choice. */
  const [restart, setRestart] = useState<"needed">();
  // The network choice as the server saved it: what the conversation repeats back after a refresh.
  const [network, setNetwork] = useState<Answers["network"]>();
  /** What the person said to answer each question, word for word. */
  const [said, setSaid] = useState<Partial<Record<PromptId, string>>>({});
  /** The chat's text box, and a count of what was sent (the list returns to the newest message on each). */
  /** The quick answers each answered question had, so its card stays in the conversation. */
  const [asked, setAsked] = useState<Partial<Record<PromptId, string[]>>>({});
  const offeredNow = useRef<string[]>([]);
  /** Which answers of a long list the question card shows. */
  const [more, setMore] = useState<{ prompt?: PromptId; from: number }>({ from: 0 });
  const [interviewStatus, setInterviewStatus] = useState({ progress: "", placeholder: "" });
  const [box, setBox] = useState("");
  const [sent, setSent] = useState(0);
  const [boxFocus, setBoxFocus] = useState(0);
  // The interview of the personality step lives in its own part of the page; what is typed in the text box is sent to it from here.
  const interviewHandle = useRef<Interview | null>(null);

  // The key is sent with the first sign-up and dropped afterwards.
  const [stored] = useState(readStored);
  const [setupKey, setSetupKey] = useState(stored.key);
  const [mode, setMode] = useState<NetworkMode>(stored.mode);
  const [publicUrl, setPublicUrl] = useState(() => stored.url || networkOrigin());
  const [account, setAccount] = useState({ name: stored.name, email: stored.email });
  /** The account exists, even when what follows it (the network choice, the Chief) has not worked yet. */
  const made = useRef<"no" | "yes">("no");

  const [chief, setChief] = useState<Bot>();
  /** The Chief's thinking level; empty = the engine's default. Saved with the Chief, which is the first moment it exists. */
  const [effort, setEffort] = useState(stored.effort);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [avatar, setAvatar] = useState<AvatarValue | null>(null);
  const [interview, setInterview] = useState<InterviewState>(FRESH_INTERVIEW);
  const checks = useMemo(
    () => reviewInstructions(draft?.personality ?? "", draft?.instructions ?? ""),
    // `t` changes with the language: the checks' text is built again.
    [draft?.personality, draft?.instructions, t],
  );
  const harness = draft?.harness ?? "fixture";
  const engines = useEngineChoices(draft ? [draft.harness] : [], "claude-code");

  const facts: Facts = {
    who: member ? "member" : "admin",
    network: mode,
    roles: roleChoices.length > 0 ? "some" : "none",
    harness,
  };

  // The step lives in the URL (?step=) so a refresh resumes here; the question inside the step is remembered by this tab.
  const show = (to: PromptId) => {
    setPrompt(to);
    void navigate({ to: "/onboarding", search: { step: stepOf(to) }, replace: true });
  };

  useEffect(() => {
    if (!prompt) return;
    writeStored({
      key: setupKey,
      mode,
      url: publicUrl,
      name: account.name,
      email: account.email,
      prompt,
      bot: chief?.id ?? "",
      chief: draft
        ? {
            name: draft.name,
            description: draft.description,
            role: draft.role ?? "",
            harness: draft.harness,
            model: draft.model,
          }
        : null,
      effort,
    });
  }, [setupKey, mode, publicUrl, account.name, account.email, prompt, chief?.id, draft, effort]);

  async function loadChief(): Promise<Bot> {
    // Fresh on purpose: the Chief was just created, so a cached list may not hold it.
    const answer = await qc.fetchInfiniteQuery({
      ...botQueries.list({ kind: "chief" }),
      staleTime: 0,
    });
    const found = flatItems(answer)[0];
    if (!found) throw new Error(t("page.chiefMissing"));
    setChief(found);
    // What the person already answered about this Chief in this tab comes back after a refresh.
    setDraft({
      ...draftOf(found),
      ...(stored.bot === found.id && stored.chief ? stored.chief : {}),
    });
    setAvatar(found.avatar ?? null);
    return found;
  }

  /** Where to continue inside a step: the question this tab was at, when it still applies. */
  function resumeAt(step: OnboardingStep, at: Facts): PromptId {
    const saved = stored.prompt;
    if (saved && stepOf(saved) === step && promptsFor(at).includes(saved)) return saved;
    return firstPromptOf(step, at);
  }

  // Resume where the person left off: no admin yet starts at the key; an admin with unfinished onboarding resumes at the Chief.
  useEffect(() => {
    let alive = true;
    setFailure(undefined);
    (async () => {
      const status = await identityClient.status();
      if (status.state === "active") {
        made.current = "yes";
        const installation = await qc.fetchQuery({ ...installationQueries.get(), staleTime: 0 });
        if (!isRootIdentity(status)) {
          const { preferences } = await call<{ preferences: { memberOnboarding?: string } }>(
            "/api/preferences",
          );
          if (preferences.memberOnboarding !== "pending")
            return void navigate({ to: "/chat/{-$chatId}", replace: true });
          const theirs = await loadChief();
          // A Chief someone shared with them is that person's bot, already set up: there is nothing of their own to fill in here.
          if (!theirs.canEdit) return void (await finishMember(theirs, "now"));
          if (alive) {
            setMember(true);
            const step = wanted && isMemberStep(wanted) ? wanted : "identity";
            const kept = stored.bot === theirs.id ? stored.chief?.harness : undefined;
            show(
              resumeAt(step, {
                who: "member",
                network: "local",
                roles: "none",
                harness: kept ?? theirs.harness,
              }),
            );
          }
          return;
        }
        if (installation.onboarding === "done")
          return void navigate({ to: "/chat/{-$chatId}", replace: true });
        setNetwork({ mode: installation.networkMode, url: installation.publicUrl ?? "" });
        setMode(installation.networkMode);
        const theirs = await loadChief();
        if (alive) {
          const step = wanted && !PRE_ACCOUNT_STEPS.includes(wanted) ? wanted : "identity";
          const kept = stored.bot === theirs.id ? stored.chief?.harness : undefined;
          show(
            resumeAt(step, {
              who: "admin",
              network: installation.networkMode,
              roles: "none",
              harness: kept ?? theirs.harness,
            }),
          );
        }
        return;
      }
      const setup = await identityClient.setup();
      if (!setup.required) return void navigate({ to: "/login", replace: true });
      // Without the key (a closed tab) the later pre-account steps cannot continue, so restart at the key.
      if (alive)
        show(
          wanted && PRE_ACCOUNT_STEPS.includes(wanted) && wanted !== "key" && stored.key
            ? resumeAt(wanted, { who: "admin", network: stored.mode, roles: "none", harness })
            : "key",
        );
    })().catch((e: unknown) => {
      // The page says what went wrong and offers to try again. It never falls back to the key: that question is over once an account exists.
      if (alive) setFailure(getIdentityError(e));
    });
    return () => {
      alive = false;
    };
  }, [navigate, attempt]);

  const addTry = (at: PromptId, attempt: Try) =>
    setTries((all) => ({ ...all, [at]: [...(all[at] ?? []), attempt] }));

  /** Runs what an answer starts. A failure is said in the conversation, under the question it belongs to. */
  async function run(action: () => Promise<void>, said?: string) {
    if (busy || !prompt) return;
    const at = prompt;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      addTry(at, {
        said,
        reply: errorMessage(e),
      });
    } finally {
      setBusy(false);
    }
  }

  const onTyping = useCallback((value: "on" | "off") => {
    setTyping(value);
    // The caret returns to the text box each time the guide finishes a question.
    if (value === "off") setBoxFocus((n) => n + 1);
  }, []);

  if (prompt === null) {
    return (
      <section className="mx-auto mt-16 max-w-md space-y-4 p-8" aria-busy={!failure}>
        <div className="flex justify-center">
          <Logo size={72} />
        </div>
        {failure ? (
          <>
            <Alert theme="danger">{failure}</Alert>
            <div className="flex justify-center">
              <Button type="button" onClick={() => setAttempt((n) => n + 1)}>
                {t("common:tryAgain")}
              </Button>
            </div>
          </>
        ) : (
          <p role="status" className="text-center text-muted-foreground">
            {t("page.checking")}
          </p>
        )}
      </section>
    );
  }

  const who = facts.who;
  const step = stepOf(prompt);
  const questions = questionsFor(who);
  const afterAccount = !PRE_ACCOUNT_STEPS.includes(step);
  const state = busy ? "busy" : "idle";
  /** The question after this one. `over` is what the answer just changed, before the page has drawn it. */
  const next = (over?: Partial<Facts>) => {
    const to = neighbour(prompt, { ...facts, ...over }, 1);
    if (to) show(to);
  };
  /** The answer to the current question as the person gave it, so the conversation repeats their own words. */
  const heard = (words: string) => {
    setSaid((all) => ({ ...all, [prompt]: words }));
    // The card that was answered stays in the conversation, as in any chat.
    setAsked((all) => ({ ...all, [prompt]: offeredNow.current }));
  };
  const previous = neighbour(prompt, facts, -1);
  // Nothing before the account can be asked again once it exists: the key is spent and the account is there.
  const back =
    previous &&
    closing === "off" &&
    !(made.current === "yes" && PRE_ACCOUNT_STEPS.includes(stepOf(previous)))
      ? () => show(previous)
      : undefined;
  const patchDraft = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const sendKey = (value: string) =>
    run(async () => {
      await identity(identityClient.verifySetupKey(value.trim()));
      setSetupKey(value.trim());
      next();
    }, MASKED);

  // What follows the account: its network choice, then the Chief the server made for it.
  async function settleAccount() {
    const saved = await installationApi.patch({
      networkMode: mode,
      publicUrl: mode === "network" ? publicUrl.trim() : null,
    });
    setNetwork({ mode, url: publicUrl.trim() });
    if (saved.restartRequired) setRestart("needed");
    const theirs = await loadChief();
    show(firstPromptOf("identity", { ...facts, harness: theirs.harness }));
  }

  const createAccount = (password: string) =>
    run(async () => {
      if (made.current === "no") {
        await identity(
          identityClient.signUp({
            name: account.name.trim(),
            email: account.email.trim(),
            password,
            setupKey: setupKey.trim(),
          }),
        );
        // From here the account exists: a failure below is tried again on its own, never as a second sign-up.
        made.current = "yes";
        setSetupKey("");
      }
      await settleAccount();
    }, MASKED);

  const saveChief = () =>
    run(async () => {
      if (!chief || !draft) return;
      const saved = await chatClient.updateBot(chief.id, chief.version, {
        avatar,
        name: draft.name.trim(),
        description: draft.description,
        role: (draft.role ?? "").trim(),
        harness: draft.harness,
        model: draft.model.trim() || null,
        personality: draft.personality,
        instructions: draft.instructions,
        outputStyle: draft.outputStyle,
        outputStyleId: draft.outputStyleId,
      });
      setChief(saved);
      if (thinkingLevels(draft.harness).length) {
        const level = thinkingFor(draft.harness, effort) ?? null;
        const current = await claudeApi.get(saved.id);
        if (current.config.effort !== level)
          await claudeApi.save(saved.id, { ...current.config, effort: level });
      }
      void refreshBots(qc);
      if (member) await finishMember(saved, "said");
      else next();
    });

  /** The guide's last line, left on screen long enough to read before the chat opens. */
  async function sayGoodbye() {
    setClosing("on");
    const pause = typingPause();
    if (pause) await wait(pause + 1100);
    writeStored(null);
  }

  // The account's own setup is done: remember it so the guard stops sending this person here, then open the Chief.
  async function finishMember(bot: Bot, leave: "said" | "now") {
    await call("/api/preferences", "PATCH", { memberOnboarding: "done" });
    invalidateAuthGuard();
    await qc.invalidateQueries({ queryKey: ["preferences"] });
    if (leave === "said") await sayGoodbye();
    await navigate({ to: "/chat/{-$chatId}", search: { bot: bot.id } });
  }

  const finish = () =>
    run(async () => {
      await installationApi.patch({ onboarding: "done" });
      // A new installation starts with the simple sidebar; Preferences > Display shows everything.
      await call("/api/preferences", "PATCH", {
        navMode: "simple",
        memberOnboarding: "done",
      }).catch(() => undefined);
      await sayGoodbye();
      await navigate({ to: "/chat/{-$chatId}", search: chief ? { bot: chief.id } : {} });
    });

  // The quick answers of the current question. The guide's message shows them in the chat's question card; typing one out works too.
  const choices: Choice[] = [];
  const stuck = made.current === "yes" && !afterAccount;
  if (closing === "on" || stuck) {
    // Leaving, or waiting for another try of what follows the account: nothing to choose.
  } else if (prompt === "network.mode") {
    const pick = (to: NetworkMode) => () => {
      setMode(to);
      next({ network: to });
    };
    choices.push(
      { label: t("choice.localOnly"), onPick: pick("local") },
      { label: t("choice.network"), onPick: pick("network") },
    );
  } else if (prompt === "identity.name" && draft?.name.trim())
    choices.push({
      label: t("choice.keepName", { name: short(draft.name.trim()) }),
      onPick: () => next(),
    });
  else if (prompt === "identity.description")
    choices.push(
      draft?.description.trim()
        ? {
            label: t("choice.keepDescription", {
              description: short(draft.description.trim(), 80),
            }),
            onPick: () => next(),
          }
        : { label: t("choice.skip"), onPick: () => next() },
    );
  else if (prompt === "identity.role")
    choices.push(
      ...roleChoices.slice(0, 5).map((role) => ({
        label: role,
        onPick: () => {
          patchDraft({ role });
          next();
        },
      })),
      { label: t("choice.skip"), onPick: () => next() },
    );
  else if (prompt === "engine.pick")
    choices.push(
      ...engines.map((engine) => ({
        label: engine.note
          ? t("choice.engineNote", {
              engine: engineName(engine.value),
              note: engine.note.toLowerCase(),
            })
          : engineName(engine.value),
        onPick: () => {
          patchDraft({
            harness: engine.value,
            model: isAllowedModel(engine.value, draft?.model ?? "") ? (draft?.model ?? "") : "",
          });
          setChoosing("no");
          next({ harness: engine.value });
        },
      })),
    );
  else if (prompt === "engine.model" && choosing === "no")
    choices.push(
      {
        label: t("choice.defaultModel"),
        onPick: () => {
          patchDraft({ model: "" });
          setEffort("");
          next();
        },
      },
      {
        label: t("choice.chooseModel"),
        onPick: () => {
          setChoosing("yes");
          addTry("engine.model", {
            said: t("choice.chooseModel"),
            reply: t("reply.pickModel"),
          });
        },
      },
    );
  else if (prompt === "plugins") {
    choices.push({ label: t("choice.startChatting"), onPick: () => void finish() });
    if (catalog === "closed")
      choices.push({
        label: t("choice.showPlugins"),
        onPick: () => {
          setCatalog("open");
          addTry("plugins", {
            said: t("choice.showPlugins"),
            reply: t("reply.pluginsShown"),
          });
        },
      });
  }
  // The card takes only as many as it can show; the rest can still be typed.
  // More answers than a card holds: it shows a few, and its last answer asks for the next ones.
  const PAGE = 5;
  const paged = choices.length > PAGE + 1;
  const from = paged && more.prompt === prompt ? more.from : 0;
  const visible = paged ? choices.slice(from, from + PAGE) : choices;
  if (paged)
    visible.push({
      label: t(from + PAGE < choices.length ? "choice.moreOptions" : "choice.firstOptions"),
      onPick: () => {
        const to = from + PAGE < choices.length ? from + PAGE : 0;
        setMore({ prompt, from: to });
        addTry(prompt, {
          said: t(to ? "choice.moreOptions" : "choice.firstOptions"),
          reply: t("reply.hereTheyAre"),
        });
      },
    });
  const offered = askOptions(visible.map((choice) => choice.label));
  offeredNow.current = offered;

  /** What the person says: typed in the chat's text box, or picked on a question card. It answers the current question. */
  function say(typed: string): boolean {
    const value = typed.trim();
    if (!value || busy || closing === "on") return false;
    setSent((n) => n + 1);
    const at = prompt!;
    const field = fieldOf(at);
    if (field === "interview") return interviewHandle.current?.send(value.slice(0, 600)) ?? false;
    if (stuck) {
      void run(settleAccount, value);
      return true;
    }
    // A key or a password typed here would stay in the conversation: it is not repeated, and the card is pointed at.
    if (at === "key") {
      addTry(at, { said: /\s|\?/.test(value) ? value : MASKED, reply: keyHelp() });
      return true;
    }
    if (at === "account.password") {
      addTry(at, { said: MASKED, reply: t("reply.passwordInCard") });
      return true;
    }
    if (field === "card") {
      addTry(at, { said: value, reply: t("reply.useCard") });
      return true;
    }
    // The answers on the card first, then the ones it does not show: an engine can be named without paging to it.
    const turn = visible.find((choice) => choice.label === value);
    if (turn && !choices.includes(turn)) {
      turn.onPick();
      return true;
    }
    const picked = matchChoice(
      value,
      choices.map((choice) => choice.label),
    );
    // A name or a description is whatever the person types; only an exact quick answer is taken as one.
    const exact = choices.findIndex((choice) => choice.label === value);
    const free = at === "identity.name" || at === "identity.description" || at === "identity.role";
    const choice = choices[free ? exact : picked];
    if (choice) {
      heard(choice.label);
      choice.onPick();
      return true;
    }
    if (field === "choice" && !free) {
      addTry(at, {
        said: value,
        reply: t(
          at === "engine.model" && choosing === "yes"
            ? "reply.pickModelButton"
            : "reply.notUnderstood",
        ),
      });
      return true;
    }
    const checked = checkAnswer(at, value);
    if (checked.ok === "no") {
      addTry(at, { said: value, reply: checked.reply });
      return true;
    }
    heard(checked.value);
    if (at === "network.url") setPublicUrl(checked.value);
    else if (at === "account.name") setAccount((a) => ({ ...a, name: checked.value }));
    else if (at === "account.email") setAccount((a) => ({ ...a, email: checked.value }));
    else if (at === "identity.name") patchDraft({ name: checked.value });
    else if (at === "identity.description") patchDraft({ description: checked.value });
    else if (at === "identity.role") patchDraft({ role: checked.value.slice(0, 80) });
    next();
    return true;
  }

  const lines = onboardingLines({
    facts,
    prompt,
    interview,
    hasDraft: Boolean(draft?.instructions.trim()),
    tries,
    said,
    choices: { ...asked, [prompt]: offered },
    closing: closing === "on" ? "on" : undefined,
    answers: {
      // Before the account exists the choice is what the person said; after it, what the server saved.
      network: afterAccount ? network : { mode, url: publicUrl.trim() },
      account: { name: account.name.trim(), email: account.email.trim() },
      chief: draft
        ? {
            name: draft.name.trim(),
            description: draft.description.trim(),
            role: (draft.role ?? "").trim(),
            harness: draft.harness,
            model: draft.model.trim(),
          }
        : undefined,
      notice: restart ? t("page.restart") : undefined,
    },
  });

  const asking = fieldOf(prompt) === "interview" && closing === "off";
  const drafted = isFinished(interview, Boolean(draft?.instructions.trim()));
  const thinking = asking && interview.status === "thinking";
  // Example answers of the Chief's question: one press puts it in the text box, to send or to change first.
  const examples =
    asking && !interview.manual && !drafted && !thinking
      ? (interview.current?.suggestions ?? [])
      : [];
  const placeholder =
    closing === "on"
      ? t("box.opening")
      : asking
        ? interview.manual
          ? t("box.editPreview")
          : interviewStatus.placeholder || t("box.typeAnswer")
        : fieldOf(prompt) === "secret" || fieldOf(prompt) === "card"
          ? t("box.answerInCard")
          : t("box.message");

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col bg-background">
      <OnboardingProgress
        questions={questions}
        current={step}
        finished={closing === "on" ? "yes" : "no"}
        busy={state}
        onOpen={(to) => show(firstPromptOf(to, facts))}
        actions={
          <>
            <ModeToggle inline />
            {/* Before the account there is nobody to sign in as: the menu would only offer a sign-in that leads back here. */}
            {made.current === "yes" && <UserMenu inline />}
          </>
        }
      />
      <OnboardingThread
        lines={lines}
        person={account.name}
        chief={{ name: draft?.name ?? "", avatar }}
        onTyping={onTyping}
        say={say}
        sent={sent}
      >
        {closing === "off" && prompt === "key" && (
          <KeyCard initial={setupKey} busy={state} onSubmit={(key) => void sendKey(key)} />
        )}

        {closing === "off" && prompt === "account.password" && !stuck && (
          <PasswordCard
            email={account.email}
            busy={state}
            onSubmit={(password) => void createAccount(password)}
          />
        )}

        {closing === "off" && stuck && (
          <ActionCard
            title={t("page.accountCreated")}
            action={busy ? t("page.trying") : t("common:tryAgain")}
            busy={state}
            onAction={() => void run(settleAccount)}
          >
            <p className="text-muted-foreground">{t("page.stepFailed")}</p>
          </ActionCard>
        )}

        {closing === "off" && prompt === "identity.picture" && (
          <ActionCard
            title={t("page.picture")}
            action={t("page.usePicture")}
            onAction={() => {
              heard(t("choice.thisPicture"));
              next();
            }}
          >
            <PictureField value={avatar} onChange={setAvatar} />
          </ActionCard>
        )}

        {closing === "off" && prompt === "engine.setup" && isAccountEngine(harness) && (
          <ActionCard
            title={t("page.engineAccount", { engine: ACCOUNT_ENGINE_LABELS[harness] })}
            action={t("page.readyContinue")}
            onAction={() => {
              heard(t("choice.ready"));
              next();
            }}
          >
            <EngineInstallFor engine={harness} />
            <EngineAccountArea engine={harness} label={ACCOUNT_ENGINE_LABELS[harness]} />
          </ActionCard>
        )}

        {closing === "off" && draft && prompt === "engine.model" && choosing === "yes" && (
          <ActionCard
            title={t("page.modelAndThinking")}
            action={t("page.useModel")}
            onAction={() => {
              heard(draft.model.trim() || t("choice.defaultModel"));
              next();
            }}
          >
            <ModelFields
              harness={draft.harness}
              model={draft.model}
              setModel={(model) => patchDraft({ model })}
              effort={effort}
              setEffort={setEffort}
            />
          </ActionCard>
        )}

        {closing === "off" && draft && prompt === "instructions" && (
          <InstructionsChapter
            draft={draft}
            set={patchDraft}
            avatar={avatar}
            interview={interview}
            setInterview={setInterview}
            checks={checks}
            handle={interviewHandle}
            onStatus={setInterviewStatus}
            busy={state}
            onSave={() => void saveChief()}
            saveLabel={t(member ? "choice.saveAndStart" : "choice.saveChief")}
          />
        )}

        {closing === "off" && prompt === "plugins" && catalog === "open" && (
          <ActionCard
            title={t("page.plugins")}
            action={t(busy ? "page.finishing" : "choice.startChatting")}
            busy={state}
            onAction={() => {
              heard(t("choice.startChatting"));
              void finish();
            }}
          >
            <LayaSwitch
              onError={(message) => addTry("plugins", { reply: message })}
              submitLabel={t("page.turnOnLaya")}
            />
            <Plugins
              onError={(message) => (message ? addTry("plugins", { reply: message }) : undefined)}
              search={pluginsSearch}
              setSearch={(to) => setPluginsSearch(to)}
            />
          </ActionCard>
        )}
      </OnboardingThread>

      {/* Under the list, as in a chat: what the chat says about the box, then the chat's own text box. */}
      <div className="chat-gutter w-full shrink-0 space-y-2 pb-4">
        {asking && interview.error && (
          <Alert theme="danger">
            <p className="break-words">
              {t("page.unreachable")} {interview.error}{" "}
              {!drafted && (
                <button
                  type="button"
                  className="underline"
                  onClick={() => interviewHandle.current?.retry()}
                >
                  {t("common:tryAgain")}
                </button>
              )}
            </p>
          </Alert>
        )}
        {examples.length > 0 && typing === "off" && (
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("page.examples")}>
            {examples.map((example) => (
              <Button
                key={example}
                type="button"
                size="sm"
                variant="outline"
                className="h-auto rounded-full py-1 text-left whitespace-normal"
                onClick={() => {
                  setBox(example);
                  setBoxFocus((n) => n + 1);
                }}
              >
                {example}
              </Button>
            ))}
          </div>
        )}
        {(back || asking) && closing === "off" && (
          <div className="flex min-h-6 flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            {back ? (
              <button type="button" disabled={busy} onClick={back} className={QUIET}>
                <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
                {t("page.previous")}
              </button>
            ) : (
              <span />
            )}
            {asking && (
              <span className="flex flex-wrap items-center gap-3">
                {!interview.manual && <span>{interviewStatus.progress}</span>}
                {!interview.manual && (interview.turns.length > 0 || drafted) && (
                  <button
                    type="button"
                    onClick={() => interviewHandle.current?.restart()}
                    className={QUIET}
                  >
                    {t("page.startOver")}
                  </button>
                )}
                {!interview.manual && (
                  <button
                    type="button"
                    onClick={() => interviewHandle.current?.writeMyself()}
                    className={QUIET}
                  >
                    {t("page.writeMyself")}
                  </button>
                )}
              </span>
            )}
          </div>
        )}
        <Composer
          minimal
          autoFocus
          focusToken={boxFocus}
          value={box}
          onChange={setBox}
          placeholder={placeholder}
          bots={[]}
          busy={busy || thinking}
          disabled={typing === "on" || closing === "on" || (asking && interview.manual)}
          onError={(e) => addTry(prompt, { reply: errorMessage(e) })}
          onSubmit={(out) => {
            const taken = say(out.text);
            if (taken) setBox("");
            return taken;
          }}
        />
      </div>
    </div>
  );
}

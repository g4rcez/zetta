import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ShieldWarningIcon } from "@phosphor-icons/react";

import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { t, Trans, useTranslation } from "@/i18n";
import { useApprovalMode } from "../preferences/preferences";
import { HoldButton } from "../shared/ui";
import { relativeTime } from "../shared/relative-time";
import { failureText } from "../skills/skills-api";
import {
  SkillsInstallCard,
  type SkillsChoice,
  type SkillsOffer,
} from "../skills/skills-install-card";
import { draftFromProposal } from "../memory/draft";
import { ActionKindLines } from "./action-kind-lines";
import { OwnAccountCard, ownAccountApps } from "./own-account-card";
import { ToolPauseCard, type FormAnswer, type PausedCallPatch } from "./tool-card";
import { botKeys, useBotsById, useBotsByName } from "./use-bots";

import {
  ApiError,
  chatClient,
  errorMessage,
  type Bot,
  type DecisionResult,
  type Proposal,
  type ProposalKind,
  canRememberProposal,
} from "./chat-client";

const KIND_KEY = {
  config: "chat:proposal.kinds.config",
  create_bot: "chat:proposal.kinds.createBot",
  create_routine: "chat:proposal.kinds.createRoutine",
  create_workflow: "chat:proposal.kinds.createWorkflow",
  create_vm: "chat:proposal.kinds.createVm",
  open_discussion: "chat:proposal.kinds.openDiscussion",
  discussion_brief: "chat:proposal.kinds.discussionBrief",
  start_loop: "chat:proposal.kinds.startLoop",
  team_goals: "chat:proposal.kinds.teamGoals",
  bot_permission: "chat:proposal.kinds.botPermission",
  create_memory_item: "chat:proposal.kinds.createMemoryItem",
  install_skills: "chat:proposal.kinds.installSkills",
  chief_action: "chat:proposal.kinds.chiefAction",
  bot_action: "chat:proposal.kinds.botAction",
  tool_resume: "chat:proposal.kinds.toolResume",
  publish_app: "chat:proposal.kinds.publishApp",
} as const satisfies Record<ProposalKind, string>;
/** By the field's name as the server sends it. */
const FIELD_KEY = {
  outputStyle: "chat:proposal.fields.outputStyle",
  discussion: "chat:proposal.fields.discussion",
  goal: "chat:proposal.fields.goal",
  members: "chat:proposal.fields.members",
  context: "chat:proposal.fields.context",
  memory: "chat:proposal.fields.memory",
  request: "chat:proposal.fields.request",
  bot: "chat:proposal.fields.bot",
  preset: "chat:proposal.fields.preset",
  allow: "chat:proposal.fields.allow",
  deny: "chat:proposal.fields.deny",
  revoke: "chat:proposal.fields.revoke",
  name: "chat:proposal.fields.name",
  title: "chat:proposal.fields.title",
  description: "chat:proposal.fields.description",
  instructions: "chat:proposal.fields.instructions",
  personality: "chat:proposal.fields.personality",
  prompt: "chat:proposal.fields.prompt",
  harness: "chat:proposal.fields.harness",
  model: "chat:proposal.fields.model",
  doneWhen: "chat:proposal.fields.doneWhen",
  dailyAt: "chat:proposal.fields.dailyAt",
  weekdays: "chat:proposal.fields.days",
  days: "chat:proposal.fields.days",
  when: "chat:proposal.fields.when",
  everyMinutes: "chat:proposal.fields.everyMinutes",
  timezone: "chat:proposal.fields.timezone",
  graph: "chat:proposal.fields.steps",
  steps: "chat:proposal.fields.steps",
  body: "chat:proposal.fields.steps",
  verification: "chat:proposal.fields.verification",
  computerMode: "chat:proposal.fields.computerMode",
  codeAccess: "chat:proposal.fields.codeAccess",
  visibility: "chat:proposal.fields.visibility",
  commitIdentity: "chat:proposal.fields.commitIdentity",
  commitEmail: "chat:proposal.fields.commitEmail",
  requiredConnections: "chat:proposal.fields.requiredConnections",
  folder: "chat:proposal.fields.folder",
  workspace: "chat:proposal.fields.folder", // cards stored before the rename
  schedule: "chat:proposal.fields.schedule",
  routine: "chat:proposal.fields.routine",
  team: "chat:proposal.fields.team",
  style: "chat:proposal.fields.style",
  artifact: "chat:proposal.fields.artifact",
  scope: "chat:proposal.fields.scope",
  conversationMode: "chat:proposal.fields.conversationMode",
  code: "chat:proposal.fields.code",
  action: "chat:proposal.fields.action",
  type: "chat:proposal.fields.type",
  tags: "chat:proposal.fields.tags",
  howto: "chat:proposal.fields.howto",
  content: "chat:proposal.fields.content",
  files: "chat:proposal.fields.files",
  match: "chat:proposal.fields.match",
  sources: "chat:proposal.fields.sources",
  reason: "chat:proposal.fields.reason",
  teams: "chat:proposal.fields.teams",
  project: "chat:proposal.fields.project",
  score: "chat:proposal.fields.score",
  version: "chat:proposal.fields.version",
  to: "chat:proposal.fields.to",
  relation: "chat:proposal.fields.relation",
  send_to: "chat:proposal.fields.sendTo",
  send_cc: "chat:proposal.fields.sendCc",
  send_bcc: "chat:proposal.fields.sendBcc",
  send_subject: "chat:proposal.fields.sendSubject",
  send_text: "chat:proposal.fields.sendText",
  send_more: "chat:proposal.fields.sendMore",
} as const;

const fieldLabel = (f: string) =>
  Object.hasOwn(FIELD_KEY, f)
    ? t(FIELD_KEY[f as keyof typeof FIELD_KEY])
    : f.charAt(0).toUpperCase() + f.slice(1);
/** Rows whose text is what Approve sends or writes: shown whole in a block (the server already cut it, with a note), never cut to one line. */
const WHOLE_TEXT_FIELDS = new Set([
  "code",
  "plugin",
  "mcp",
  "appendPrompt",
  "content",
  "howto",
  "match",
  "sources",
  "steps",
  "files",
  "send_text",
  "send_more",
]);
/** The most a row shows on one line; a longer row goes whole into a scrollable block. */
const ONE_LINE_MAX = 240;
const textOf = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
export function showValue(v: unknown, max = ONE_LINE_MAX): string {
  if (v === null || v === undefined || v === "") return t("chat:proposal.emptyValue");
  const text = textOf(v);
  return text.length > max
    ? `${text.slice(0, max)}${t("chat:proposal.moreCharacters", { left: text.length - max })}`
    : text;
}
/** The most a whole-text row shows beside its label; a longer one, or one with several lines, gets a block of its own. */
const INLINE_MAX = 80;
const isBlock = (d: Proposal["diff"][number]) =>
  (WHOLE_TEXT_FIELDS.has(d.field) &&
    typeof d.to === "string" &&
    (d.to.length > INLINE_MAX || d.to.includes("\n"))) ||
  (d.field !== "bot" && d.field !== "members" && isLongValue(d.to));
/** A value too long for one line: the person reads all of it (the server already cut it, with a note). */
const isLongValue = (v: unknown) =>
  v !== null && v !== undefined && textOf(v).length > ONE_LINE_MAX;
/** One-line plain summary for create_* proposals. */
export function summarize(p: Proposal): string {
  if (p.kind === "chief_action" && typeof p.patch?.title === "string") return p.patch.title;
  const name = p.diff.find(
    (d) =>
      d.field === "name" || d.field === "title" || d.field === "discussion" || d.field === "goal",
  )?.to;
  return `${t(KIND_KEY[p.kind ?? "config"])}${name ? `: ${showValue(name, 80)}` : ""}`;
}
/** What the person is told once the skills they chose were installed. */
function skillsResult(r: NonNullable<DecisionResult["skills"]>): string {
  const n = r.installed.length;
  const m = r.attached.length;
  return [
    n ? t("chat:proposal.skills.installed", { count: n, names: r.installed.join(", ") }) : "",
    m ? t("chat:proposal.skills.attached", { count: m, names: r.attached.join(", ") }) : "",
    !n && !m ? t("chat:proposal.skills.nothing") : "",
    (n || m) && r.bots ? t("chat:proposal.skills.loads", { count: r.bots }) : "",
    n && !r.bots ? t("chat:proposal.skills.library") : "",
    r.skippedBots ? t("chat:proposal.skills.full", { count: r.skippedBots }) : "",
    r.attachError ? t("chat:proposal.skills.attachFailed", { error: r.attachError }) : "",
    r.failed.length
      ? t("chat:proposal.skills.failed", {
          list: r.failed
            .map((f) => `${f.path.split("/").slice(-2, -1)[0] ?? f.path} ${failureText(f.code)}`)
            .join("; "),
        })
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
/** A bot named in a card: its avatar and name, never the name alone. A name no known bot has stays text. */
function BotNames({ names, bots }: { names: string[]; bots: Bot[] }) {
  // A name no bot on screen has is asked of the server.
  const named = useBotsByName(names.filter((n) => !bots.some((b) => b.name === n)));
  const found = names.map((n) => bots.find((b) => b.name === n) ?? named.find((b) => b.name === n));
  if (found.some((b) => !b)) return <span>{names.join(", ")}</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {found.map((b) => (
        <BotIdentity key={b!.id} bot={b!} size={16} className="w-auto flex-none" />
      ))}
    </span>
  );
}
/** Sends one decision. `remember` makes the answer stand for this chat or for the bot. */
export type ProposalDecide = (
  p: Proposal,
  approve: boolean,
  choice?: SkillsChoice,
  answer?: FormAnswer,
  /** "all": only the card that asks to use the person's own account (see own-account-card.tsx). */
  remember?: "bot" | "chat" | "all",
) => Promise<void>;

export type UseProposalDecisionOptions = {
  /** The chat the card sits in: cards then offer "Allow in this chat". */
  conversationId?: string | undefined;
  /** Called once a card is closed: decided, or past its deadline. */
  onResolved: (id: string) => void;
  /** Called after a change that touches the bot list (a created bot, a changed setting). */
  onBotsChanged: () => void;
  /** Shows the outcome to the person. */
  notify: (m: ReactNode) => void;
};

export type ProposalDecision = {
  /** The id of the proposal being decided right now. */
  busy: string | undefined;
  /** The last failure of each proposal, by proposal id. */
  errors: Record<string, string>;
  decide: ProposalDecide;
};

/** The decide / busy / errors state of approval cards. State and callbacks only; `ProposalCard` renders it. */
export function useProposalDecision({
  conversationId,
  onResolved,
  onBotsChanged,
  notify,
}: UseProposalDecisionOptions): ProposalDecision {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const decide: ProposalDecide = async (p, approve, choice, answer, remember) => {
    setBusy(p.id);
    setErrors((m) => Object.fromEntries(Object.entries(m).filter(([id]) => id !== p.id)));
    try {
      const r = await chatClient.decide(
        p.id,
        approve,
        choice,
        answer,
        remember,
        remember === "chat" ? conversationId : undefined,
      );
      onResolved(p.id);
      // An approved change can touch the bot's hooks, skills, accounts, decision routing or plugins. The bot list itself is `onBotsChanged`'s.
      void qc.invalidateQueries({
        queryKey: ["bots"],
        predicate: (q) => !Object.values(botKeys).some((key) => key[1] === q.queryKey[1]),
      });
      void qc.invalidateQueries({ queryKey: ["plugins"] });
      if (r.status === "stale") notify(t("chat:proposal.stale"));
      else if (r.status === "rejected")
        notify(
          p.kind === "install_skills"
            ? t("chat:proposal.skills.nothing")
            : p.kind === "tool_resume"
              ? t("chat:proposal.declined")
              : t("chat:proposal.rejected"),
        );
      else if (p.kind === "tool_resume") notify(t("chat:proposal.sent"));
      else if (r.skills) notify(skillsResult(r.skills));
      else if (r.memory)
        notify(
          <Trans
            t={t}
            i18nKey={
              r.memory.created ? "chat:proposal.memoryCreated" : "chat:proposal.memoryUpdated"
            }
            values={{ title: r.memory.title }}
            components={{
              item: (
                <Link to="/memory/$slug" params={{ slug: r.memory.slug }} className="underline" />
              ),
            }}
          />,
        );
      else if (r.note) {
        notify(t("chat:proposal.doneWithNote", { summary: summarize(p), note: r.note }));
        onBotsChanged();
      } else {
        notify(
          p.kind === "start_loop" || p.kind === "team_goals"
            ? t("chat:proposal.loopStarted")
            : p.kind && p.kind !== "config"
              ? t("chat:proposal.done", { summary: summarize(p) })
              : t("chat:proposal.applied"),
        );
        onBotsChanged();
      }
    } catch (e) {
      // Past its deadline the server closed the card: it leaves the list, with the reason.
      if (e instanceof ApiError && e.code === "PROPOSAL_EXPIRED") {
        onResolved(p.id);
        notify(e.message);
      } else setErrors((m) => ({ ...m, [p.id]: errorMessage(e) }));
    } finally {
      setBusy(undefined);
    }
  };
  return { busy, errors, decide };
}

export type ProposalCardProps = {
  proposal: Proposal;
  bots: Bot[];
  /** The chat the card sits in: the card then offers "Allow in this chat". */
  conversationId?: string | undefined;
  /** True while this proposal is being decided. */
  busy: boolean;
  /** Why the last decision on this proposal failed. */
  error?: string | undefined;
  /** Extra controls at the start of the action row (Inbox puts "Skip for now" there). */
  leading?: ReactNode;
  /** From `useProposalDecision`. */
  decide: ProposalDecide;
};

// AI Elements Confirmation pattern: what the bot wants to do, then Approve / Reject.
/** One pending approval: what the bot wants to do, then the buttons that answer it. */
export function ProposalCard({
  proposal: p,
  bots,
  conversationId,
  busy,
  error,
  decide,
  leading,
}: ProposalCardProps) {
  const { t } = useTranslation(["chat"]);
  const approvalMode = useApprovalMode();
  const askerId = p.proposedByBotId ?? p.botId;
  // The two bots of a card, read by id when the screen does not hold them.
  const named = useBotsById([askerId, p.botId].filter((id) => !bots.some((b) => b.id === id)));
  const botOf = (id: string | null | undefined) =>
    bots.find((b) => b.id === id) ?? (id ? named.byId.get(id) : undefined);
  const asker = botOf(askerId) ?? (askerId ? { id: askerId, name: t("author.aBot") } : undefined);
  const target = botOf(p.botId);
  if (p.kind === "install_skills" && p.patch)
    return (
      <div className="space-y-2">
        {asker && <BotIdentity bot={asker} size={24} sub={t("proposal.asksSkills")} />}
        <SkillsInstallCard
          offer={p.patch as unknown as SkillsOffer}
          busy={busy}
          error={error}
          onDecide={(approve, choice) => void decide(p, approve, choice)}
        />
      </div>
    );
  const ownApps = p.kind === "bot_action" ? ownAccountApps(p.patch) : undefined;
  if (ownApps)
    return (
      <OwnAccountCard
        asker={asker}
        apps={ownApps}
        busy={busy}
        error={error}
        onDecide={(approve, remember) => void decide(p, approve, undefined, undefined, remember)}
      />
    );
  if (p.kind === "tool_resume" && p.patch)
    return (
      <ToolPauseCard
        asker={asker}
        patch={p.patch as unknown as PausedCallPatch}
        kinds={p.actionKinds}
        expiresAt={p.expiresAt}
        busy={busy}
        error={error}
        onDecide={(approve, answer) => void decide(p, approve, undefined, answer)}
      />
    );
  const creating = p.kind && p.kind !== "config";
  const draft = p.kind === "create_memory_item" ? draftFromProposal(p.patch) : undefined;
  const approveKey =
    p.kind === "team_goals"
      ? "proposal.approve.goals"
      : p.kind === "start_loop"
        ? "proposal.approve.loop"
        : p.kind === "discussion_brief"
          ? "proposal.approve.brief"
          : p.kind === "chief_action"
            ? "proposal.approve.plain"
            : p.kind === "create_memory_item"
              ? "proposal.approve.save"
              : p.kind === "open_discussion"
                ? "proposal.approve.open"
                : p.kind === "bot_permission" || p.kind === "bot_action"
                  ? "proposal.approve.plain"
                  : creating
                    ? "proposal.approve.create"
                    : "proposal.approve.plain";
  const now = Date.now();
  const left = p.expiresAt ? relativeTime(p.expiresAt, now) : "";
  // What `relativeTime` says for "no time at all", in the language shown.
  const anyMoment = left === relativeTime(new Date(now).toISOString(), now);
  return (
    <div
      role="group"
      aria-label={creating ? summarize(p) : t("proposal.change")}
      className="space-y-3 rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
        <ShieldWarningIcon className="text-warn" aria-hidden="true" />
        {asker && <BotIdentity bot={asker} size={24} className="w-auto flex-none" />}
        {creating ? (
          <span>{t("proposal.suggests", { summary: summarize(p) })}</span>
        ) : (
          <>
            <span>{t("proposal.proposedTo")}</span>
            {target ? (
              <BotIdentity bot={target} size={24} className="w-auto flex-none" />
            ) : (
              <span>{t("proposal.aBot")}</span>
            )}
          </>
        )}
      </div>
      {p.sharedFrom && (
        <p className="text-xs text-muted-foreground">
          {t("proposal.sharedFrom", { name: p.sharedFrom })}
        </p>
      )}
      <ActionKindLines
        kinds={p.actionKinds}
        askEveryTime={p.answers === "once" ? p.askEveryTime : undefined}
      />
      {p.diff.length > 0 && (
        <dl className="grid grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          {p.diff.map((d, i) => (
            <Fragment key={`${d.field}-${i}`}>
              <dt className="break-words text-muted-foreground">{fieldLabel(d.field)}: </dt>
              {isBlock(d) ? (
                <dd className="col-span-2 space-y-1">
                  {d.from != null && (
                    <del className="block opacity-60">{showValue(d.from, 120)}</del>
                  )}
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-foreground">
                    {textOf(d.to)}
                  </pre>
                </dd>
              ) : (
                <dd className="min-w-0 break-words">
                  {creating &&
                  (d.field === "bot" || d.field === "members") &&
                  typeof d.to === "string" ? (
                    <BotNames names={d.to.split(", ")} bots={bots} />
                  ) : creating && !(p.kind === "chief_action" && d.from != null) ? (
                    <span className="whitespace-pre-wrap">{showValue(d.to)}</span>
                  ) : (
                    <>
                      <del className="opacity-60">{showValue(d.from, 120)}</del> →{" "}
                      <ins className="whitespace-pre-wrap no-underline">{showValue(d.to)}</ins>
                    </>
                  )}
                </dd>
              )}
            </Fragment>
          ))}
        </dl>
      )}
      {left && (
        <p className="text-xs text-muted-foreground">
          {anyMoment ? t("proposal.expiresNow") : t("proposal.expires", { when: left })}
        </p>
      )}
      {draft && (
        <Link
          to="/memory-draft"
          search={{ d: draft }}
          className="text-xs underline underline-offset-2"
        >
          {t("proposal.previewChange")}
        </Link>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {leading}
        <Button
          size="sm"
          variant="destructive"
          disabled={busy}
          data-catch-up="deny"
          onClick={() => void decide(p, false)}
        >
          {p.kind === "start_loop" || p.kind === "team_goals"
            ? t("proposal.notNow")
            : p.kind === "bot_permission"
              ? t("proposal.deny")
              : t("proposal.reject")}
        </Button>
        {p.confirm === "hold" && approvalMode === "hold" ? (
          <HoldButton
            size="sm"
            variant="success"
            disabled={busy}
            catchUp="act"
            onHold={() => void decide(p, true)}
          >
            {t("proposal.holdToApprove")}
          </HoldButton>
        ) : (
          <>
            {canRememberProposal(p) && conversationId && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void decide(p, true, undefined, undefined, "chat")}
              >
                {t("proposal.allowInChat")}
              </Button>
            )}
            {canRememberProposal(p) && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void decide(p, true, undefined, undefined, "bot")}
              >
                {t("proposal.alwaysAllow")}
              </Button>
            )}
            <Button
              size="sm"
              variant="success"
              disabled={busy}
              data-catch-up="act"
              onClick={() => void decide(p, true)}
            >
              {t(approveKey)}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function ProposalsPanel({
  proposals,
  bots,
  onResolved,
  onBotsChanged,
  notify,
  conversationId,
}: {
  /** The chat the panel sits in: cards then offer "Allow in this chat". */
  conversationId?: string | undefined;
  proposals: Proposal[];
  bots: Bot[];
  onResolved: (id: string) => void;
  onBotsChanged: () => void;
  notify: (m: ReactNode) => void;
}) {
  const { busy, errors, decide } = useProposalDecision({
    conversationId,
    onResolved,
    onBotsChanged,
    notify,
  });
  return (
    <>
      {proposals.map((p) => (
        <ProposalCard
          key={p.id}
          proposal={p}
          bots={bots}
          conversationId={conversationId}
          busy={busy === p.id}
          error={errors[p.id]}
          decide={decide}
        />
      ))}
    </>
  );
}

import { ArrowLeftIcon, CrownIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { pollEvery } from "@/lib/query-policy";
import { errorMessage } from "../chat/chat-client";
import { discussionsApi, type RoomTask, type RoomTurn } from "../discussions/discussions-api";
import { TeamOrgLine } from "../org/team-org-line";
import { Badge, Empty, Loading } from "../shared/ui";
import { TeamPeoplePanel } from "./team-people";
import { teamsApi, teamsQueries, type Team, type TeamMember } from "./teams-api";

export type TeamTab = "chat" | "work" | "members";
export const TEAM_TABS = [
  { id: "chat", labelKey: "teams:page.tab.chat" },
  { id: "work", labelKey: "teams:page.tab.work" },
  { id: "members", labelKey: "teams:page.tab.members" },
] as const satisfies readonly { id: TeamTab; labelKey: string }[];

const TURN = {
  running: { labelKey: "teams:page.turn.running", tone: "info" },
  queued: { labelKey: "teams:page.turn.queued", tone: "neutral" },
  awaiting_approval: { labelKey: "teams:page.turn.awaitingApproval", tone: "warning" },
  failed: { labelKey: "teams:page.turn.failed", tone: "danger" },
  done: { labelKey: "teams:page.turn.done", tone: "success" },
} as const;
const turnState = (status: string) =>
  Object.hasOwn(TURN, status) ? TURN[status as keyof typeof TURN] : TURN.done;
const TASK_STATUS_KEY = {
  backlog: "teams:page.taskStatus.backlog",
  in_progress: "teams:page.taskStatus.inProgress",
  blocked: "teams:page.taskStatus.blocked",
  review: "teams:page.taskStatus.review",
  done: "teams:page.taskStatus.done",
} as const satisfies Record<RoomTask["status"], string>;

/** One member's lane: what it is doing now (its latest turn and step in the team chat) and the tasks it holds. */
function MemberLane({
  m,
  turn,
  tasks,
}: {
  m: TeamMember;
  turn: RoomTurn | undefined;
  tasks: RoomTask[];
}) {
  const { t } = useTranslation(["teams"]);
  const state = turnState(turn?.status ?? "done");
  const step = turn?.status === "running" ? turn.steps.at(-1)?.label : undefined;
  return (
    <li className="space-y-2 rounded-lg border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="min-w-0 truncate">{m.name}</strong>
        {m.kind === "chief" && (
          <Badge tone="warning">
            <CrownIcon className="mr-1 size-3" aria-hidden="true" />
            {t("lead")}
          </Badge>
        )}
        <Badge tone={state.tone}>{t(state.labelKey)}</Badge>
      </div>
      {step && <p className="text-xs text-muted-foreground">{t("page.now", { step })}</p>}
      {tasks.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-xs">
          {tasks.map((task) => (
            <li key={task.id}>
              {task.title}{" "}
              <span className="text-muted-foreground">({t(TASK_STATUS_KEY[task.status])})</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("page.noTasks")}</p>
      )}
    </li>
  );
}

const WORK_MS = 5000;
/** What every member is doing in the team's chat, refreshed while the page is open. */
function WorkTab({ team }: { team: Team }) {
  const home = useQuery({
    queryKey: ["teams", team.id, "home"],
    queryFn: () => teamsApi.chat(team.id),
    staleTime: 60_000,
  });
  const work = useQuery({
    // Under the room's key: what happens in the room refreshes it.
    queryKey: ["discussions", home.data, "work"],
    // The newest page of each: the latest turns, and the tasks with the unfinished ones first.
    queryFn: async () => {
      const [turns, tasks] = await Promise.all([
        discussionsApi.steps(home.data!),
        discussionsApi.tasks(home.data!),
      ]);
      return { turns: turns.items, tasks: tasks.items };
    },
    enabled: Boolean(home.data),
    // The steps of a running turn are not announced one by one, so they are read often; the rest is.
    refetchInterval: (q) =>
      q.state.data?.turns.some((turn) => turn.status === "running")
        ? WORK_MS
        : pollEvery(WORK_MS, WORK_MS, false),
  });
  if (home.error || work.error)
    return <Alert theme="danger">{errorMessage(home.error ?? work.error)}</Alert>;
  if (!work.data) return <Loading />;
  // The turns come newest first.
  const latest = (botId: string) => work.data.turns.find((turn) => turn.botId === botId);
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {team.members.map((m) => (
        <MemberLane
          key={m.botId}
          m={m}
          turn={latest(m.botId)}
          tasks={work.data.tasks.filter((task) => task.botId === m.botId && task.status !== "done")}
        />
      ))}
    </ul>
  );
}

/** The team's one standing conversation: it opens in Rooms, where the person talks to the lead and every member. */
function ChatTab({ team }: { team: Team }) {
  const { t } = useTranslation(["teams"]);
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const lead = team.members.find((m) => m.kind === "chief");
  return (
    <div className="space-y-3 rounded-lg border bg-card p-4 text-sm">
      <p>{lead ? t("page.introLead", { name: lead.name }) : t("page.introNoLead")}</p>
      {error && <Alert theme="danger">{error}</Alert>}
      <Button
        size="sm"
        onClick={() =>
          void teamsApi
            .chat(team.id)
            .then((id) => navigate({ to: "/rooms", search: { id } }))
            .catch((e) => setError(errorMessage(e)))
        }
      >
        {t("page.openChat")}
      </Button>
    </div>
  );
}

/** A team on one page: its chat, the work of each member, and who is in it. Settings stay on their own page. */
export function TeamPage({
  teamId,
  tab,
  onTab,
}: {
  teamId: string;
  tab: TeamTab;
  onTab: (t: TeamTab) => void;
}) {
  const { t } = useTranslation(["teams"]);
  const query = useQuery(teamsQueries.detail(teamId));
  if (query.error) return <Alert theme="danger">{errorMessage(query.error)}</Alert>;
  const team = query.data;
  if (!team) return <Loading />;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl min-w-0 space-y-5 p-4 md:p-8">
        <Link
          to="/teams"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          {t("title")}
        </Link>
        <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="min-w-0">
            <h1 className="text-2xl text-balance">{team.name}</h1>
            {team.goal && <p className="text-sm text-muted-foreground">{team.goal}</p>}
            <TeamOrgLine teamId={team.id} />
          </div>
          <Link
            to="/teams/$teamId/settings"
            params={{ teamId: team.id }}
            className="text-sm underline hover:text-foreground"
          >
            {t("page.settings")}
          </Link>
        </header>
        <div role="tablist" aria-label={t("page.tabs")} className="flex gap-1">
          {TEAM_TABS.map((item) => (
            <Button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              size="sm"
              variant={tab === item.id ? "secondary" : "ghost"}
              onClick={() => onTab(item.id)}
            >
              {t(item.labelKey)}
            </Button>
          ))}
        </div>
        {tab === "chat" && <ChatTab team={team} />}
        {tab === "work" && <WorkTab team={team} />}
        {tab === "members" &&
          (team.members.length ? (
            <div className="space-y-4">
              <ul className="space-y-1 text-sm">
                {team.members.map((m) => (
                  <li key={m.botId} className="flex items-center gap-2">
                    <span className="font-medium">{m.name}</span>
                    <span className="text-muted-foreground">
                      {m.kind === "chief" ? t("lead") : m.role || t("member")}
                    </span>
                  </li>
                ))}
              </ul>
              <TeamPeoplePanel teamId={team.id} />
            </div>
          ) : (
            <Empty>{t("page.noMembers")}</Empty>
          ))}
      </div>
    </div>
  );
}

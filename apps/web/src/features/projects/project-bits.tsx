import type { ProjectHealth, ProjectHealthState } from "@zetta/core/projects";

import { BotAvatar } from "@/components/bot-avatar";
import { Progress } from "@/components/ui";
import { UserAvatar } from "@/components/user-avatar";
import { useTranslation } from "@/i18n";
import type { Bot } from "../chat/chat-client";
import { Badge } from "../shared/ui";
import type { Project, ProjectCounts } from "./projects-api";

const TONE = {
  needs_you: "warning",
  quiet: "neutral",
  on_track: "success",
  done: "info",
  on_hold: "neutral",
} as const;

const HEALTH_KEY = {
  needs_you: "projects:health.needsYou",
  quiet: "projects:health.quiet",
  on_track: "projects:health.onTrack",
  done: "projects:health.done",
  on_hold: "projects:health.onHold",
} as const satisfies Record<ProjectHealthState, string>;

/** Where a project stands, in one word. The sentence next to it says why. */
export function HealthBadge({ health }: { health: ProjectHealth }) {
  const { t } = useTranslation(["projects"]);
  return <Badge tone={TONE[health.state]}>{t(HEALTH_KEY[health.state])}</Badge>;
}

/** How much of the project is done, as a thin bar with the count beside it. Nothing while it has no tasks. */
export function ProjectProgress({ counts }: { counts: ProjectCounts }) {
  const { t } = useTranslation(["projects"]);
  if (!counts.total) return null;
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <Progress
        className="w-24"
        value={counts.done}
        max={counts.total}
        label={t("progress", { done: counts.done, count: counts.total })}
        tone="success"
      />
      {counts.done}/{counts.total}
    </span>
  );
}

const FACES = 5;

/** Who is on a project: the first faces, bots then people, and how many more. The names are read out for someone who cannot see them. */
export function Faces({
  project,
  bots,
}: {
  project: Pick<Project, "bots" | "people">;
  bots: ReadonlyMap<string, Bot>;
}) {
  const { t } = useTranslation(["projects"]);
  const all = [
    ...project.bots.map((b) => ({ key: `bot:${b.id}`, name: b.name, bot: bots.get(b.id) ?? b })),
    ...project.people.map((p) => ({ key: `person:${p.userId}`, name: p.name, bot: undefined })),
  ];
  if (!all.length) return <span className="text-xs text-muted-foreground">{t("nobodyYet")}</span>;
  return (
    <span className="flex shrink-0 items-center">
      <span className="sr-only">{all.map((x) => x.name).join(", ")}</span>
      <span aria-hidden="true" className="flex -space-x-1.5">
        {all
          .slice(0, FACES)
          .map((x) =>
            x.bot ? (
              <BotAvatar key={x.key} bot={x.bot} size={24} className="ring-2 ring-card" />
            ) : (
              <UserAvatar key={x.key} name={x.name} size={24} className="ring-2 ring-card" />
            ),
          )}
      </span>
      {all.length > FACES && (
        <span aria-hidden="true" className="ml-1.5 text-xs text-muted-foreground">
          +{all.length - FACES}
        </span>
      )}
    </span>
  );
}

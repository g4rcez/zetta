import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Checkbox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { Loading } from "../shared/ui";
import {
  orgQueries,
  type OrgDraft,
  type OrgDraftChoices,
  type OrgDraftSeat,
  type OrgDraftSkipReason,
} from "./org-api";

const SKIP_KEY = {
  private: "org:draft.reason.private",
  archived: "org:draft.reason.archived",
  chief_of_staff: "org:draft.reason.chiefOfStaff",
  already_seated: "org:draft.reason.alreadySeated",
  too_many: "org:draft.reason.tooMany",
} as const satisfies Record<OrgDraftSkipReason, string>;

/** What the draft would save after the admin's choices: the seats that stay, for the count on the button. */
export function keptSeats(
  draft: OrgDraft,
  skipTeams: ReadonlySet<string>,
  skipBots: ReadonlySet<string>,
) {
  const lead = new Map(draft.seats.map((s) => [s.ref, s]));
  return draft.seats.filter((s) => {
    if (s.parentRef === null) return true;
    if (s.team && skipTeams.has(s.team.id)) return false;
    const parent = lead.get(s.parentRef)!;
    if (parent.team && skipTeams.has(parent.team.id)) return false;
    // A leader whose bot was left out stays as an open seat; a member whose bot was left out goes.
    return s.rank === "lead" || !s.holder || !skipBots.has(s.holder.botId);
  }).length;
}

function Line({
  seat,
  checked,
  disabled,
  onChange,
}: {
  seat: OrgDraftSeat;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  const { t } = useTranslation(["org"]);
  const who = seat.holder?.name;
  return (
    <div className="space-y-0.5">
      <Checkbox checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)}>
        <span className="font-medium">{seat.title}</span>
        <span className="text-muted-foreground">
          {" · "}
          {who ?? t("draft.openSeat")}
        </span>
      </Checkbox>
      {seat.note && <p className="pl-7 text-xs text-muted-foreground">{seat.note}</p>}
    </div>
  );
}

function DraftTree({
  draft,
  skipTeams,
  skipBots,
  onTeam,
  onBot,
}: {
  draft: OrgDraft;
  skipTeams: ReadonlySet<string>;
  skipBots: ReadonlySet<string>;
  onTeam: (id: string, keep: boolean) => void;
  onBot: (id: string, keep: boolean) => void;
}) {
  const { t } = useTranslation(["org"]);
  const ceo = draft.seats[0];
  const leads = draft.seats.filter((s) => s.rank === "lead");
  return (
    <ul aria-label={t("draft.seats")} className="space-y-3 text-sm">
      <li>
        <p>
          <span className="font-medium">{ceo?.title ?? t("rank.ceo")}</span>
          <span className="text-muted-foreground">
            {" · "}
            {t("draft.ceoOpen")}
          </span>
        </p>
        <ul className="mt-2 ml-3 space-y-3 border-l pl-4">
          {leads.map((lead) => {
            const teamOff = !!lead.team && skipTeams.has(lead.team.id);
            const under = draft.seats.filter((s) => s.parentRef === lead.ref);
            return (
              <li key={lead.ref} className="space-y-1.5">
                <Line
                  seat={lead}
                  checked={!teamOff}
                  disabled={false}
                  onChange={(keep) => lead.team && onTeam(lead.team.id, keep)}
                />
                {under.length > 0 && (
                  <ul className="ml-3 space-y-1.5 border-l pl-4">
                    {under.map((s) => (
                      <li key={s.ref}>
                        <Line
                          seat={s}
                          checked={!teamOff && !(s.holder && skipBots.has(s.holder.botId))}
                          disabled={teamOff}
                          onChange={(keep) => s.holder && onBot(s.holder.botId, keep)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </li>
    </ul>
  );
}

/**
 * The preview of "Draw it from my teams": each team becomes a unit with its chief as the leader and its bots under it. Nothing is saved
 * here. The admin unticks what should not be in the chart, then confirms; the chart can be changed freely afterwards.
 */
export function OrgDraftPreview({
  busy,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  onConfirm: (choices: OrgDraftChoices) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["org"]);
  const { data, error, isPending } = useQuery(orgQueries.draft());
  const [skipTeams, setSkipTeams] = useState<ReadonlySet<string>>(new Set());
  const [skipBots, setSkipBots] = useState<ReadonlySet<string>>(new Set());
  const flip = (set: ReadonlySet<string>, id: string, keep: boolean) => {
    const next = new Set(set);
    if (keep) next.delete(id);
    else next.add(id);
    return next;
  };
  return (
    <section
      aria-label={t("start.fromTeams")}
      className="mx-auto w-full max-w-3xl space-y-4 p-4 md:p-8"
    >
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-balance">{t("draft.heading")}</h2>
        <p className="max-w-prose text-sm text-pretty text-muted-foreground">{t("draft.intro")}</p>
      </div>
      {error && <Alert theme="danger">{errorMessage(error)}</Alert>}
      {isPending && <Loading />}
      {data && data.teams.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("draft.noTeams")}</p>
      )}
      {data && data.teams.length > 0 && (
        <>
          <DraftTree
            draft={data}
            skipTeams={skipTeams}
            skipBots={skipBots}
            onTeam={(id, keep) => setSkipTeams((s) => flip(s, id, keep))}
            onBot={(id, keep) => setSkipBots((s) => flip(s, id, keep))}
          />
          {data.skipped.length > 0 && (
            <div className="space-y-1 rounded-lg border bg-card p-3 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">{t("draft.skipped")}</p>
              <ul className="space-y-0.5">
                {data.skipped.map((s) => (
                  <li key={`${s.teamName}|${s.botId}`}>
                    {t("draft.skippedLine", {
                      name: s.name,
                      team: s.teamName,
                      reason: t(SKIP_KEY[s.reason]),
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button
          disabled={busy || !data || data.teams.length === 0}
          onClick={() => onConfirm({ skipTeamIds: [...skipTeams], skipBotIds: [...skipBots] })}
        >
          {data && data.teams.length > 0
            ? t("draft.create", { count: keptSeats(data, skipTeams, skipBots) })
            : t("draft.createThese")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          {t("draft.back")}
        </Button>
      </div>
    </section>
  );
}

import { useState } from "react";

import { Button, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { ORG_DESCRIPTION_MAX, ORG_TITLE_MAX, ORG_UNIT_MAX, type OrgRank } from "@zetta/core/org";
import { orgTemplateByKey } from "@zetta/core/org-templates";
import { MentionTextarea } from "../chat/mention";
import { orgApi, type OrgPalette, type OrgPosition } from "./org-api";
import { RoleGlyph } from "./org-bits";
import type { OrgRun } from "./org-edit";
import { rankLabel, shownRole } from "./org-text";

const RANK_CHOICES: OrgRank[] = ["executive", "lead", "member"];

type Fields = { title: string; unit: string; description: string; rank: OrgRank };
const fieldsOf = (p: OrgPosition): Fields => ({
  title: p.title,
  unit: p.unit,
  description: p.description,
  rank: p.rank,
});

/** The words of the seat: what it is called, which unit it belongs to and what it is responsible for. */
function SeatFields({ item, busy, run }: { item: OrgPosition; busy: boolean; run: OrgRun }) {
  const { t } = useTranslation(["org"]);
  const [draft, setDraft] = useState<Fields>();
  const saved = fieldsOf(item);
  const shown = draft ?? saved;
  const dirty = JSON.stringify(shown) !== JSON.stringify(saved);
  return (
    <div className="space-y-3">
      <p className="text-xs text-pretty text-muted-foreground">{t("details.hint")}</p>
      <Input
        title={t("details.title")}
        required
        maxLength={ORG_TITLE_MAX}
        value={shown.title}
        onChange={(e) => setDraft({ ...shown, title: e.target.value })}
      />
      {item.rank === "ceo" ? (
        <Input title={t("details.level")} required={false} readOnly value={rankLabel("ceo")} />
      ) : (
        <Select
          title={t("details.level")}
          required={false}
          value={shown.rank}
          onChange={(e) =>
            setDraft({ ...shown, rank: RANK_CHOICES.find((r) => r === e.target.value) ?? "member" })
          }
          options={RANK_CHOICES.map((r) => ({ value: r, label: rankLabel(r) }))}
        />
      )}
      <Input
        title={t("details.unitOrDepartment")}
        required={false}
        maxLength={ORG_UNIT_MAX}
        value={shown.unit}
        onChange={(e) => setDraft({ ...shown, unit: e.target.value })}
      />
      <MentionTextarea
        title={t("details.responsible")}
        rows={4}
        maxLength={ORG_DESCRIPTION_MAX}
        value={shown.description}
        onChange={(text) => setDraft({ ...shown, description: text })}
      />
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>
            {t("details.discard")}
          </Button>
          <Button
            size="sm"
            disabled={busy || !shown.title.trim()}
            onClick={() =>
              void run((v) => orgApi.update(v, item.id, shown), t("done.seatSaved")).then(
                (view) => view && setDraft(undefined),
              )
            }
          >
            {t("details.save")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The team this seat runs. Linking shows the team's name to everyone who reads the chart. */
function TeamField({
  item,
  palette,
  busy,
  run,
}: {
  item: OrgPosition;
  palette: OrgPalette;
  busy: boolean;
  run: OrgRun;
}) {
  const { t } = useTranslation(["org"]);
  const [draft, setDraft] = useState<string>();
  const shown = draft ?? item.team?.id ?? "";
  return (
    <div className="space-y-2">
      <Select
        title={t("details.runsTeam")}
        required={false}
        value={shown}
        onChange={(e) => setDraft(e.target.value)}
        options={[
          { value: "", label: t("details.noTeam") },
          ...palette.teams.map((team) => ({ value: team.id, label: team.name })),
        ]}
      />
      <p className="text-xs text-pretty text-muted-foreground">{t("details.teamHint")}</p>
      {shown !== (item.team?.id ?? "") && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            void run(
              (v) => orgApi.update(v, item.id, { teamId: shown || null }),
              t("done.saved"),
            ).then((view) => view && setDraft(undefined))
          }
        >
          {t("details.saveTeam")}
        </Button>
      )}
    </div>
  );
}

/** What the role template this seat came from says it decides alone and what goes up. */
function RoleNotes({ item }: { item: OrgPosition }) {
  const { t } = useTranslation(["org"]);
  const found = item.templateKey ? orgTemplateByKey(item.templateKey) : undefined;
  if (!found) return null;
  const tpl = shownRole(found);
  return (
    <section aria-label={t("details.howLabel")} className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase text-muted-foreground">
        <RoleGlyph icon={tpl.icon} />
        {t("details.how", { role: tpl.title })}
      </h3>
      <dl className="space-y-2 text-sm">
        <div>
          <dt className="font-medium">{t("details.decides")}</dt>
          <dd className="text-pretty text-muted-foreground">{tpl.decides}</dd>
        </div>
        <div>
          <dt className="font-medium">{t("details.goesUp")}</dt>
          <dd className="text-pretty text-muted-foreground">{tpl.goesUp}</dd>
        </div>
      </dl>
    </section>
  );
}

/** What the seat says about itself, read only. */
function SeatFacts({ item }: { item: OrgPosition }) {
  const { t } = useTranslation(["org"]);
  return (
    <dl className="space-y-2 text-sm">
      <div>
        <dt className="font-medium">{t("details.level")}</dt>
        <dd className="text-muted-foreground">{rankLabel(item.rank)}</dd>
      </div>
      {item.unit && (
        <div>
          <dt className="font-medium">{t("details.unit")}</dt>
          <dd className="text-muted-foreground">{item.unit}</dd>
        </div>
      )}
      <div>
        <dt className="font-medium">{t("details.responsible")}</dt>
        <dd className="text-pretty whitespace-pre-line text-muted-foreground">
          {item.description || t("details.nothing")}
        </dd>
      </div>
    </dl>
  );
}

/**
 * The words of a seat. The admin edits them in a fold that stays closed until it is wanted (the holder and the manager come first);
 * everyone else reads them.
 */
export function SeatDetails({
  item,
  palette,
  busy,
  run,
}: {
  item: OrgPosition;
  /** Only the admin has one. */
  palette: OrgPalette | null;
  busy: boolean;
  run: OrgRun;
}) {
  const { t } = useTranslation(["org"]);
  if (!palette)
    return (
      <div className="space-y-4">
        <SeatFacts item={item} />
        {item.team && <p className="text-sm">{t("details.runs", { team: item.team.name })}</p>}
        <RoleNotes item={item} />
      </div>
    );
  return (
    <div className="space-y-4">
      <details className="rounded-lg border px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">{t("details.fold")}</summary>
        <div className="mt-3 space-y-4">
          <SeatFields item={item} busy={busy} run={run} />
          <TeamField item={item} palette={palette} busy={busy} run={run} />
        </div>
      </details>
      <RoleNotes item={item} />
    </div>
  );
}

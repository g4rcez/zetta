import { TreeStructureIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { useState } from "react";

import { Button } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { ORG_PRESETS, type OrgPreset } from "@zetta/core/org-templates";
import type { OrgDraftChoices } from "./org-api";
import { OrgDraftPreview } from "./org-draft";
import { shownPreset, shownPresetTitles } from "./org-text";

/** How a preset reads at a glance: how many seats it makes and the first level under its top seat. */
export function presetSummary(preset: OrgPreset) {
  const rows = shownPresetTitles(preset);
  const top = rows.filter((r) => r.parentRef === 0).map((r) => r.title);
  const unique = [...new Set(top)];
  const first = unique.slice(0, 4).join(", ");
  return {
    seats: rows.length,
    top:
      unique.length > 4
        ? translate("org:start.andMore", { list: first, total: unique.length - 4 })
        : first,
    root: rows[0]?.title ?? "",
  };
}

function PresetCard({
  preset,
  busy,
  onUse,
}: {
  preset: OrgPreset;
  busy: boolean;
  onUse: (key: string) => void;
}) {
  const { t } = useTranslation(["org"]);
  const s = presetSummary(preset);
  const shown = shownPreset(preset);
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4">
      <h3 className="text-base font-semibold">{shown.title}</h3>
      <p className="text-sm text-pretty text-muted-foreground">{shown.description}</p>
      <p className="text-xs text-muted-foreground">
        {s.top
          ? t("start.summaryOver", { total: s.seats, root: s.root, top: s.top })
          : t("start.summary", { total: s.seats, root: s.root })}
        {preset.scope === "department" ? ` ${t("start.underCeo")}` : ""}
      </p>
      <Button
        size="sm"
        variant="outline"
        className="mt-auto self-start"
        disabled={busy}
        onClick={() => onUse(preset.key)}
      >
        {t("start.use")}
      </Button>
    </li>
  );
}

/** The way in that starts from what the admin already has: the teams. It opens a preview; nothing is saved by this button. */
function TeamsCard({ busy, onReview }: { busy: boolean; onReview: () => void }) {
  const { t } = useTranslation(["org"]);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-primary/40 bg-card p-4 sm:flex-row sm:items-center">
      <UsersThreeIcon aria-hidden="true" className="size-8 shrink-0 text-primary" />
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="text-base font-semibold">{t("start.fromTeams")}</h3>
        <p className="text-sm text-pretty text-muted-foreground">{t("start.fromTeamsText")}</p>
      </div>
      <Button disabled={busy} onClick={onReview}>
        {t("start.review")}
      </Button>
    </div>
  );
}

/** What an empty chart shows: the admin starts from their teams, a structure or the CEO alone; everyone else is told the chart is not drawn yet. */
export function OrgStart({
  canEdit,
  busy,
  onPreset,
  onCeo,
  onDraft,
}: {
  canEdit: boolean;
  busy: boolean;
  onPreset: (key: string) => void;
  onCeo: () => void;
  onDraft: (choices: OrgDraftChoices) => void;
}) {
  const { t } = useTranslation(["org"]);
  const [reviewing, setReviewing] = useState(false);
  if (!canEdit)
    return (
      <div className="mx-auto max-w-prose px-4 py-12 text-center">
        <TreeStructureIcon
          aria-hidden="true"
          className="mx-auto mb-3 size-8 text-muted-foreground"
        />
        <p className="text-sm text-pretty text-muted-foreground">{t("start.notDrawn")}</p>
      </div>
    );
  if (reviewing)
    return <OrgDraftPreview busy={busy} onConfirm={onDraft} onCancel={() => setReviewing(false)} />;
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-8">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-balance">{t("start.heading")}</h2>
        <p className="max-w-prose text-sm text-pretty text-muted-foreground">{t("start.intro")}</p>
      </div>
      <TeamsCard busy={busy} onReview={() => setReviewing(true)} />
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ORG_PRESETS.map((p) => (
          <PresetCard key={p.key} preset={p} busy={busy} onUse={onPreset} />
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button disabled={busy} onClick={onCeo}>
          {t("start.ceoOnly")}
        </Button>
        <p className="text-sm text-muted-foreground">{t("start.ceoOnlyText")}</p>
      </div>
    </div>
  );
}

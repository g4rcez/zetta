import { useState, type FormEvent } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { PersonIdentity } from "@/components/person-identity";
import { Trans, useTranslation } from "@/i18n";
import { Button, Input, Select } from "@/components/ui";
import { ORG_TITLE_MAX, type OrgRank } from "@zetta/core/org";
import {
  ORG_PRESETS,
  ORG_ROLE_TEMPLATES,
  ORG_TEMPLATE_CATEGORIES,
  type OrgRoleTemplate,
} from "@zetta/core/org-templates";
import { HolderPicker, type HolderChoice } from "./holder-picker";
import type { OrgCreate, OrgPalette, OrgPosition } from "./org-api";
import { RoleGlyph } from "./org-bits";
import { presetSummary } from "./org-start";
import { rankLabel, shownPreset, shownRole, templateSeed } from "./org-text";

const RANKS: OrgRank[] = ["executive", "lead", "member"];
const SUGGESTIONS = 6;

/** The templates that fit a search, grouped the way the lists show them. The CEO template is offered only to start the chart. */
export function templatesFor(query: string, forCeo: boolean) {
  const q = query.trim().toLowerCase();
  // A search reads the words the person sees.
  const shown = ORG_ROLE_TEMPLATES.map(shownRole);
  const fits = (t: OrgRoleTemplate) =>
    (t.rank === "ceo") === forCeo &&
    (!q || `${t.title} ${t.unit} ${t.description}`.toLowerCase().includes(q));
  return ORG_TEMPLATE_CATEGORIES.map((c) => ({
    ...c,
    templates: shown.filter((t) => t.category === c.id && fits(t)),
  })).filter((c) => c.templates.length > 0);
}

function RoleChip({
  template,
  onPick,
}: {
  template: OrgRoleTemplate;
  onPick: (t: OrgRoleTemplate) => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onPick(template)}
        className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <RoleGlyph icon={template.icon} className="size-3.5 text-muted-foreground" />
        {template.title}
      </button>
    </li>
  );
}

/** The person or bot chosen for the new seat, drawn by face, with the way to change the choice. */
function ChosenHolder({
  choice,
  palette,
  onChange,
}: {
  choice: HolderChoice;
  palette: OrgPalette;
  onChange: () => void;
}) {
  const { t } = useTranslation(["org"]);
  const h = choice.holder;
  const person =
    h.kind === "person" ? palette.people.find((p) => p.userId === h.userId) : undefined;
  const bot = h.kind === "bot" ? palette.bots.find((b) => b.id === h.botId) : undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-card px-2 py-1.5">
        <div className="min-w-0 flex-1">
          {person && <PersonIdentity person={person} size={28} />}
          {bot && <BotIdentity bot={bot} size={28} sub={bot.description} />}
          {!person && !bot && <span className="text-sm">{t("add.nobody")}</span>}
        </div>
        <Button size="sm" variant="ghost" onClick={onChange}>
          {t("add.change")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Adds a seat under another one in two steps, who first: pick the person or the bot (or leave the seat open), then say what the seat is.
 * One button creates the seat and fills it, so nobody has to add an empty seat and come back to it.
 */
export function AddUnderForm({
  parent,
  palette,
  busy,
  onAdd,
  onPreset,
  onCancel,
}: {
  /** The seat the new one reports to. */
  parent: OrgPosition;
  palette: OrgPalette;
  busy: boolean;
  onAdd: (v: OrgCreate) => void;
  /** Adds a whole team under the seat. */
  onPreset: (key: string, parentId: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["org", "common"]);
  const [choice, setChoice] = useState<HolderChoice>();
  const [title, setTitle] = useState("");
  const [rank, setRank] = useState<OrgRank>("member");
  const [templateKey, setTemplateKey] = useState<string>();
  const suggestions = templatesFor(title, false)
    .flatMap((g) => g.templates)
    .filter((role) => role.title.toLowerCase() !== title.trim().toLowerCase())
    .slice(0, SUGGESTIONS);

  const pickHolder = (c: HolderChoice) => {
    setChoice(c);
    // A person who wrote their job title already told what the seat is.
    const h = c.holder;
    const told =
      h.kind === "person" ? palette.people.find((p) => p.userId === h.userId)?.title : "";
    if (told && !title.trim()) setTitle(told);
  };
  const pickRole = (role: OrgRoleTemplate) => {
    setTitle(role.title);
    setTemplateKey(role.key);
    setRank(role.rank === "ceo" ? "member" : role.rank);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!choice || !title.trim() || busy) return;
    onAdd({
      parentId: parent.id,
      title: title.trim(),
      rank,
      ...(templateKey && { templateKey, ...templateSeed(templateKey) }),
      ...(choice.holder.kind !== "open" && { holder: choice.holder }),
    });
  };
  return (
    <section aria-label={t("add.label", { title: parent.title })} className="space-y-5">
      <header className="flex items-center gap-2">
        <h3 className="mr-auto text-sm font-semibold">
          <Trans
            t={t}
            i18nKey="add.heading"
            components={{ name: <span className="text-primary">{parent.title}</span> }}
          />
        </h3>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common:cancel")}
        </Button>
      </header>
      <section aria-label={t("add.whoLabel")} className="space-y-2">
        <h4 className="text-xs font-semibold uppercase text-muted-foreground">{t("add.who")}</h4>
        {choice ? (
          <ChosenHolder choice={choice} palette={palette} onChange={() => setChoice(undefined)} />
        ) : (
          <HolderPicker palette={palette} busy={busy} allowOpen onPick={pickHolder} />
        )}
      </section>
      <form onSubmit={submit} aria-label={t("add.whatLabel")} className="space-y-3">
        <h4 className="text-xs font-semibold uppercase text-muted-foreground">{t("add.what")}</h4>
        <Input
          title={t("details.title")}
          placeholder={t("add.titlePlaceholder")}
          required={false}
          maxLength={ORG_TITLE_MAX}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setTemplateKey(undefined);
          }}
        />
        {suggestions.length > 0 && (
          <ul aria-label={t("add.roles")} className="flex flex-wrap gap-1.5">
            {suggestions.map((role) => (
              <RoleChip key={role.key} template={role} onPick={pickRole} />
            ))}
          </ul>
        )}
        <Select
          title={t("details.level")}
          required={false}
          value={rank}
          onChange={(e) => setRank(RANKS.find((r) => r === e.target.value) ?? "member")}
          options={RANKS.map((r) => ({ value: r, label: rankLabel(r) }))}
        />
        <Button type="submit" disabled={busy || !choice || !title.trim()}>
          {t("add.submit")}
        </Button>
        {!choice && <p className="text-xs text-muted-foreground">{t("add.chooseFirst")}</p>}
      </form>
      <details className="rounded-lg border px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">{t("add.wholeTeam")}</summary>
        <ul className="mt-2 flex flex-wrap gap-2">
          {ORG_PRESETS.filter((p) => p.scope === "department").map((p) => (
            <li key={p.key}>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onPreset(p.key, parent.id)}
              >
                {t("add.preset", { title: shownPreset(p).title, count: presetSummary(p).seats })}
              </Button>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

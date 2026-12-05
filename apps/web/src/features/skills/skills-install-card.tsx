import { useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { Badge } from "../shared/ui";
import { SkillPicker, type PickerItem } from "./skill-picker";
import { TRUST_KEY, warningText, type SkillWarning, type Trust } from "./skills-api";

/** What a bot offered with zetta:skills (apps/server/src/modules/chat/service.ts, proposal kind install_skills). */
export type SkillsOffer = {
  repo: string;
  ref: string;
  trust: Trust | null;
  skills: {
    name: string;
    path: string;
    description: string;
    warnings: SkillWarning[];
    installed: boolean;
  }[];
  preselected: string[];
  /** The bots the chief named for a team build: offered as the first choice. */
  forBots?: { id: string; name: string }[];
};
export type SkillsChoice = { paths: string[]; target: "bot" | "all" | "picked" };

/**
 * The card where a bot asks to install skills: the person chooses which ones and who gets them. Nothing is installed until they press
 * Install, and "Not now" installs nothing.
 */
export function SkillsInstallCard({
  offer,
  busy,
  error,
  onDecide,
}: {
  offer: SkillsOffer;
  busy: boolean;
  error?: string | undefined;
  onDecide: (approve: boolean, choice?: SkillsChoice) => void;
}) {
  const { t } = useTranslation(["skills"]);
  const [selected, setSelected] = useState<string[]>(offer.preselected);
  const named = offer.forBots?.map((b) => b.name).join(", ") ?? "";
  const [target, setTarget] = useState<SkillsChoice["target"]>(named ? "picked" : "bot");
  const targets: SkillsChoice["target"][] = named ? ["picked", "bot", "all"] : ["bot", "all"];
  const targetLabel = (to: SkillsChoice["target"]) =>
    to === "picked" ? named : t(to === "bot" ? "install.thisBot" : "install.allBots");
  // Skills the person already has can be chosen too, to give them to more bots.
  const onlyInstalled =
    selected.length > 0 &&
    offer.skills.filter((k) => selected.includes(k.path)).every((k) => k.installed);
  const items: PickerItem[] = offer.skills.map((k) => ({
    key: k.path,
    name: k.name,
    description: k.description,
    href: `https://github.com/${offer.repo}/blob/${offer.ref}/${k.path}`,
    installed: k.installed,
    blocked: k.warnings[0] ? warningText(k.warnings[0]) : undefined,
  }));
  return (
    <section
      aria-label={t("install.title")}
      className="space-y-3 rounded-2xl border bg-muted/40 p-5 text-sm"
    >
      <div className="space-y-1">
        <h3 className="text-lg font-semibold">{t("install.title")}</h3>
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <span>
            {offer.repo} · {offer.ref.slice(0, 7)}
          </span>
          {offer.trust ? (
            <Badge tone="success">{t(TRUST_KEY[offer.trust])}</Badge>
          ) : (
            <Badge tone="warning">{t("trust.unlisted")}</Badge>
          )}
        </p>
      </div>
      <SkillPicker items={items} selected={selected} onChange={setSelected} />
      <div
        role="group"
        aria-label={t("install.whoGets")}
        className="flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3"
      >
        <span>{t("install.whoGets")}</span>
        <span className="flex gap-1 rounded-full bg-muted p-1">
          {targets.map((to) => (
            <Button
              key={to}
              size="sm"
              type="button"
              variant={target === to ? "outline" : "ghost"}
              aria-pressed={target === to}
              onClick={() => setTarget(to)}
            >
              {targetLabel(to)}
            </Button>
          ))}
        </span>
      </div>
      <p className="text-muted-foreground">{t("install.trustNote")}</p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          disabled={busy || selected.length === 0}
          onClick={() => onDecide(true, { paths: selected, target })}
        >
          {selected.length === 0
            ? t("install.install")
            : t(
                !onlyInstalled
                  ? "install.installCount"
                  : target === "all"
                    ? "install.addToAll"
                    : target === "picked"
                      ? "install.addToNamed"
                      : "install.addToThis",
                { count: selected.length, names: named },
              )}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => onDecide(false)}>
          {t("install.notNow")}
        </Button>
      </div>
    </section>
  );
}

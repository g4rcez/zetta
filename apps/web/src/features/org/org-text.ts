import { currentLanguage, t } from "@/i18n";
import type { OrgRank } from "@zetta/core/org";
import {
  orgTemplateByKey,
  presetRows,
  type OrgPreset,
  type OrgRoleTemplate,
} from "@zetta/core/org-templates";

/** The text of `packages/core` (seat levels, role templates, structures) in the language shown, found by the package's ids. */

const RANK_KEY = {
  ceo: "org:rank.ceo",
  executive: "org:rank.executive",
  lead: "org:rank.lead",
  member: "org:rank.member",
} as const satisfies Record<OrgRank, string>;

export const rankLabel = (rank: OrgRank): string => t(RANK_KEY[rank]);

const ROLE_ID = {
  ceo: "ceo",
  coo: "coo",
  cto: "cto",
  cfo: "cfo",
  cmo: "cmo",
  cpo: "cpo",
  "head-engineering": "headEngineering",
  "eng-manager": "engManager",
  "tech-lead": "techLead",
  "software-engineer": "softwareEngineer",
  "qa-engineer": "qaEngineer",
  "devops-sre": "devopsSre",
  "product-manager": "productManager",
  "product-designer": "productDesigner",
  "data-analyst": "dataAnalyst",
  "marketing-manager": "marketingManager",
  "content-writer": "contentWriter",
  "sales-lead": "salesLead",
  "account-executive": "accountExecutive",
  "support-lead": "supportLead",
  "support-agent": "supportAgent",
  "people-hr": "peopleHr",
  "finance-ops": "financeOps",
  "legal-counsel": "legalCounsel",
  "executive-assistant": "executiveAssistant",
} as const;

const PRESET_ID = {
  "solo-founder": "soloFounder",
  "small-startup": "smallStartup",
  agency: "agency",
  "product-team": "productTeam",
  "support-desk": "supportDesk",
} as const;

const has = <T extends object>(table: T, key: string): key is keyof T & string =>
  Object.hasOwn(table, key);

/** A role template as a person reads it. A template with no translation reads as the package wrote it. */
export function shownRole(template: OrgRoleTemplate): OrgRoleTemplate {
  if (!has(ROLE_ID, template.key)) return template;
  const id = ROLE_ID[template.key];
  return {
    ...template,
    title: t(`org:roles.${id}.title`),
    unit: t(`org:roles.${id}.unit`),
    description: t(`org:roles.${id}.description`),
    decides: t(`org:roles.${id}.decides`),
    goesUp: t(`org:roles.${id}.goesUp`),
  };
}

/** A ready-made structure as a person reads it. */
export function shownPreset(preset: OrgPreset): OrgPreset {
  if (!has(PRESET_ID, preset.key)) return preset;
  const id = PRESET_ID[preset.key];
  return {
    ...preset,
    title: t(`org:presets.${id}.title`),
    description: t(`org:presets.${id}.description`),
  };
}

/** The seat titles a structure would make, as a person reads them. */
export function shownPresetTitles(preset: OrgPreset) {
  return presetRows(preset).map((row) => {
    const template = orgTemplateByKey(row.templateKey);
    // A title the structure wrote for itself stays; only the template's own title has a translation.
    const title = template?.title === row.title ? shownRole(template).title : row.title;
    return { parentRef: row.parentRef, title };
  });
}

/**
 * The words to save with a seat made from a template, which become the person's own. The server fills the English ones by itself, so
 * nothing is sent in English.
 */
export function templateSeed(key: string): { unit?: string; description?: string } {
  const template = orgTemplateByKey(key);
  if (!template || currentLanguage() === "en") return {};
  const { unit, description } = shownRole(template);
  return { unit, description };
}

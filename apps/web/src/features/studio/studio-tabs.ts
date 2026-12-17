import { t } from "@/i18n";

/**
 * `blurb` is the one-line description under the page title and on the Overview. Both texts are getters: they are read in the language shown,
 * so read them while rendering. Compare `slug`, never `label`.
 */
export const studioTabs = [
  {
    slug: "overview",
    get label() {
      return t("studio:tabs.overview.label");
    },
    get blurb() {
      return t("studio:tabs.overview.blurb");
    },
  },
  {
    slug: "output-styles",
    get label() {
      return t("studio:tabs.outputStyles.label");
    },
    get blurb() {
      return t("studio:tabs.outputStyles.blurb");
    },
  },
  {
    slug: "workflows",
    get label() {
      return t("studio:tabs.workflows.label");
    },
    get blurb() {
      return t("studio:tabs.workflows.blurb");
    },
  },
  {
    slug: "decisions",
    get label() {
      return t("studio:tabs.decisions.label");
    },
    get blurb() {
      return t("studio:tabs.decisions.blurb");
    },
  },
  {
    slug: "accounts",
    get label() {
      return t("studio:tabs.accounts.label");
    },
    get blurb() {
      return t("studio:tabs.accounts.blurb");
    },
  },
  {
    slug: "computer",
    get label() {
      return t("studio:tabs.computer.label");
    },
    get blurb() {
      return t("studio:tabs.computer.blurb");
    },
  },
  {
    slug: "plugins",
    get label() {
      return t("studio:tabs.plugins.label");
    },
    get blurb() {
      return t("studio:tabs.plugins.blurb");
    },
  },
  {
    slug: "snapshots",
    get label() {
      return t("studio:tabs.snapshots.label");
    },
    get blurb() {
      return t("studio:tabs.snapshots.blurb");
    },
  },
  {
    slug: "invites",
    get label() {
      return t("studio:tabs.invites.label");
    },
    get blurb() {
      return t("studio:tabs.invites.blurb");
    },
  },
  {
    slug: "phone",
    get label() {
      return t("studio:tabs.phone.label");
    },
    get blurb() {
      return t("studio:tabs.phone.blurb");
    },
  },
  {
    slug: "voice",
    get label() {
      return t("studio:tabs.voice.label");
    },
    get blurb() {
      return t("studio:tabs.voice.blurb");
    },
  },
  {
    slug: "rules",
    get label() {
      return t("studio:tabs.rules.label");
    },
    get blurb() {
      return t("studio:tabs.rules.blurb");
    },
  },
  {
    slug: "settings",
    get label() {
      return t("studio:tabs.settings.label");
    },
    get blurb() {
      return t("studio:tabs.settings.blurb");
    },
  },
  {
    slug: "governance",
    get label() {
      return t("studio:tabs.governance.label");
    },
    get blurb() {
      return t("studio:tabs.governance.blurb");
    },
  },
  {
    slug: "activity",
    get label() {
      return t("studio:tabs.activity.label");
    },
    get blurb() {
      return t("studio:tabs.activity.blurb");
    },
  },
] as const;

export type StudioTab = (typeof studioTabs)[number]["slug"];

export const isStudioTab = (value: string): value is StudioTab =>
  studioTabs.some((t) => t.slug === value);

/** Studio sections promoted to the main app rail; the Studio side nav lists the rest. */
export const railTabs: readonly StudioTab[] = ["plugins", "computer"];
export const isRailTab = (slug: string) => railTabs.includes(slug as StudioTab);

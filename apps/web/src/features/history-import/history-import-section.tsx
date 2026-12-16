import { Link } from "@tanstack/react-router";

import { useTranslation } from "@/i18n";
import { Section } from "../preferences/section";

/** The part of Preferences that leads to the chat history import, which is a page of its own. */
export function HistoryImportSection() {
  const { t } = useTranslation(["historyImport"]);
  return (
    <Section id="chat-history" title={t("section.title")} description={t("section.description")}>
      <Link
        to="/preferences/history-import"
        className="inline-flex h-8 items-center gap-2 rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
      >
        {t("section.open")}
      </Link>
    </Section>
  );
}

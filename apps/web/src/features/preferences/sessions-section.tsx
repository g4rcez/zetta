import { Link } from "@tanstack/react-router";

import { useTranslation } from "@/i18n";
import { Section } from "./section";

/** The devices where the person is signed in. The list, who is online and signing one out are on their own page. */
export function SessionsSection() {
  const { t } = useTranslation(["preferences"]);
  return (
    <Section id="sessions" title={t("sessions.title")} description={t("sessions.description")}>
      <Link
        to="/devices"
        className="inline-flex h-8 items-center gap-2 rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
      >
        {t("sessions.manage")}
      </Link>
    </Section>
  );
}

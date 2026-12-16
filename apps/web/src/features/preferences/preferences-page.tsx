import { SlidersHorizontalIcon } from "@phosphor-icons/react";

import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";
import { ApprovalsSection } from "./approvals-section";
import { BriefSection } from "../brief/brief-section";
import { DisplaySection } from "./display-section";
import { HistoryImportSection } from "../history-import/history-import-section";
import { NotificationsSection } from "./notifications-section";
import { ProfileSection } from "./profile-section";
import { SecuritySection } from "./security-section";
import { VersionLine } from "../updates/version-line";
import { SessionsSection } from "./sessions-section";

/** The signed-in person's own profile, password, display choices and sessions, in one scrolling page. */
export function PreferencesPage() {
  const { t } = useTranslation(["preferences"]);
  return (
    <PageFrame width="form">
      <PageHeader icon={SlidersHorizontalIcon} title={t("page.title")} lede={t("page.intro")} />
      <ProfileSection />
      <SecuritySection />
      <DisplaySection />
      <ApprovalsSection />
      <NotificationsSection />
      <BriefSection />
      <SessionsSection />
      <HistoryImportSection />
      <VersionLine className="pt-2 text-center" />
    </PageFrame>
  );
}

import { HourglassMediumIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useState } from "react";

import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";

import { AccountLimitsView } from "./limits-view";

/** The page of the limits: what each connected AI account may still use, for the bots the person sees. */
export function AiLimitsPage() {
  const { t } = useTranslation(["engineAccounts"]);
  const [error, setError] = useState<string>();
  return (
    <PageFrame width="column">
      <PageHeader icon={HourglassMediumIcon} title={t("limits.title")} lede={t("limits.lede")} />
      {error && <Alert theme="danger">{error}</Alert>}
      <AccountLimitsView onError={setError} />
    </PageFrame>
  );
}

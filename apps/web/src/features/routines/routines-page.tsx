import { CalendarDotsIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useState } from "react";

import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";
import { Routines } from "./routines";
import type { RoutinesSearch } from "./routines-search";

/** Routines are a main destination: every routine with its status, its one chat and its run history. */
export function RoutinesPage({
  search,
  setSearch,
}: {
  search: RoutinesSearch;
  setSearch: (next: Partial<RoutinesSearch>, history?: "push" | "replace") => void;
}) {
  const { t } = useTranslation(["routines"]);
  const [error, setError] = useState<string>();
  return (
    <PageFrame>
      <PageHeader icon={CalendarDotsIcon} title={t("page.title")} lede={t("page.intro")} />
      {error && <Alert theme="danger">{error}</Alert>}
      <Routines onError={setError} search={search} setSearch={setSearch} />
    </PageFrame>
  );
}

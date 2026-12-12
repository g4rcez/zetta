import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { updatesQueries } from "./updates-api";

/**
 * The commit this page load first heard the server run: `undefined` before the first answer, `null` when that server carries no build
 * stamp. It is per page load by design: a reload starts over with the new build.
 */
let loadedCommit: string | null | undefined;

/** Forgets the commit, as a new page load does. For tests. */
export const resetLoadedCommit = () => void (loadedCommit = undefined);

/**
 * A quiet bar for every signed-in person when the server now runs another build than the one this tab loaded: the page in front of them is
 * the old version. It asks the person to reload and never reloads by itself (a half-typed message would be lost). The tab learns when the
 * server answers again after a restart: the live channel's resync refetches the version.
 */
export function NewVersionNotice() {
  const { t } = useTranslation(["updates"]);
  const { data } = useQuery(updatesQueries.version());
  const commit = data?.build?.commit ?? null;
  useEffect(() => {
    if (data && loadedCommit === undefined) loadedCommit = commit;
  }, [data, commit]);
  if (!data || commit === null || !loadedCommit || commit === loadedCommit) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-primary/10 px-4 py-2 text-sm"
    >
      <ArrowClockwiseIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-pretty">{t("newVersion.message")}</p>
      <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
        {t("newVersion.reload")}
      </Button>
    </div>
  );
}

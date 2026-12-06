import { LightningIcon, PlusIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useState } from "react";

import { Button } from "@/components/ui";
import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";
import { Marketplace } from "./marketplace";
import { MySkills } from "./my-skills";
import type { SkillsSearch } from "./skills-search";

type Tab = "mine" | "market";
const TABS = [
  { id: "mine", labelKey: "skills:page.mine" },
  { id: "market", labelKey: "skills:page.market" },
] as const satisfies readonly { id: Tab; labelKey: string }[];

/** Skills a bot brings to its harness: a personal library, plus a marketplace to install more from GitHub. */
export function SkillsPage({
  userId,
  isAdmin,
  search,
  setSearch,
  onNew,
}: {
  userId: string;
  isAdmin: boolean;
  /** The view, as it is in the address. */
  search: SkillsSearch;
  setSearch: (
    patch: Partial<Record<keyof SkillsSearch, string | undefined>>,
    options?: { replace?: boolean },
  ) => void;
  /** Opens the page where a new skill is written. */
  onNew: () => void;
}) {
  const { t } = useTranslation(["skills"]);
  const tab: Tab = search.tab ?? "mine";
  const [error, setError] = useState<string>();
  return (
    <PageFrame>
      <PageHeader
        icon={LightningIcon}
        title={t("page.title")}
        lede={t("page.intro")}
        actions={
          <Button size="sm" onClick={onNew}>
            <PlusIcon aria-hidden="true" className="size-4" />
            {t("page.newSkill")}
          </Button>
        }
      />
      <div role="group" aria-label={t("page.title")} className="flex gap-1">
        {TABS.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={tab === item.id ? "default" : "outline"}
            aria-pressed={tab === item.id}
            onClick={() => setSearch({ tab: item.id === "market" ? "market" : undefined })}
          >
            {t(item.labelKey)}
          </Button>
        ))}
      </div>
      {error && <Alert theme="danger">{error}</Alert>}
      {tab === "mine" ? (
        <MySkills
          userId={userId}
          isAdmin={isAdmin}
          scope={search.scope === "all" ? "all" : "mine"}
          onScope={(scope) => setSearch({ scope: scope === "all" ? "all" : undefined })}
          search={search}
          setSearch={setSearch}
          onError={setError}
        />
      ) : (
        <Marketplace
          q={search.q}
          filter={search.filter ?? ""}
          onQuery={(q) => setSearch({ q, filter: undefined })}
          onFilter={(filter) => setSearch({ filter }, { replace: true })}
          onError={setError}
        />
      )}
    </PageFrame>
  );
}

import { Link } from "@tanstack/react-router";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { Badge, list, listItem } from "../shared/ui";
import {
  RELATION_KEY,
  SOURCE_KEY,
  type Detail,
  type Link as MemoryLink,
  type Status,
  type Version,
} from "./memory-api";

const heading = "text-sm font-medium";
const VERSION_STATUS_KEY = {
  current: "memory:versionStatus.current",
  stale: "memory:versionStatus.stale",
  archived: "memory:versionStatus.archived",
} as const satisfies Record<Status, string>;

function LinkGroup({ title, rows }: { title: string; rows: MemoryLink[] }) {
  const { t } = useTranslation(["memory"]);
  if (rows.length === 0) return null;
  return (
    <div className="space-y-1">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <ul className="space-y-1 text-sm">
        {rows.map((l) => (
          <li key={`${l.relation}:${l.slug}`} className="flex flex-wrap items-center gap-2">
            <Badge>{t(RELATION_KEY[l.relation])}</Badge>
            <Link to="/memory/$slug" params={{ slug: l.slug }} className="hover:underline">
              {l.title}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The edges of the graph around an item, grouped by relation: what it points to and what points to it. */
export function LinkLists({
  links,
  linkedFrom,
}: {
  links: MemoryLink[];
  linkedFrom: MemoryLink[];
}) {
  const { t } = useTranslation(["memory"]);
  return (
    <section aria-labelledby="memory-links" className="space-y-3">
      <h2 id="memory-links" className={heading}>
        {t("side.links")}
      </h2>
      {links.length === 0 && linkedFrom.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("side.notLinked")}</p>
      ) : (
        <>
          <LinkGroup title={t("side.linksTo")} rows={links} />
          <LinkGroup title={t("side.linkedFrom")} rows={linkedFrom} />
        </>
      )}
    </section>
  );
}

export function SourceList({
  sources,
}: {
  sources: Extract<Detail, { access: "own" }>["sources"];
}) {
  const { t } = useTranslation(["memory"]);
  return (
    <section aria-labelledby="memory-sources" className="space-y-2">
      <h2 id="memory-sources" className={heading}>
        {t("side.sources")}
      </h2>
      {sources.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("side.noSources")}</p>
      ) : (
        <ul className={list}>
          {sources.map((s) => (
            <li
              key={`${s.kind}:${s.ref}`}
              className={`${listItem} flex flex-wrap items-center gap-2`}
            >
              <Badge>{t(SOURCE_KEY[s.kind])}</Badge>
              {s.kind === "url" ? (
                <a
                  href={s.ref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all hover:underline"
                >
                  {s.label}
                </a>
              ) : s.kind === "item" ? (
                <Link
                  to="/memory/$slug"
                  params={{ slug: s.ref }}
                  className="break-words hover:underline"
                >
                  {s.label}
                </Link>
              ) : (
                <span className="break-words">{s.label}</span>
              )}
              {s.status !== "current" && (
                <Badge tone="warning">
                  {s.status === "gone" ? t("side.gone") : t("side.changed")}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function VersionList({
  history,
  current,
  who,
  when,
  onRestore,
}: {
  history: Version[];
  current: number;
  who: (by: Version["author"], botId: string | null) => string;
  when: (iso: string) => string;
  onRestore: (version: number) => void;
}) {
  const { t } = useTranslation(["memory"]);
  return (
    <section aria-labelledby="memory-versions" className="space-y-2">
      <h2 id="memory-versions" className={heading}>
        {t("side.versions")}
      </h2>
      <ul className={list}>
        {history.map((h) => (
          <li
            key={h.version}
            className={`${listItem} flex flex-wrap items-center justify-between gap-2`}
          >
            <span>
              {t("side.version", {
                version: h.version,
                who: who(h.author, h.botId),
                date: when(h.createdAt),
              })}
              {h.status !== "current" && (
                <span className="ml-2">
                  <Badge>{t(VERSION_STATUS_KEY[h.status])}</Badge>
                </span>
              )}
            </span>
            {h.version !== current && (
              <Button size="xs" variant="outline" onClick={() => onRestore(h.version)}>
                {t("side.restore")}
                <span className="sr-only">{t("side.restoreVersion", { version: h.version })}</span>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

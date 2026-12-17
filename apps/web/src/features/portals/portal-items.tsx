import { XIcon } from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { ActionHint } from "@/components/action-hint";
import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { StatusChip } from "../reviews/reviews-page";
import { reviewQueries, type ReviewStatus } from "../reviews/reviews-api";
import type { PortalItem } from "./portals-api";

/** One thing the client sees. A review links to its page; a task shows as it stands. */
export function ItemRow({
  item,
  busy,
  onRemove,
}: {
  item: PortalItem;
  busy: boolean;
  onRemove: (item: PortalItem) => void;
}) {
  const { t } = useTranslation(["portals"]);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
      <span className="min-w-0 flex-1 basis-48">
        {item.reviewId ? (
          <Link
            to="/reviews/$reviewId"
            params={{ reviewId: item.reviewId }}
            className="block truncate font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {item.title}
          </Link>
        ) : (
          <span className="block truncate font-medium">{item.title}</span>
        )}
        <span className="text-xs text-muted-foreground">
          {item.kind === "review" ? t("items.review") : t("items.task")}
          {item.openNotes > 0 && ` · ${t("items.openNotes", { count: item.openNotes })}`}
        </span>
      </span>
      <span className="flex items-center gap-2">
        {item.kind === "review" && <StatusChip status={item.status as ReviewStatus} />}
        <ActionHint label={t("items.remove")}>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("items.remove")}
            disabled={busy}
            onClick={() => onRemove(item)}
          >
            <XIcon aria-hidden="true" className="size-4" />
          </Button>
        </ActionHint>
      </span>
    </li>
  );
}

/** Choose one of the person's reviews that the portal does not show yet. */
export function AddReview({
  shown,
  busy,
  onAdd,
}: {
  shown: ReadonlySet<string>;
  busy: boolean;
  onAdd: (reviewId: string) => void;
}) {
  const { t } = useTranslation(["portals"]);
  const { data } = useInfiniteQuery(reviewQueries.list({}));
  const [choice, setChoice] = useState("");
  const options = flatItems(data).filter((r) => !shown.has(r.id));
  if (options.length === 0)
    return <p className="text-sm text-muted-foreground">{t("items.noneToAdd")}</p>;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1 basis-56">
        <Select
          title={t("items.add")}
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
          options={[
            { value: "", label: t("items.pick") },
            ...options.map((r) => ({ value: r.id, label: r.title })),
          ]}
        />
      </div>
      <Button
        variant="outline"
        disabled={busy || !choice}
        onClick={() => {
          onAdd(choice);
          setChoice("");
        }}
      >
        {t("items.submit")}
      </Button>
    </div>
  );
}

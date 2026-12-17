import { FilmSlateIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState, type ChangeEvent } from "react";

import { LoadMore } from "@/components/load-more";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorCode } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { Empty, list, listItem, Loading } from "../shared/ui";
import {
  reviewQueries,
  uploadFile,
  createReview,
  type ReviewRow,
  type ReviewStatus,
} from "./reviews-api";
import {
  REVIEW_STATUS_FILTERS,
  withReviewsSearch,
  type ReviewStatusFilter,
  type ReviewsSearch,
} from "./reviews-search";

export const STATUS_KEY = {
  draft: "reviews:status.draft",
  in_review: "reviews:status.in_review",
  changes_requested: "reviews:status.changes_requested",
  approved: "reviews:status.approved",
} as const satisfies Record<ReviewStatus, string>;

const KIND_KEY = { video: "reviews:kind.video", image: "reviews:kind.image" } as const;

/** Where a review stands, as a chip: the words carry it, the colour only helps. */
export function StatusChip({ status }: { status: ReviewStatus }) {
  const { t } = useTranslation(["reviews"]);
  const tone =
    status === "approved"
      ? "bg-success/10 text-success"
      : status === "changes_requested"
        ? "bg-destructive/10 text-destructive"
        : status === "in_review"
          ? "bg-primary/10 text-primary"
          : "bg-muted text-muted-foreground";
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>
      {t(STATUS_KEY[status])}
    </span>
  );
}

function ReviewItem({ row }: { row: ReviewRow }) {
  const { t } = useTranslation(["reviews"]);
  return (
    <li>
      <Link
        to="/reviews/$reviewId"
        params={{ reviewId: row.id }}
        className={`${listItem} flex flex-wrap items-center justify-between gap-x-6 gap-y-1 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`}
      >
        <span className="min-w-0 flex-1 basis-64">
          <span className="block truncate font-medium">{row.title}</span>
          <span className="block text-xs text-muted-foreground">
            {t(KIND_KEY[row.kind])} · {t("row.versions", { count: row.versions })} ·{" "}
            {t("row.updated", { when: relativeTime(row.updatedAt) })}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
          {row.openNotes > 0 && <span>{t("row.openNotes", { count: row.openNotes })}</span>}
          <StatusChip status={row.status} />
        </span>
      </Link>
    </li>
  );
}

function StatusFilter({
  search,
  setSearch,
}: {
  search: ReviewsSearch;
  setSearch: (next: ReviewsSearch, how: "push" | "replace") => void;
}) {
  const { t } = useTranslation(["reviews"]);
  const pick = (status: ReviewStatusFilter | undefined) =>
    setSearch(withReviewsSearch(search, { status }), "push");
  return (
    <div role="group" aria-label={t("filter.status")} className="flex flex-wrap gap-2">
      <Button
        size="sm"
        variant={search.status ? "outline" : "default"}
        aria-pressed={!search.status}
        onClick={() => pick(undefined)}
      >
        {t("filter.all")}
      </Button>
      {REVIEW_STATUS_FILTERS.map((status) => (
        <Button
          key={status}
          size="sm"
          variant={search.status === status ? "default" : "outline"}
          aria-pressed={search.status === status}
          onClick={() => pick(status)}
        >
          {t(STATUS_KEY[status])}
        </Button>
      ))}
    </div>
  );
}

/** Reviews: the person's videos and pictures under review. The filter is in the address; upload starts a new review from a file. */
export function ReviewsPage({
  search,
  setSearch,
}: {
  search: ReviewsSearch;
  setSearch: (next: ReviewsSearch, how: "push" | "replace") => void;
}) {
  const { t } = useTranslation(["reviews"]);
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery(
    reviewQueries.list(search),
  );
  const rows = flatItems(data);

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setProblem(undefined);
    if (!/^(video|image)\//.test(file.type)) return setProblem(t("upload.notMedia"));
    setBusy(true);
    try {
      const artifact = await uploadFile(file);
      const { review } = await createReview({ artifactId: artifact.id });
      await navigate({ to: "/reviews/$reviewId", params: { reviewId: review.id } });
    } catch (failure) {
      const code = errorCode(failure) ?? (failure as { code?: string }).code;
      setProblem(
        code === "TOO_LARGE"
          ? t("upload.tooLarge")
          : code === "QUOTA"
            ? t("upload.quota")
            : t("upload.failed"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageFrame width="column">
      <PageHeader
        icon={FilmSlateIcon}
        title={t("page.title")}
        lede={t("page.lede")}
        actions={
          <>
            <input
              ref={input}
              type="file"
              accept="video/*,image/*"
              className="sr-only"
              aria-label={t("upload.choose")}
              onChange={(e) => void choose(e)}
            />
            <Button disabled={busy} onClick={() => input.current?.click()}>
              <UploadSimpleIcon aria-hidden="true" className="size-4" />
              {busy ? t("upload.uploading") : t("upload.choose")}
            </Button>
          </>
        }
      />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <section aria-label={t("filter.region")} className="space-y-3">
        <StatusFilter search={search} setSearch={setSearch} />
        <Input
          title={t("filter.search")}
          name="q"
          type="search"
          value={search.q ?? ""}
          onChange={(e) => setSearch(withReviewsSearch(search, { q: e.target.value }), "replace")}
        />
      </section>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {t("page.loadError")}
        </p>
      ) : !data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty>
          {search.status || search.q || search.bot ? t("page.emptyFiltered") : t("page.empty")}
        </Empty>
      ) : (
        <>
          <ul className={list}>
            {rows.map((row) => (
              <ReviewItem key={row.id} row={row} />
            ))}
          </ul>
          <LoadMore
            hasMore={Boolean(hasNextPage)}
            loading={isFetchingNextPage}
            onMore={() => void fetchNextPage()}
            label={t("page.loadOlder")}
          />
        </>
      )}
    </PageFrame>
  );
}

import { LoadMore } from "@/components/load-more";
import { Input } from "@/components/ui";

/**
 * What goes under a `Select` whose options come a page at a time: a search box (the server filters) once the list is longer than one
 * page, and the end of the list that loads the next one. Nothing at all for a short list.
 *
 * The search is the picker's own state, not a filter of the page, so it stays out of the address.
 */
export function PickerPages({
  label,
  q,
  onSearch,
  long,
  hasMore,
  loadingMore,
  more,
}: {
  /** What the search box is called. */
  label: string;
  q: string;
  onSearch: (q: string) => void;
  long: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  more: () => void;
}) {
  return (
    <>
      {(long || q !== "") && (
        <Input
          title={label}
          type="search"
          required={false}
          maxLength={100}
          value={q}
          onChange={(e) => onSearch(e.target.value)}
          // The picker usually sits in a form: Enter here must not send it.
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
        />
      )}
      {hasMore && <LoadMore hasMore={hasMore} loading={loadingMore} onMore={more} />}
    </>
  );
}

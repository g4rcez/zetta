/**
 * Bot pickers over the paged list: the server searches what is typed, and the chosen bots stay on screen whatever page they are on.
 * `BotPicker` and `BotSelect` draw; these two read.
 */
import { useState } from "react";

import { BotPicker } from "@/components/bot-picker";
import { BotSelect, type BotSelectProps } from "@/components/bot-select";
import { PickerPages } from "@/components/picker-pages";
import { useBotPicker, type BotFilters } from "@/features/chat/use-bots";
import { useTranslation } from "@/i18n";

/** What goes under a list of bots: the search box once the list is longer than one page, and the end that loads the next one. */
export function BotPickerPages({ picker }: { picker: ReturnType<typeof useBotPicker> }) {
  const { t } = useTranslation(["shell"]);
  return (
    <PickerPages
      label={t("botPicker.search")}
      q={picker.q}
      onSearch={picker.setQ}
      long={picker.long}
      hasMore={picker.hasMore}
      loadingMore={picker.loadingMore}
      more={picker.more}
    />
  );
}

/** Ticks any number of bots. `selected` is saved whole by the caller, so an id no page has shown yet stays in it. */
export function SearchBotPicker({
  filters,
  selected,
  onChange,
}: {
  filters?: BotFilters;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const picker = useBotPicker(filters, selected);
  return (
    <div className="space-y-2">
      {/* An empty answer while the list or a search is on its way is not "you have no bots". */}
      {picker.listed && <BotPicker bots={picker.bots} selected={selected} onChange={onChange} />}
      <BotPickerPages picker={picker} />
    </div>
  );
}

/** `BotSelect` over every bot: typing asks the server. `without` leaves one bot out (the one being edited). */
export function SearchBotSelect({
  filters,
  without,
  value,
  defaultValue,
  onChange,
  ...rest
}: Omit<BotSelectProps, "bots" | "onSearch"> & { filters?: BotFilters; without?: string }) {
  const [own, setOwn] = useState(defaultValue ?? "");
  const current = value ?? own;
  const picker = useBotPicker(filters, [current]);
  const bots = without ? picker.bots.filter((b) => b.id !== without) : picker.bots;
  return (
    <BotSelect
      {...rest}
      bots={bots}
      value={current}
      onSearch={picker.setQ}
      onChange={(id) => {
        setOwn(id);
        onChange?.(id);
      }}
    />
  );
}

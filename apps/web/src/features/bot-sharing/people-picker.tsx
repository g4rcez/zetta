import type { ReactNode } from "react";

import { PickerPages } from "@/components/picker-pages";
import { PersonIdentity } from "@/components/person-identity";
import { Checkbox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { SHARE_LIMIT, type SharedPerson } from "./bot-sharing-api";
import { usePeoplePages } from "./use-people-pages";

const row =
  "flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 has-[:checked]:border-primary has-[:checked]:bg-primary/[0.06]";
const toggle = (list: string[], id: string) =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

/**
 * Who a bot is shared with, picked by face from the people of the workspace. The list is searched by the server, a page at a time; what is
 * ticked or `saved` stays on screen whatever page it is on. `hideYou` leaves out the person looking (the owner already has the bot).
 */
export function PeoplePicker({
  chosen,
  onChange,
  saved = [],
  hideYou = false,
  trailing,
}: {
  chosen: string[];
  onChange: (ids: string[]) => void;
  saved?: readonly SharedPerson[];
  hideYou?: boolean;
  /** Something beside the row of a person who is ticked (the canvas puts what each may do there). */
  trailing?: (userId: string) => ReactNode;
}) {
  const { t } = useTranslation(["botSharing"]);
  const people = usePeoplePages(chosen, saved);
  const rows = people.rows.filter((p) => !(hideYou && "isYou" in p && p.isYou));
  const full = chosen.length >= SHARE_LIMIT;
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-1 text-sm font-medium">{t("picker.legend")}</legend>
      {rows.length ? (
        <ul className="grid gap-1.5 sm:grid-cols-2">
          {rows.map((p) => (
            <li key={p.userId} className="flex min-w-0 items-center gap-1.5">
              <label className={`${row} flex-1`}>
                <Checkbox
                  checked={chosen.includes(p.userId)}
                  disabled={full && !chosen.includes(p.userId)}
                  onChange={() => onChange(toggle(chosen, p.userId))}
                />
                <PersonIdentity person={p} size={24} />
              </label>
              {trailing && chosen.includes(p.userId) ? trailing(p.userId) : null}
            </li>
          ))}
        </ul>
      ) : people.empty ? (
        <p className="text-sm text-muted-foreground">{t("picker.nobody")}</p>
      ) : null}
      <PickerPages label={t("picker.find")} {...people.pages} />
      <p className="text-xs text-muted-foreground">
        {t("picker.count", { count: chosen.length, max: SHARE_LIMIT })}
      </p>
    </fieldset>
  );
}

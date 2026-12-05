import { Link } from "@tanstack/react-router";

import { BotIdentity } from "@/components/bot-identity";
import { PickerPages } from "@/components/picker-pages";
import { Checkbox } from "@/components/ui";
import { PersonIdentity } from "@/components/person-identity";
import { Trans, useTranslation } from "@/i18n";
import { useBots } from "../chat/use-bots";
import type { ProjectBot, ProjectPerson } from "./projects-api";
import { useCandidatePages } from "./use-candidates";

const toggle = (list: string[], id: string) =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
const row =
  "flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 has-[:checked]:border-primary has-[:checked]:bg-primary/[0.06]";

const NO_BOTS: readonly ProjectBot[] = [];
const NO_PEOPLE: readonly ProjectPerson[] = [];
const botKey = (b: ProjectBot) => b.id;
const personKey = (p: ProjectPerson) => p.userId;

/**
 * Who works on a project, picked by face: the owner's bots and the people of their teams. A bot gets the brief and the project memory;
 * a person can be asked for things and reads the project page. Both lists come a page at a time and the server searches them; what is
 * ticked or saved stays on screen whatever page it is on.
 */
export function MemberPicker({
  saved,
  bots,
  people,
  onBots,
  onPeople,
}: {
  /** Who is on the project now: shown even when no page holds them, so they can be taken off. */
  saved?: { bots: readonly ProjectBot[]; people: readonly ProjectPerson[] };
  bots: string[];
  people: string[];
  onBots: (ids: string[]) => void;
  onPeople: (ids: string[]) => void;
}) {
  const { t } = useTranslation(["projects"]);
  const botPages = useCandidatePages("bot", botKey, bots, saved?.bots ?? NO_BOTS);
  const peoplePages = useCandidatePages("person", personKey, people, saved?.people ?? NO_PEOPLE);
  // The full bot rows, for the avatars.
  const identities = useBots(botPages.rows.map((b) => b.id)).byId;
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-1 text-sm font-medium">{t("memberPicker.bots")}</legend>
        {botPages.rows.length ? (
          <ul className="grid gap-1.5">
            {botPages.rows.map((b) => (
              <li key={b.id}>
                <label className={row}>
                  <Checkbox
                    checked={bots.includes(b.id)}
                    onChange={() => onBots(toggle(bots, b.id))}
                  />
                  <BotIdentity bot={identities.get(b.id) ?? b} size={24} />
                </label>
              </li>
            ))}
          </ul>
        ) : botPages.empty ? (
          <p className="text-sm text-muted-foreground">{t("memberPicker.noBots")}</p>
        ) : null}
        <PickerPages label={t("memberPicker.findBot")} {...botPages.pages} />
      </fieldset>
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-1 text-sm font-medium">{t("memberPicker.people")}</legend>
        {peoplePages.rows.length ? (
          <ul className="grid gap-1.5">
            {peoplePages.rows.map((p) => (
              <li key={p.userId}>
                <label className={row}>
                  <Checkbox
                    checked={people.includes(p.userId)}
                    onChange={() => onPeople(toggle(people, p.userId))}
                  />
                  <PersonIdentity person={p} size={24} />
                </label>
              </li>
            ))}
          </ul>
        ) : peoplePages.empty ? (
          <p className="text-sm text-pretty text-muted-foreground">
            <Trans
              t={t}
              i18nKey="memberPicker.noPeople"
              components={{
                teams: (
                  <Link
                    to="/teams"
                    className="underline underline-offset-2 hover:text-foreground"
                  />
                ),
              }}
            />
          </p>
        ) : null}
        <PickerPages label={t("memberPicker.findPerson")} {...peoplePages.pages} />
      </fieldset>
    </div>
  );
}

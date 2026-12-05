import { useState, type ReactNode } from "react";

import { EditorField } from "@/components/editor/editor";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { MemoryLinkTextarea } from "./memory-link-textarea";
import { formText } from "../shared/form-data";
import {
  BOT_ACCESS_KEY,
  TYPE_KEY,
  type Bot,
  type BotAccess,
  type Page,
  type ProjectName,
  type TeamName,
  type MemoryType,
} from "./memory-api";

export function Fields({
  page,
  meta,
  contentLocked,
  bots,
  teams,
  unreadTeams,
  moreTeams,
  projects,
  unreadProjects,
  moreProjects,
  links,
  self,
}: {
  page?: Pick<Page, "title" | "howto" | "content" | "tags"> &
    Partial<Pick<Page, "type" | "score" | "authorBotId" | "teams" | "projects" | "botAccess">>;
  /** The visibility and score fields: not for a suggestion, and not for a shared item (the Share button sets that). */
  meta?: boolean;
  /** A source item: its text is kept unchanged, so the form has no content field. */
  contentLocked?: boolean;
  bots?: Bot[] | undefined;
  teams?: TeamName[] | undefined;
  /** Teams the item already has that are not read yet: sent as they are, so saving does not take them off. */
  unreadTeams?: readonly string[] | undefined;
  /** The end of the teams list, which loads the next page. */
  moreTeams?: ReactNode;
  /** The person's projects: an item of type `project` is read by the bots on the ones ticked. */
  projects?: ProjectName[] | undefined;
  /** Projects the item already has that are not read yet: sent as they are, like `unreadTeams`. */
  unreadProjects?: readonly string[] | undefined;
  /** The end of the projects list, which loads the next page. */
  moreProjects?: ReactNode;
  /** `memory`: typing `[[` in the content offers the memory's items. Without it the content is a plain textarea. */
  links?: "memory" | undefined;
  /** The slug of the item being edited, so it is not offered as a link to itself. */
  self?: string | undefined;
}) {
  const { t } = useTranslation(["memory"]);
  const [type, setType] = useState<MemoryType>(page?.type ?? "owner");
  return (
    <>
      <Input
        title={t("fields.title")}
        name="title"
        required
        maxLength={160}
        defaultValue={page?.title}
        placeholder={t("fields.titlePlaceholder")}
      />
      <Input title={t("fields.howto")} name="howto" maxLength={300} defaultValue={page?.howto} />
      <Input
        title={t("fields.tags")}
        name="tags"
        defaultValue={page?.tags.join(", ")}
        placeholder={t("fields.tagsPlaceholder")}
      />
      {contentLocked ? (
        <p className="text-sm text-muted-foreground">{t("fields.locked")}</p>
      ) : links === "memory" ? (
        <MemoryLinkTextarea title={t("fields.content")} defaultValue={page?.content} self={self} />
      ) : (
        // Plain on purpose: Markdown that links with `[[`, which has its own picker in `MemoryLinkTextarea`.
        <EditorField
          title={t("fields.contentPlain")}
          name="content"
          required
          rows={10}
          maxLength={20000}
          defaultValue={page?.content}
        />
      )}
      {meta && (
        <>
          <Select
            title={t("general.whoCanRead")}
            name="type"
            required={false}
            value={type}
            onChange={(e) => setType(e.target.value as MemoryType)}
            options={(["owner", "teams", "project", "solo"] as const).map((value) => ({
              value,
              label: t(TYPE_KEY[value]),
            }))}
          />
          <Select
            title={t("general.botsCan")}
            name="botAccess"
            required={false}
            // A new item is yours: bots suggest, you accept. The same default the server gives an item a person writes.
            defaultValue={page?.botAccess ?? "suggest"}
            options={(Object.keys(BOT_ACCESS_KEY) as BotAccess[]).map((value) => ({
              value,
              label: t(BOT_ACCESS_KEY[value]),
            }))}
          />
          {type === "solo" && (
            <SearchBotSelect
              label={t("fields.reader")}
              name="authorBotId"
              defaultValue={page?.authorBotId ?? bots?.[0]?.id ?? ""}
            />
          )}
          {type === "teams" && (
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">{t("fields.teams")}</legend>
              {(teams ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">{t("fields.noTeams")}</p>
              )}
              {(teams ?? []).map((team) => (
                <label key={team.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="teams"
                    value={team.id}
                    defaultChecked={page?.teams?.includes(team.id) ?? false}
                  />
                  {team.name}
                </label>
              ))}
              {unreadTeams?.map((id) => (
                <input key={id} type="hidden" name="teams" value={id} />
              ))}
              {moreTeams}
            </fieldset>
          )}
          {type === "project" && (
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">{t("fields.projects")}</legend>
              {(projects ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">{t("fields.noProjects")}</p>
              )}
              {(projects ?? []).map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="projects"
                    value={p.id}
                    defaultChecked={page?.projects?.includes(p.id) ?? false}
                  />
                  {p.name}
                </label>
              ))}
              {unreadProjects?.map((id) => (
                <input key={id} type="hidden" name="projects" value={id} />
              ))}
              {moreProjects}
            </fieldset>
          )}
          <Input
            title={t("fields.score")}
            name="score"
            type="number"
            min={0}
            max={100}
            defaultValue={page?.score ?? 50}
          />
        </>
      )}
    </>
  );
}
/** What a version holds; also what a suggestion sends. */
export const contentFields = (f: FormData) => ({
  title: formText(f, "title").trim(),
  howto: formText(f, "howto").trim(),
  content: formText(f, "content").trim(),
  tags: formText(f, "tags")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean),
});
/** Who reads it, what bots may do with it, and how important it is. A shared item has no type field: it stays shared. */
export const metaFields = (f: FormData) => {
  const type = f.get("type");
  const botAccess = f.get("botAccess");
  const score = Number(f.get("score"));
  return {
    ...(botAccess && { botAccess: String(botAccess) }),
    ...(Number.isInteger(score) && f.get("score") !== null && { score }),
    ...(type && {
      type: String(type),
      teams: f.getAll("teams").map(String),
      projects: f.getAll("projects").map(String),
      ...(f.get("authorBotId") && { authorBotId: formText(f, "authorBotId") }),
    }),
  };
};

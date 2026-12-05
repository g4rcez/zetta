import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { EditorField } from "@/components/editor/editor";
import { Button, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import {
  exportUrl,
  outputStylesApi,
  outputStylesQueries,
  type OutputStyle,
  type StyleScope,
  builtinText,
} from "../output-styles/output-styles-api";
import { Badge, ConfirmButton, Empty, list, listItem, Panel } from "../shared/ui";
import { useLoadError } from "./studio-queries";

const exportLink = "text-xs underline underline-offset-2 hover:text-foreground";

function Download({ href, name }: { href: string; name: string }) {
  const { t } = useTranslation(["studio"]);
  return (
    // No hint: it shows the text Export.
    <a
      href={href}
      download
      className={exportLink}
      aria-label={t("outputStyles.exportFile", { name })}
    >
      {t("outputStyles.export")}
    </a>
  );
}

/** The fields of a style, empty for a new one and filled in for an edit. They are read from the surrounding form. */
function StyleFields({ style }: { style?: OutputStyle }) {
  const { t } = useTranslation(["studio"]);
  return (
    <>
      <Input
        title={t("outputStyles.name")}
        name="name"
        required
        maxLength={60}
        defaultValue={style?.name}
        placeholder={t("outputStyles.namePlaceholder")}
      />
      <Input
        title={t("outputStyles.description")}
        name="description"
        required={false}
        maxLength={280}
        defaultValue={style?.description}
        placeholder={t("outputStyles.descriptionPlaceholder")}
      />
      {/* Plain on purpose: a style is shared with other users, so a mention of one of my bots would mean nothing to them. */}
      <EditorField
        title={t("outputStyles.body")}
        name="body"
        required
        rows={5}
        maxLength={8192}
        defaultValue={style?.body}
        placeholder={t("outputStyles.bodyPlaceholder")}
      />
      <Select
        title={t("outputStyles.scope")}
        required={false}
        name="scope"
        defaultValue={style?.scope ?? "private"}
        options={[
          { value: "private", label: t("outputStyles.onlyMe") },
          { value: "installation", label: t("outputStyles.everyone") },
        ]}
      />
    </>
  );
}

export function OutputStyles({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const qc = useQueryClient();
  const { data, error: loadError } = useQuery(outputStylesQueries.list());
  useLoadError(loadError, onError);
  const [editing, setEditing] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const reload = () => qc.invalidateQueries({ queryKey: outputStylesQueries.list().queryKey });

  const run = async (work: () => Promise<unknown>, done: string) => {
    setError(undefined);
    setStatus(undefined);
    try {
      await work();
      setStatus(done);
    } catch (e) {
      setError(errorMessage(e));
    }
    await reload();
  };
  const draft = (f: FormData) => ({
    name: String(f.get("name") ?? "").trim(),
    description: String(f.get("description") ?? "").trim(),
    body: String(f.get("body") ?? "").trim(),
    scope: String(f.get("scope") ?? "private") as StyleScope,
  });
  const mine = data?.styles.filter((s) => s.mine) ?? [];
  const shared = data?.styles.filter((s) => !s.mine) ?? [];
  return (
    <div className="space-y-6">
      <Panel
        title={t("outputStyles.title")}
        label={t("outputStyles.title")}
        description={t("outputStyles.intro")}
        action={
          <label className="cursor-pointer text-sm underline underline-offset-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
            {t("outputStyles.import")}
            <input
              type="file"
              accept=".md,text/markdown"
              className="sr-only"
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                if (!file) return;
                void run(
                  async () => outputStylesApi.importFile(await file.text()),
                  t("outputStyles.imported"),
                ).finally(() => {
                  input.value = "";
                });
              }}
            />
          </label>
        }
      >
        <p role="status" className="text-xs empty:hidden">
          {status}
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <ul className={list} aria-label={t("outputStyles.builtIns")}>
          {data?.builtins.map((b) => (
            <li
              key={b.key}
              className={`${listItem} flex flex-wrap items-start justify-between gap-2`}
            >
              <div className="min-w-0">
                <p className="font-medium">{builtinText(b).name}</p>
                <p className="text-muted-foreground">{builtinText(b).description}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge>{t("outputStyles.builtIn")}</Badge>
                {b.body && (
                  <Download href={exportUrl({ builtin: b.key })} name={builtinText(b).name} />
                )}
              </div>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel
        title={t("outputStyles.mine")}
        label={t("outputStyles.mine")}
        count={data ? mine.length : undefined}
        description={t("outputStyles.mineDescription")}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            void run(async () => {
              await outputStylesApi.create(draft(new FormData(form)));
              form.reset();
            }, t("form.saved"));
          }}
          className="space-y-2"
        >
          <StyleFields />
          <Button size="sm" type="submit">
            {t("outputStyles.saveStyle")}
          </Button>
        </form>
        {data && mine.length === 0 && <Empty>{t("outputStyles.emptyMine")}</Empty>}
        <ul className={list}>
          {mine.map((s) => (
            <li key={s.id} className={listItem}>
              {editing === s.id ? (
                <form
                  onSubmit={(e: FormEvent<HTMLFormElement>) => {
                    e.preventDefault();
                    const values = draft(new FormData(e.currentTarget));
                    void run(async () => {
                      await outputStylesApi.update(s.id, s.version, values);
                      setEditing(undefined);
                    }, t("outputStyles.updated"));
                  }}
                  className="space-y-2"
                >
                  <StyleFields style={s} />
                  <div className="flex gap-2">
                    <Button size="sm" type="submit">
                      {t("common:save")}
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => setEditing(undefined)}
                    >
                      {t("common:cancel")}
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{s.name}</p>
                    <Badge>
                      {s.scope === "installation"
                        ? t("outputStyles.sharedWithEveryone")
                        : t("outputStyles.onlyMe")}
                    </Badge>
                  </div>
                  {s.description && <p className="text-muted-foreground">{s.description}</p>}
                  <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                    {s.body}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      type="button"
                      onClick={() => setEditing(s.id)}
                    >
                      {t("common:edit")}
                    </Button>
                    <Download href={exportUrl({ id: s.id })} name={s.name} />
                    <ConfirmButton
                      label={t("common:delete")}
                      question={t("outputStyles.deleteQuestion")}
                      confirmLabel={t("outputStyles.deleteConfirm")}
                      variant="destructive"
                      onConfirm={() =>
                        run(() => outputStylesApi.archive(s.id), t("outputStyles.deleted"))
                      }
                    />
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Panel>

      {shared.length > 0 && (
        <Panel
          title={t("outputStyles.shared")}
          label={t("outputStyles.shared")}
          count={shared.length}
          description={t("outputStyles.sharedDescription")}
        >
          <ul className={list}>
            {shared.map((s) => (
              <li
                key={s.id}
                className={`${listItem} flex flex-wrap items-start justify-between gap-2`}
              >
                <div className="min-w-0">
                  <p className="font-medium">{s.name}</p>
                  {s.description && <p className="text-muted-foreground">{s.description}</p>}
                  <p className="text-xs text-muted-foreground">
                    {t("outputStyles.sharedBy", { name: s.ownerName })}
                  </p>
                </div>
                <Download href={exportUrl({ id: s.id })} name={s.name} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

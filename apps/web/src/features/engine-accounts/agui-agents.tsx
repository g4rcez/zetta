import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AGUI_LIMITS } from "@zetta/core/agui";
import { useState, type FormEvent } from "react";
import { Alert } from "@g4rcez/components/alert";

import { AdvancedSection } from "@/components/advanced-section";
import { Button, Checkbox, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { formText } from "../shared/form-data";
import { ConfirmButton, Empty, list, listItem } from "../shared/ui";
import {
  agentLabel,
  aguiApi,
  aguiQueries,
  type AguiAgent,
  type AguiHeaderChange,
} from "./agui-agents-api";

/** The header field of a form is emptied whatever happened: it is never kept in the page. */
const clearHeader = (form: HTMLFormElement) => {
  const header = form.elements.namedItem("header") as HTMLInputElement | null;
  if (header && "value" in header) header.value = "";
};

/**
 * One agent's details, changed in place on the page (bots that run on it keep it). The header is write-only: the field starts empty,
 * a new value replaces the saved one, an empty field keeps it, and "Remove the header" deletes it.
 */
function AguiAgentEdit({
  agent,
  onSaved,
  onCancel,
}: {
  agent: AguiAgent;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [headerMode, setHeaderMode] = useState<"keep" | "remove">("keep");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      f = new FormData(form);
    const value = formText(f, "header").trim();
    const header: AguiHeaderChange =
      headerMode === "remove"
        ? { action: "remove" }
        : value
          ? { action: "replace", value }
          : { action: "keep" };
    setBusy(true);
    setError(undefined);
    try {
      await aguiApi.update(agent.id, {
        name: formText(f, "name").trim(),
        url: formText(f, "url").trim(),
        framework: formText(f, "framework").trim(),
        header,
      });
      onSaved();
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      clearHeader(form);
      setBusy(false);
    }
  }
  return (
    <form
      aria-label={t("agui.editTitle", { name: agent.name })}
      onSubmit={(e) => void save(e)}
      autoComplete="off"
      className="grid w-full gap-3 pt-2 sm:grid-cols-2"
    >
      <Input
        title={t("agui.name")}
        name="name"
        required
        maxLength={AGUI_LIMITS.name}
        defaultValue={agent.name}
      />
      <Input
        title={t("agui.framework")}
        name="framework"
        required={false}
        maxLength={AGUI_LIMITS.framework}
        defaultValue={agent.framework}
      />
      <div className="space-y-1 sm:col-span-2">
        <Input
          title={t("agui.url")}
          name="url"
          type="url"
          required
          maxLength={AGUI_LIMITS.url}
          defaultValue={agent.url}
          spellCheck={false}
        />
        <p className="text-xs text-pretty text-muted-foreground">{t("agui.urlHelp")}</p>
      </div>
      <div className="space-y-1 sm:col-span-2">
        <Input
          title={t("agui.newHeader")}
          name="header"
          type="password"
          required={false}
          disabled={headerMode === "remove"}
          maxLength={AGUI_LIMITS.header}
          autoComplete="new-password"
          spellCheck={false}
        />
        <p className="text-xs text-pretty text-muted-foreground">{t("agui.newHeaderHelp")}</p>
        <Checkbox
          name="removeHeader"
          checked={headerMode === "remove"}
          onChange={(e) => setHeaderMode(e.target.checked ? "remove" : "keep")}
        >
          {t("agui.removeHeader")}
        </Checkbox>
      </div>
      {error && (
        <div className="sm:col-span-2">
          <Alert theme="danger">{error}</Alert>
        </div>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? t("common:saving") : t("agui.saveChanges")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {t("common:cancel")}
        </Button>
      </div>
    </form>
  );
}

/** Studio > Accounts: the person's remote AG-UI agents, which their bots can run on. */
export function AguiAgents() {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const qc = useQueryClient();
  const agents = useQuery(aguiQueries.list());
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** The agent whose form is open (one at a time). */
  const [editing, setEditing] = useState<string>();
  const load = () => qc.invalidateQueries({ queryKey: aguiQueries.list().queryKey });
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      f = new FormData(form);
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      await aguiApi.register({
        name: formText(f, "name").trim(),
        url: formText(f, "url").trim(),
        framework: formText(f, "framework").trim(),
        header: formText(f, "header").trim(),
      });
      form.reset();
      setStatus(t("agui.saved"));
      await load();
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      // The header is never kept in the page, also when the agent was not added.
      clearHeader(form);
      setBusy(false);
    }
  }
  async function remove(a: AguiAgent) {
    setError(undefined);
    setStatus(undefined);
    try {
      await aguiApi.remove(a.id);
      setStatus(t("agui.removed"));
    } catch (x) {
      setError(errorMessage(x));
    }
    await load();
  }
  const items = agents.data ?? [];
  return (
    <section aria-label={t("agui.title")} className="min-w-0 space-y-3">
      <header>
        <h3 className="text-base font-medium">{t("agui.title")}</h3>
        <p className="text-sm text-pretty text-muted-foreground">{t("agui.description")}</p>
      </header>
      <AdvancedSection title={t("agui.add")} defaultOpen={agents.isSuccess && items.length === 0}>
        <form
          onSubmit={(e) => void add(e)}
          autoComplete="off"
          className="grid gap-3 sm:grid-cols-2"
        >
          <Input
            title={t("agui.name")}
            name="name"
            required
            maxLength={AGUI_LIMITS.name}
            placeholder={t("agui.namePlaceholder")}
          />
          <Input
            title={t("agui.framework")}
            name="framework"
            required={false}
            maxLength={AGUI_LIMITS.framework}
            placeholder={t("agui.frameworkPlaceholder")}
          />
          <div className="space-y-1 sm:col-span-2">
            <Input
              title={t("agui.url")}
              name="url"
              type="url"
              required
              maxLength={AGUI_LIMITS.url}
              placeholder={t("agui.urlPlaceholder")}
              spellCheck={false}
            />
            <p className="text-xs text-pretty text-muted-foreground">{t("agui.urlHelp")}</p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Input
              title={t("agui.header")}
              name="header"
              type="password"
              required={false}
              maxLength={AGUI_LIMITS.header}
              autoComplete="new-password"
              spellCheck={false}
            />
            <p className="text-xs text-pretty text-muted-foreground">{t("agui.headerHelp")}</p>
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? t("common:saving") : t("agui.save")}
            </Button>
          </div>
        </form>
      </AdvancedSection>
      {status && <Alert theme="info">{status}</Alert>}
      {error && <Alert theme="danger">{error}</Alert>}
      {agents.isSuccess && items.length === 0 && <Empty>{t("agui.empty")}</Empty>}
      <ul className={list}>
        {items.map((a) => (
          <li
            key={a.id}
            className={`${listItem} flex flex-wrap items-center justify-between gap-2`}
          >
            <span className="min-w-0 break-words">
              <strong>{agentLabel(a)}</strong>{" "}
              <span className="text-xs text-muted-foreground">{a.url}</span>
            </span>
            <span className="flex gap-2">
              {editing !== a.id && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setStatus(undefined);
                    setEditing(a.id);
                  }}
                >
                  {t("agui.edit")}
                </Button>
              )}
              <ConfirmButton
                size="xs"
                label={t("agui.remove")}
                question={t("agui.removeQuestion")}
                confirmLabel={t("agui.remove")}
                onConfirm={() => remove(a)}
              />
            </span>
            {editing === a.id && (
              <AguiAgentEdit
                agent={a}
                onCancel={() => setEditing(undefined)}
                onSaved={() => {
                  setEditing(undefined);
                  setStatus(t("agui.updated"));
                  void load();
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The agent of a bot on the `ag-ui` engine: the person's registered agents. Its value is the bot's `model`. */
export function AguiAgentSelect({
  name,
  value,
  onChange,
  container,
}: {
  name?: string;
  value: string;
  onChange: (id: string) => void;
  container?: string;
}) {
  const { t } = useTranslation(["engineAccounts"]);
  const agents = useQuery(aguiQueries.list());
  const items = agents.data ?? [];
  const options = [
    { value: "", label: items.length ? t("agui.choose") : t("agui.none") },
    ...items.map((a) => ({ value: a.id, label: agentLabel(a) })),
    // A saved agent that was removed stays visible, so the choice is never changed behind the owner's back.
    ...(value && agents.isSuccess && !items.some((a) => a.id === value)
      ? [{ value, label: t("agui.unknown") }]
      : []),
  ];
  return (
    <Select
      title={t("agui.pick")}
      {...(container ? { container } : {})}
      {...(name ? { name } : {})}
      required
      value={value}
      onChange={(e) => onChange(e.target.value)}
      options={options}
    />
  );
}

/** The agent a bot runs on, by name (and framework): what a person reads instead of the agent's id. */
export function AguiAgentName({ id }: { id: string }) {
  const { t } = useTranslation(["engineAccounts"]);
  const agents = useQuery(aguiQueries.list());
  if (!id) return <span className="text-muted-foreground">{t("agui.choose")}</span>;
  const a = agents.data?.find((x) => x.id === id);
  if (a) return <>{agentLabel(a)}</>;
  return agents.isSuccess ? <>{t("agui.unknown")}</> : null;
}

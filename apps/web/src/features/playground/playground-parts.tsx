import { ActionHint } from "@/components/action-hint";
import { Trans, useTranslation } from "@/i18n";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { cn } from "@zetta/ui/lib/utils";
import { useState, type FormEvent } from "react";

import { relativeTime } from "../shared/relative-time";
import { Button, Checkbox, Input, Select } from "@/components/ui";
import { field } from "../shared/ui";
import { showValue, type FieldValue } from "./inputs";
import {
  type InputSpec,
  type InputType,
  type PlaygroundFile,
  type RunSummary,
} from "./playground-api";
import { formatSeconds, StatusBadge } from "./run-output";

/**
 * Every control of the toolbar and the strips is one height (h-8 for the toolbar, h-7 for a tab), so a row never has a taller box next to
 * a shorter one. The component library sets `input, select { font-size: 16px }` outside any layer: only an important utility keeps 14px.
 */
export const control = cn(field, "h-8 w-auto py-0 text-sm!");
/** A tab of a strip: the file tabs and the tabs of the right panel. */
export const tab =
  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-primary/10 aria-pressed:text-primary";

const TYPES = [
  { value: "string", labelKey: "playground:input.text" },
  { value: "number", labelKey: "playground:input.number" },
  { value: "boolean", labelKey: "playground:input.boolean" },
  { value: "json", labelKey: "playground:input.json" },
] as const satisfies readonly { value: InputType; labelKey: string }[];

/** The files of a playground as tabs, over the editor. The owner adds, renames and removes files and chooses the one that runs first. */
export function FileTabs({
  files,
  entry,
  open,
  canEdit,
  onOpen,
  onAdd,
  onRemove,
  onEntry,
  onRename,
}: {
  files: PlaygroundFile[];
  entry: string;
  open: string;
  canEdit: boolean;
  onOpen: (path: string) => void;
  /** Return a sentence when the path is not allowed. */
  onAdd: (path: string) => string | undefined;
  onRemove: (path: string) => void;
  onEntry: (path: string) => void;
  /** Returns a sentence when the new path is not allowed. Imports in other files are not updated. */
  onRename: (from: string, to: string) => string | undefined;
}) {
  const { t } = useTranslation(["playground", "common"]);
  const [adding, setAdding] = useState<string>();
  const [renaming, setRenaming] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const done = (why: string | undefined, close: () => void) => {
    setProblem(why);
    if (!why) close();
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const path = (adding ?? "").trim();
    if (!path) return setAdding(undefined);
    done(onAdd(path), () => setAdding(undefined));
  };
  const rename = (e: FormEvent) => {
    e.preventDefault();
    const to = (renaming ?? "").trim();
    if (!to || to === open) return setRenaming(undefined);
    done(onRename(open, to), () => setRenaming(undefined));
  };
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-1 gap-y-1 border-b px-2 py-1.5">
      <div role="group" aria-label={t("files")} className="flex flex-wrap items-center gap-1">
        {files.map((f) => (
          <span key={f.path} className="inline-flex items-center">
            <button
              type="button"
              aria-pressed={open === f.path}
              onClick={() => onOpen(f.path)}
              className={cn(tab, "font-mono")}
            >
              {f.path}
              {f.path === entry && (
                <span className="text-[10px] uppercase opacity-60">{t("file.entry")}</span>
              )}
            </button>
            {canEdit && f.path !== entry && files.length > 1 && (
              <ActionHint label={t("file.remove", { path: f.path })}>
                <button
                  type="button"
                  aria-label={t("file.remove", { path: f.path })}
                  onClick={() => onRemove(f.path)}
                  className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              </ActionHint>
            )}
          </span>
        ))}
      </div>
      {canEdit && (
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {adding !== undefined ? (
            <form onSubmit={add} className="flex items-center gap-1">
              <Input
                size="min"
                hiddenLabel
                title={t("file.newPath")}
                autoFocus
                // Not translated: an example of a file path.
                placeholder="lib/helpers.ts"
                value={adding}
                onChange={(e) => setAdding(e.target.value)}
                // The component library sets `input { font-size: 16px }` outside any layer, so only an important utility keeps this smaller.
                className="font-mono text-xs!"
                container="w-44"
              />
              <Button type="submit" size="xs" variant="outline">
                {t("file.add")}
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setAdding(undefined)}>
                {t("common:cancel")}
              </Button>
            </form>
          ) : renaming !== undefined ? (
            <form onSubmit={rename} className="flex items-center gap-1">
              <Input
                size="min"
                hiddenLabel
                title={t("file.newName", { path: open })}
                autoFocus
                value={renaming}
                onChange={(e) => setRenaming(e.target.value)}
                className="font-mono text-xs!"
                container="w-44"
              />
              <Button type="submit" size="xs" variant="outline">
                {t("file.rename")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setRenaming(undefined)}
              >
                {t("common:cancel")}
              </Button>
            </form>
          ) : (
            <>
              <Button type="button" size="xs" variant="ghost" onClick={() => setAdding("")}>
                <PlusIcon className="size-3" /> {t("file.addFile")}
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setRenaming(open)}>
                {t("file.renameFile", { path: open })}
              </Button>
              {open !== entry && (
                <Button type="button" size="xs" variant="ghost" onClick={() => onEntry(open)}>
                  {t("file.runFirst", { path: open })}
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {problem && (
        <p role="alert" className="basis-full px-1 text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * The inputs of a playground. Every run gets the values on screen; Save keeps them as the defaults. The owner also declares inputs
 * (a name and a type); a person who only runs a shared playground fills in the values.
 */
export function InputsPanel({
  specs,
  fields,
  canEdit,
  onField,
  onSpecs,
}: {
  specs: InputSpec[];
  fields: Record<string, FieldValue>;
  canEdit: boolean;
  onField: (name: string, value: FieldValue) => void;
  onSpecs: (specs: InputSpec[]) => void;
}) {
  const { t } = useTranslation(["playground"]);
  const [name, setName] = useState("");
  const [type, setType] = useState<InputType>("string");
  const add = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(n) || specs.some((s) => s.name === n)) return;
    onSpecs([...specs, { name: n, type }]);
    setName("");
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="input.intro"
          components={{
            file: <code className="font-mono text-xs" />,
            variable: <code className="font-mono text-xs" />,
          }}
        />
      </p>
      {specs.length === 0 && !canEdit && (
        <p className="text-sm text-muted-foreground">{t("input.none")}</p>
      )}
      <ul className="space-y-2">
        {specs.map((spec) => {
          const value = fields[spec.name] ?? showValue(spec, spec.default);
          return (
            <li key={spec.name} className="flex items-center gap-2">
              {spec.type === "boolean" ? (
                <Checkbox
                  container="min-w-0 flex-1"
                  checked={value === true}
                  onChange={(e) => onField(spec.name, e.target.checked)}
                >
                  <span className="w-28 shrink-0 truncate font-mono text-xs">{spec.name}</span>
                </Checkbox>
              ) : (
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span aria-hidden="true" className="w-28 shrink-0 truncate font-mono text-xs">
                    {spec.name}
                  </span>
                  <Input
                    size="small"
                    hiddenLabel
                    title={spec.name}
                    type={spec.type === "number" ? "number" : "text"}
                    value={String(value)}
                    onChange={(e) => onField(spec.name, e.target.value)}
                    // The component library sets `input { font-size: 16px }` outside any layer, so only an important utility keeps this at 14px.
                    className="text-sm!"
                    container="min-w-0 flex-1"
                  />
                </div>
              )}
              {canEdit && (
                <ActionHint label={t("input.remove", { name: spec.name })}>
                  <button
                    type="button"
                    aria-label={t("input.remove", { name: spec.name })}
                    onClick={() => onSpecs(specs.filter((s) => s.name !== spec.name))}
                    className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </ActionHint>
              )}
            </li>
          );
        })}
      </ul>
      {canEdit && (
        <form onSubmit={add} className="flex flex-wrap items-center gap-2 border-t pt-4">
          <Input
            size="small"
            hiddenLabel
            title={t("input.newName")}
            placeholder={t("input.namePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="font-mono text-sm!"
            container="w-40"
          />
          <Select
            hiddenLabel
            size="small"
            required={false}
            title={t("input.newType")}
            value={type}
            onChange={(e) => setType(e.target.value as InputType)}
            options={TYPES.map((item) => ({ value: item.value, label: t(item.labelKey) }))}
            container="w-auto!"
          />
          <Button size="sm" variant="outline" type="submit">
            {t("input.add")}
          </Button>
        </form>
      )}
    </div>
  );
}

/** The last runs of a playground. The selected one is in the address. */
export function History({
  runs,
  selected,
  onSelect,
}: {
  runs: RunSummary[];
  selected: string | undefined;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation(["playground"]);
  if (runs.length === 0)
    return <p className="text-sm text-muted-foreground">{t("history.empty")}</p>;
  return (
    <ul className="divide-y overflow-hidden rounded-lg border">
      {runs.map((r) => (
        <li key={r.id}>
          <button
            type="button"
            aria-pressed={selected === r.id}
            onClick={() => onSelect(r.id)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent aria-pressed:bg-muted"
          >
            <StatusBadge status={r.status} />
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {r.botId ? t("history.bot") : ""}
              {r.durationMs !== null ? formatSeconds(r.durationMs) : t("history.running")}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {relativeTime(r.startedAt)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

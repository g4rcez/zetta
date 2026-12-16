import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { isSettingKey, type SettingGroup } from "@zetta/core/settings";
import { useState, type FormEvent } from "react";

import { Button, Checkbox, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import {
  settingsApi,
  settingsQueries,
  type SettingItem,
  type SettingSource,
  type SettingValue,
} from "./settings-api";
import {
  SETTING_GROUP_FILTERS,
  filterSettings,
  type SettingsSearch,
  type SettingsShow,
} from "./settings-filters";
import { UpdateCheckSetting } from "./update-check-setting";

type How = "push" | "replace";
type Draft = string | string[];
type Step = "edit" | "confirm";

const SOURCE_KEY = {
  organization: "studio:settings.source.organization",
  installation: "studio:settings.source.installation",
  imported: "studio:settings.source.imported",
  default: "studio:settings.source.default",
} as const satisfies Record<SettingSource, string>;

// The registry's words (@zetta/core/settings) reach the page through the server in English: they are translated here by id, and what this
// page does not know reads as the server sent it.
const isGroup = (group: string): group is SettingGroup =>
  (SETTING_GROUP_FILTERS as readonly string[]).includes(group);
const groupName = (group: string, served?: string) =>
  isGroup(group) ? t(`studio:settingGroup.${group}`) : (served ?? group);
/** A setting with its name and help in the language shown, so the page and its search read the same words. */
const shownSetting = (item: SettingItem): SettingItem =>
  isSettingKey(item.key)
    ? {
        ...item,
        label: t(`studio:registry.${item.key}.label`),
        help: t(`studio:registry.${item.key}.help`),
      }
    : item;
const UNITS = ["runs", "ms", "turns", "bytes", "computers", "steps", "minutes"] as const;
const isUnit = (unit: string): unit is (typeof UNITS)[number] =>
  (UNITS as readonly string[]).includes(unit);
const CHOICE_KEY = {
  auto: "studio:choice.auto",
  on: "studio:choice.on",
  off: "studio:choice.off",
  allowed: "studio:choice.allowed",
  members_choose: "studio:choice.members_choose",
  ask_every_time: "studio:choice.ask_every_time",
  hold: "studio:choice.hold",
} as const;
const choiceName = (value: string) =>
  Object.hasOwn(CHOICE_KEY, value) ? t(CHOICE_KEY[value as keyof typeof CHOICE_KEY]) : value;

const initialDraft = (s: SettingItem): Draft =>
  s.type === "integer" ? String(s.value) : Array.isArray(s.value) ? [...s.value] : String(s.value);
const toValue = (s: SettingItem, d: Draft): SettingValue => (s.type === "integer" ? Number(d) : d);
/** A value of this setting as a person reads it. */
const readable = (v: SettingValue, item: Pick<SettingItem, "type" | "unit">) => {
  if (Array.isArray(v)) return v.length === 0 ? t("studio:settings.none") : v.join(", ");
  if (v === "on") return t("studio:settings.on");
  if (v === "off") return t("studio:settings.off");
  const { unit } = item;
  if (!unit) return item.type === "choice" ? choiceName(String(v)) : String(v);
  return isUnit(unit)
    ? t(`studio:unit.${unit}`, { count: Number(v), value: String(v) })
    : `${v} ${unit}`;
};
const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

type ListProps = {
  item: SettingItem;
  value: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
};
/** The entries of a list setting: tick the allowed names, or edit the entries one by one and add more. */
function ListEditor({ item, value, disabled, onChange }: ListProps) {
  const { t } = useTranslation(["studio"]);
  const [adding, setAdding] = useState("");
  if (item.options)
    return (
      <fieldset className="space-y-1" disabled={disabled}>
        <legend className="sr-only">{item.label}</legend>
        {item.options.map((option) => (
          <Checkbox
            key={option}
            name={`${item.key}:${option}`}
            checked={value.includes(option)}
            onChange={(e) =>
              onChange(
                item.options!.filter((o) => (o === option ? e.target.checked : value.includes(o))),
              )
            }
          >
            {option}
          </Checkbox>
        ))}
      </fieldset>
    );
  const add = () => {
    const entry = adding.trim();
    if (!entry) return;
    onChange([...value, entry]);
    setAdding("");
  };
  return (
    <div className="space-y-2">
      {value.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("settings.noEntries")}</p>
      )}
      {value.map((entry, i) => (
        <div key={i} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Input
              title={t("settings.entry", { number: i + 1 })}
              name={`${item.key}.${i}`}
              autoComplete="off"
              disabled={disabled}
              value={entry}
              onChange={(e) => onChange(value.map((v, j) => (j === i ? e.target.value : v)))}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            {t("settings.removeEntry", { number: i + 1 })}
          </Button>
        </div>
      ))}
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input
            title={t("settings.newEntry")}
            name={`${item.key}.new`}
            autoComplete="off"
            disabled={disabled}
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              add();
            }}
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || !adding.trim()}
          onClick={add}
        >
          {t("settings.addEntry")}
        </Button>
      </div>
    </div>
  );
}

type ControlProps = { item: SettingItem; draft: Draft; disabled: boolean; set: (d: Draft) => void };
/** The control that fits the setting's type. */
function Control({ item, draft, disabled, set }: ControlProps) {
  const { t } = useTranslation(["studio"]);
  switch (item.type) {
    case "switch":
      return (
        <Checkbox
          name={item.key}
          checked={draft === "on"}
          disabled={disabled}
          onChange={(e) => set(e.target.checked ? "on" : "off")}
        >
          {draft === "on" ? t("settings.on") : t("settings.off")}
        </Checkbox>
      );
    case "integer":
      return (
        <div className="space-y-1">
          <Input
            title={
              item.unit
                ? t("settings.valueIn", {
                    unit: isUnit(item.unit) ? t(`unit.name.${item.unit}`) : item.unit,
                  })
                : t("settings.value")
            }
            name={item.key}
            type="number"
            inputMode="numeric"
            autoComplete="off"
            disabled={disabled}
            min={item.min}
            max={item.max}
            value={String(draft)}
            onChange={(e) => set(e.target.value)}
          />
          {item.min !== undefined && item.max !== undefined && (
            <p className="text-xs text-muted-foreground">
              {t("settings.between", { min: item.min, max: item.max })}
            </p>
          )}
        </div>
      );
    case "choice":
      return (
        <Select
          title={t("settings.value")}
          name={item.key}
          required={false}
          disabled={disabled}
          value={String(draft)}
          options={(item.options ?? []).map((o) => ({ value: o, label: choiceName(o) }))}
          onChange={(e) => set(e.target.value)}
        />
      );
    case "list":
      return (
        <ListEditor
          item={item}
          value={Array.isArray(draft) ? draft : []}
          disabled={disabled}
          onChange={set}
        />
      );
    default:
      return (
        <Input
          title={t("settings.value")}
          name={item.key}
          autoComplete="off"
          disabled={disabled}
          maxLength={item.maxLength}
          value={String(draft)}
          onChange={(e) => set(e.target.value)}
        />
      );
  }
}

type RowProps = {
  item: SettingItem;
  busy: boolean;
  error: string | undefined;
  notice: string | undefined;
  onSave: (item: SettingItem, value: SettingValue) => void;
  onReset: (item: SettingItem) => void;
  /** Shown, not changed: the setting is decided for the whole server and the person looking is not the one who decides it. */
  locked: boolean;
};

/** A setting of the whole server, and every security policy, is changed only by the person who set the server up. */
export const rootOnly = (item: Pick<SettingItem, "scope" | "sensitive">) =>
  item.scope === "installation" || item.sensitive;

function SettingRow({ item, busy, error, notice, onSave, onReset, locked }: RowProps) {
  const { t } = useTranslation(["studio", "common"]);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(item));
  const [step, setStep] = useState<Step>("edit");
  const dirty = !sameDraft(draft, initialDraft(item));
  const empty = item.type === "integer" && String(draft).trim() === "";
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!dirty || empty || locked) return;
    // A security policy changes the behaviour for everyone at once: it asks first.
    if (item.sensitive && step === "edit") return setStep("confirm");
    onSave(item, toValue(item, draft));
  }
  return (
    <li className="rounded-lg border p-4">
      <form aria-label={item.label} noValidate className="space-y-3" onSubmit={submit}>
        <div className="space-y-1">
          <h4 className="text-sm font-medium">{item.label}</h4>
          <p className="text-xs text-pretty text-muted-foreground">{item.help}</p>
          {item.sensitive && (
            <p className="text-xs text-pretty font-medium text-[var(--var-color-warn)]">
              {t("settings.sensitive")}
            </p>
          )}
        </div>
        <Control
          item={item}
          draft={draft}
          disabled={busy || locked || step === "confirm"}
          set={(d) => setDraft(d)}
        />
        <p className="text-xs text-muted-foreground">
          {item.source === "default"
            ? t("settings.now", {
                value: readable(item.value, item),
                source: t(SOURCE_KEY[item.source]),
              })
            : t("settings.nowWithDefault", {
                value: readable(item.value, item),
                source: t(SOURCE_KEY[item.source]),
                fallback: readable(item.default, item),
              })}
        </p>
        {step === "confirm" ? (
          <div
            role="alertdialog"
            aria-label={t("settings.confirmRegion", { label: item.label })}
            className="space-y-2"
          >
            <p className="text-sm text-pretty">
              {t("settings.confirm", {
                label: item.label,
                value: readable(toValue(item, draft), item),
              })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => onSave(item, toValue(item, draft))}
              >
                {t("settings.saveForEveryone")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setStep("edit")}>
                {t("common:cancel")}
              </Button>
            </div>
          </div>
        ) : locked ? (
          <p className="text-xs text-pretty text-muted-foreground">{t("settings.locked")}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy || !dirty || empty}>
              {t("common:save")}
            </Button>
            {item.source !== "default" && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onReset(item)}
              >
                {t("settings.reset")}
              </Button>
            )}
          </div>
        )}
        {error && <Alert theme="danger">{error}</Alert>}
        {notice && !error && (
          <p role="status" className="text-xs text-muted-foreground">
            {notice}
          </p>
        )}
      </form>
    </li>
  );
}

type FiltersProps = { search: SettingsSearch; setSearch: (next: SettingsSearch, how: How) => void };
function Filters({ search, setSearch }: FiltersProps) {
  const { t } = useTranslation(["studio"]);
  return (
    <form
      aria-label={t("settings.filters")}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => e.preventDefault()}
    >
      <Select
        title={t("settings.group")}
        name="group"
        required={false}
        value={search.group ?? "all"}
        options={[
          { value: "all", label: t("settings.allGroups") },
          ...SETTING_GROUP_FILTERS.map((g) => ({ value: g, label: groupName(g) })),
        ]}
        onChange={(e) => {
          const { group: _drop, ...rest } = search;
          const v = e.target.value as SettingGroup | "all";
          setSearch(v === "all" ? rest : { ...rest, group: v }, "push");
        }}
      />
      <Select
        title={t("settings.show")}
        name="show"
        required={false}
        value={search.show ?? "all"}
        options={[
          { value: "all", label: t("settings.allSettings") },
          { value: "changed", label: t("settings.onlyChanged") },
        ]}
        onChange={(e) => {
          const { show: _drop, ...rest } = search;
          const v = e.target.value as SettingsShow;
          setSearch(v === "changed" ? { ...rest, show: "changed" } : rest, "push");
        }}
      />
      <Input
        title={t("settings.search")}
        name="q"
        autoComplete="off"
        value={search.q ?? ""}
        placeholder={t("settings.searchPlaceholder")}
        onChange={(e) => {
          const { q: _drop, ...rest } = search;
          setSearch(e.target.value ? { ...rest, q: e.target.value } : rest, "replace");
        }}
      />
    </form>
  );
}

type PageProps = {
  /** Administrators only: anyone else sees a sentence and nothing is asked of the server. */
  admin: boolean;
  /** The person who set the server up. Another administrator changes only what a workspace may have of its own. */
  root: boolean;
  search: SettingsSearch;
  setSearch: (next: SettingsSearch, how: How) => void;
};

/**
 * The server settings of the installation, for administrators: every key of the registry (@zetta/core/settings) grouped, with the value
 * that counts and where it comes from, saved one key at a time. The filters live in the address (`search`).
 */
export function ServerSettingsPage({ admin, root, search, setSearch }: PageProps) {
  const { t } = useTranslation(["studio", "common"]);
  const list = useQuery({ ...settingsQueries.list(), enabled: admin });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ key: string; text: string }>();
  const [updateError, setUpdateError] = useState<string>();
  function run(item: SettingItem, work: () => Promise<unknown>, text: string) {
    setBusy(true);
    setErrors(({ [item.key]: _gone, ...rest }) => rest);
    setNotice(undefined);
    work()
      .then(() => setNotice({ key: item.key, text }))
      .catch((e) => setErrors((all) => ({ ...all, [item.key]: errorMessage(e) })))
      .finally(() => setBusy(false));
  }
  if (!admin) return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  const intro = <p className="text-sm text-pretty text-muted-foreground">{t("settings.intro")}</p>;
  if (list.isPending)
    return (
      <div className="space-y-4">
        {intro}
        <p role="status" className="text-sm text-muted-foreground">
          {t("common:loading")}
        </p>
      </div>
    );
  if (list.isError)
    return (
      <div className="space-y-4">
        {intro}
        <Alert theme="danger">{errorMessage(list.error)}</Alert>
      </div>
    );
  const all = list.data.settings.map(shownSetting);
  const shown = filterSettings(all, search);
  const filtered = Boolean(search.group || search.show || search.q);
  const groups = (Object.keys(list.data.groups) as SettingGroup[]).filter((g) =>
    shown.some((s) => s.group === g),
  );
  return (
    <div className="space-y-6">
      {intro}
      {!root && (
        <p className="text-sm text-pretty text-muted-foreground">{t("settings.workspaceAdmin")}</p>
      )}
      <UpdateCheckSetting onError={setUpdateError} />
      {updateError && <Alert theme="danger">{updateError}</Alert>}
      <Filters search={search} setSearch={setSearch} />
      <p className="text-xs text-muted-foreground" role="status">
        {shown.length === all.length
          ? t("settings.count", { count: all.length })
          : t("settings.countOf", { shown: shown.length, total: all.length })}
      </p>
      {shown.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t("settings.noMatch")}{" "}
          {filtered && (
            <Link to="/studio/$tab" params={{ tab: "settings" }} search={{}} className="underline">
              {t("settings.clearFilters")}
            </Link>
          )}
        </p>
      )}
      {groups.map((g) => (
        <section key={g} aria-label={groupName(g, list.data.groups[g])} className="space-y-3">
          <h3 className="text-sm font-medium">{groupName(g, list.data.groups[g])}</h3>
          <ul className="space-y-3">
            {shown
              .filter((s) => s.group === g)
              .map((s) => (
                <SettingRow
                  key={`${s.key}:${JSON.stringify(s.value)}:${s.source}`}
                  item={s}
                  busy={busy}
                  error={errors[s.key]}
                  notice={notice?.key === s.key ? notice.text : undefined}
                  locked={!root && rootOnly(s)}
                  onSave={(item, value) =>
                    run(item, () => settingsApi.save(item.key, value), t("form.saved"))
                  }
                  onReset={(item) =>
                    run(item, () => settingsApi.reset(item.key), t("settings.wasReset"))
                  }
                />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

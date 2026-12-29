import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import {
  RULE_EFFECTS,
  RULE_FACT_NAMES,
  RULE_FACTS,
  operatorsFor,
  type RuleCondition,
  type RuleDecision,
  type RuleEffect,
  type RuleFact,
  type RuleOperator,
} from "@zetta/core/workspace-rules";
import { useState, type FormEvent } from "react";

import { Button, Checkbox, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { ApiError, errorMessage } from "../chat/chat-client";
import { useBots } from "../chat/use-bots";
import type { WorkspacePerson } from "../bot-sharing/bot-sharing-api";
import { rulesApi, rulesQueries, type RuleBody, type WorkspaceRuleRow } from "./rules-api";
import {
  emptyDraft,
  emptyRow,
  fromCondition,
  toCondition,
  whatIfValue,
  withFact,
  withOp,
  type FormRow,
  type Join,
  type Polarity,
  type RuleDraft,
} from "./rules-form";

type Named = { id: string; name: string };

const choicesOf = (fact: RuleFact): readonly string[] => {
  const spec = RULE_FACTS[fact];
  return spec.type === "choice" ? spec.values : [];
};

/** A value of a fact as a person reads it. Tool names are the block names bots write. */
function valueName(
  fact: RuleFact,
  value: string,
  bots: readonly Named[],
  people: readonly Named[],
) {
  if (fact === "started_by") return t(`workspaceRules:starters.${value}` as never) as string;
  if (fact === "action_kind") return t(`workspaceRules:actionKinds.${value}` as never) as string;
  if (fact === "bot") return bots.find((b) => b.id === value)?.name ?? value;
  if (fact === "person") return people.find((p) => p.id === value)?.name ?? value;
  return value;
}

/** A condition in one line, in the language shown. */
function summary(c: RuleCondition, bots: readonly Named[], people: readonly Named[]): string {
  if ("all" in c)
    return t("workspaceRules:summary.all", {
      parts: c.all.map((x) => summary(x, bots, people)).join("; "),
    });
  if ("any" in c)
    return t("workspaceRules:summary.any", {
      parts: c.any.map((x) => summary(x, bots, people)).join("; "),
    });
  if ("not" in c) {
    const inner = c.not;
    if ("fact" in inner)
      return t("workspaceRules:summary.notLeaf", {
        fact: t(`workspaceRules:facts.${inner.fact}`),
        op: t(`workspaceRules:ops.${inner.op}`),
        value: (Array.isArray(inner.value) ? inner.value : [inner.value])
          .map((v) => valueName(inner.fact, v, bots, people))
          .join(", "),
      });
    return t("workspaceRules:summary.not", { part: summary(inner, bots, people) });
  }
  return t("workspaceRules:summary.leaf", {
    fact: t(`workspaceRules:facts.${c.fact}`),
    op: t(`workspaceRules:ops.${c.op}`),
    value: (Array.isArray(c.value) ? c.value : [c.value])
      .map((v) => valueName(c.fact, v, bots, people))
      .join(", "),
  });
}

type ValueFieldProps = {
  name: string;
  fact: RuleFact;
  op: RuleOperator;
  value: string;
  values: string[];
  bots: readonly Named[];
  people: readonly Named[];
  onValue: (value: string) => void;
  onValues: (values: string[]) => void;
};

/** The value of one comparison: a list to pick from for a choice, a bot or a person; text for the rest. */
function ValueField({
  name,
  fact,
  op,
  value,
  values,
  bots,
  people,
  onValue,
  onValues,
}: ValueFieldProps) {
  const { t } = useTranslation(["workspaceRules"]);
  const spec = RULE_FACTS[fact];
  if (spec.type === "choice" && op === "in")
    return (
      <fieldset className="flex flex-wrap gap-3">
        <legend className="sr-only">{t("editor.value")}</legend>
        {choicesOf(fact).map((v) => (
          <Checkbox
            key={v}
            name={`${name}:${v}`}
            checked={values.includes(v)}
            onChange={(e) =>
              onValues(
                choicesOf(fact).filter((o) => (o === v ? e.target.checked : values.includes(o))),
              )
            }
          >
            {valueName(fact, v, bots, people)}
          </Checkbox>
        ))}
      </fieldset>
    );
  const picks: readonly Named[] | undefined =
    spec.type === "choice"
      ? choicesOf(fact).map((v) => ({ id: v, name: valueName(fact, v, bots, people) }))
      : fact === "bot" && op === "equals"
        ? bots
        : fact === "person" && op === "equals"
          ? people
          : undefined;
  if (picks)
    return (
      <Select
        title={t("editor.value")}
        name={name}
        required={false}
        value={value}
        options={[
          ...(spec.type === "choice"
            ? []
            : [
                { value: "", label: fact === "bot" ? t("editor.pickBot") : t("editor.pickPerson") },
              ]),
          ...picks.map((p) => ({ value: p.id, label: p.name })),
        ]}
        onChange={(e) => onValue(e.target.value)}
      />
    );
  return (
    <Input
      title={op === "in" ? t("editor.valueList") : t("editor.value")}
      name={name}
      autoComplete="off"
      value={value}
      onChange={(e) => onValue(e.target.value)}
    />
  );
}

type ConditionRowProps = {
  row: FormRow;
  index: number;
  removable: boolean;
  bots: readonly Named[];
  people: readonly Named[];
  onChange: (row: FormRow) => void;
  onRemove: () => void;
};

function ConditionRow({
  row,
  index,
  removable,
  bots,
  people,
  onChange,
  onRemove,
}: ConditionRowProps) {
  const { t } = useTranslation(["workspaceRules"]);
  const prefix = `row${index}`;
  return (
    <li className="grid gap-2 rounded-md border border-card-border p-3 @2xl:grid-cols-[1fr_8rem_1fr_1.5fr_auto] @2xl:items-end">
      <Select
        title={t("editor.fact")}
        name={`${prefix}.fact`}
        required={false}
        value={row.fact}
        options={RULE_FACT_NAMES.map((f) => ({ value: f, label: t(`facts.${f}`) }))}
        onChange={(e) => onChange(withFact(row, e.target.value as RuleFact))}
      />
      <Select
        title={t("editor.polarity")}
        name={`${prefix}.polarity`}
        required={false}
        value={row.polarity}
        options={[
          { value: "is", label: t("editor.is") },
          { value: "is_not", label: t("editor.isNot") },
        ]}
        onChange={(e) => onChange({ ...row, polarity: e.target.value as Polarity })}
      />
      <Select
        title={t("editor.operator")}
        name={`${prefix}.op`}
        required={false}
        value={row.op}
        options={operatorsFor(row.fact).map((o) => ({ value: o, label: t(`ops.${o}`) }))}
        onChange={(e) => onChange(withOp(row, e.target.value as RuleOperator))}
      />
      <ValueField
        name={`${prefix}.value`}
        fact={row.fact}
        op={row.op}
        value={row.value}
        values={row.values}
        bots={bots}
        people={people}
        onValue={(value) => onChange({ ...row, value })}
        onValues={(values) => onChange({ ...row, values })}
      />
      {removable && (
        <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
          {t("editor.removeCondition", { number: index + 1 })}
        </Button>
      )}
    </li>
  );
}

const bodyOf = (d: RuleDraft): RuleBody | undefined => {
  const condition = toCondition(d);
  if (!condition || !d.description.trim()) return undefined;
  return { effect: d.effect, description: d.description.trim(), state: d.state, condition };
};

type RuleEditorProps = {
  draft: RuleDraft;
  editing: WorkspaceRuleRow | undefined;
  nested: boolean;
  bots: readonly Named[];
  people: readonly Named[];
  onDraft: (d: RuleDraft) => void;
  onDone: () => void;
};

function RuleEditor({ draft, editing, nested, bots, people, onDraft, onDone }: RuleEditorProps) {
  const { t } = useTranslation(["workspaceRules"]);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = bodyOf(draft);
    if (!body) return setProblem(t("editor.incomplete"));
    setBusy(true);
    setProblem(undefined);
    try {
      if (editing) await rulesApi.update(editing.id, body);
      else await rulesApi.create(body);
      onDone();
    } catch (err) {
      const problems = err instanceof ApiError ? err.details.problems : undefined;
      setProblem(
        Array.isArray(problems) && problems.length
          ? t("editor.invalid", { problems: problems.join("; ") })
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };
  const setRow = (i: number, row: FormRow) =>
    onDraft({ ...draft, rows: draft.rows.map((r, j) => (j === i ? row : r)) });
  return (
    <form
      aria-label={editing ? t("editor.editTitle") : t("editor.newTitle")}
      className="@container space-y-4 rounded-lg border border-card-border p-4"
      onSubmit={submit}
    >
      <h3 className="text-lg">{editing ? t("editor.editTitle") : t("editor.newTitle")}</h3>
      {nested && <Alert theme="warn">{t("nested")}</Alert>}
      <div className="grid gap-3 @lg:grid-cols-[12rem_1fr]">
        <Select
          title={t("editor.effect")}
          name="effect"
          required={false}
          value={draft.effect}
          options={RULE_EFFECTS.map((e) => ({ value: e, label: t(`effects.${e}`) }))}
          onChange={(e) => onDraft({ ...draft, effect: e.target.value as RuleEffect })}
        />
        <Input
          title={t("editor.description")}
          name="description"
          autoComplete="off"
          maxLength={300}
          value={draft.description}
          onChange={(e) => onDraft({ ...draft, description: e.target.value })}
        />
      </div>
      <p className="text-sm text-muted-foreground">{t(`effectHelp.${draft.effect}`)}</p>
      {draft.rows.length > 1 && (
        <Select
          title={t("editor.join")}
          name="join"
          required={false}
          value={draft.join}
          options={[
            { value: "all", label: t("editor.joinAll") },
            { value: "any", label: t("editor.joinAny") },
          ]}
          onChange={(e) => onDraft({ ...draft, join: e.target.value as Join })}
        />
      )}
      <ul className="space-y-2">
        {draft.rows.map((row, i) => (
          <ConditionRow
            key={row.key}
            row={row}
            index={i}
            removable={draft.rows.length > 1}
            bots={bots}
            people={people}
            onChange={(r) => setRow(i, r)}
            onRemove={() => onDraft({ ...draft, rows: draft.rows.filter((_, j) => j !== i) })}
          />
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={draft.rows.length >= 20}
          onClick={() => onDraft({ ...draft, rows: [...draft.rows, emptyRow()] })}
        >
          {t("editor.addCondition")}
        </Button>
        <Button type="submit" loading={busy} disabled={busy}>
          {t("editor.save")}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("editor.cancel")}
        </Button>
      </div>
      {problem && <Alert theme="danger">{problem}</Alert>}
    </form>
  );
}

type RuleItemProps = {
  rule: WorkspaceRuleRow;
  bots: readonly Named[];
  people: readonly Named[];
  onEdit: () => void;
  onError: (message: string) => void;
};

function RuleItem({ rule, bots, people, onEdit, onError }: RuleItemProps) {
  const { t } = useTranslation(["workspaceRules"]);
  const [confirming, setConfirming] = useState(false);
  const run = (work: Promise<unknown>) => void work.catch((e) => onError(errorMessage(e)));
  return (
    <li className="space-y-2 rounded-lg border border-card-border p-4" data-rule={rule.id}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="label-mono">{t(`effects.${rule.effect}`)}</span>
        <span className="font-medium">{rule.description}</span>
        <span className="text-sm text-muted-foreground">{t(`state.${rule.state}`)}</span>
      </div>
      {rule.condition ? (
        <p className="text-sm text-muted-foreground">{summary(rule.condition, bots, people)}</p>
      ) : (
        <Alert theme="danger">{t("unreadable")}</Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onEdit}>
          {t("actions.edit")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            run(rulesApi.setState(rule.id, rule.state === "enabled" ? "disabled" : "enabled"))
          }
        >
          {rule.state === "enabled" ? t("actions.disable") : t("actions.enable")}
        </Button>
        {confirming ? (
          <>
            <span className="text-sm">{t("actions.confirmDelete")}</span>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => run(rulesApi.remove(rule.id))}
            >
              {t("actions.delete")}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              {t("editor.cancel")}
            </Button>
          </>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>
            {t("actions.delete")}
          </Button>
        )}
      </div>
    </li>
  );
}

type FactRow = { key: string; fact: RuleFact; value: string; known: "known" | "unknown" };
let factKeys = 0;
const newFact = (fact: RuleFact = "tool"): FactRow => ({
  key: `fact-${++factKeys}`,
  fact,
  value: choicesOf(fact)[0] ?? "",
  known: "known",
});

type WhatIfFactProps = {
  row: FactRow;
  index: number;
  bots: readonly Named[];
  people: readonly Named[];
  onChange: (row: FactRow) => void;
  onRemove: () => void;
};

function WhatIfFact({ row, index, bots, people, onChange, onRemove }: WhatIfFactProps) {
  const { t } = useTranslation(["workspaceRules"]);
  const prefix = `whatif${index}`;
  return (
    <li className="grid gap-2 @2xl:grid-cols-[1fr_1fr_1.5fr_minmax(9rem,auto)] @2xl:items-end">
      <Select
        title={t("editor.fact")}
        name={`${prefix}.fact`}
        required={false}
        value={row.fact}
        options={RULE_FACT_NAMES.map((f) => ({ value: f, label: t(`facts.${f}`) }))}
        onChange={(e) => onChange({ ...newFact(e.target.value as RuleFact), key: row.key })}
      />
      <Select
        title={t("whatIf.knownLabel")}
        name={`${prefix}.known`}
        required={false}
        value={row.known}
        options={[
          { value: "known", label: t("whatIf.known") },
          { value: "unknown", label: t("whatIf.unknown") },
        ]}
        onChange={(e) => onChange({ ...row, known: e.target.value as FactRow["known"] })}
      />
      {row.known === "known" ? (
        <ValueField
          name={`${prefix}.value`}
          fact={row.fact}
          op={RULE_FACTS[row.fact].type === "text" ? "in" : "equals"}
          value={row.value}
          values={[]}
          bots={bots}
          people={people}
          onValue={(value) => onChange({ ...row, value })}
          onValues={() => {}}
        />
      ) : (
        <span />
      )}
      <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
        {t("whatIf.removeFact", { number: index + 1 })}
      </Button>
    </li>
  );
}

type OutcomeProps = { decision: RuleDecision };

function Outcome({ decision }: OutcomeProps) {
  const { t } = useTranslation(["workspaceRules"]);
  const why =
    decision.outcome === "forbid"
      ? t(`whatIf.reasons.${decision.reason}`, { rule: decision.rule.description })
      : decision.outcome === "ask"
        ? t("whatIf.asks", { rule: decision.rule.description })
        : decision.permittedBy
          ? t("whatIf.permitted", { rule: decision.permittedBy.description })
          : undefined;
  return (
    <div className="space-y-2" aria-live="polite">
      <p className="flex flex-wrap items-baseline gap-2">
        <span className="label-mono">{t("whatIf.outcome")}</span>
        <strong data-outcome={decision.outcome}>{t(`whatIf.outcomes.${decision.outcome}`)}</strong>
      </p>
      {why && <p className="text-sm">{why}</p>}
      <h4 className="label-mono">{t("whatIf.trace")}</h4>
      {decision.trace.length ? (
        <ul className="space-y-1 text-sm">
          {decision.trace.map((r) => (
            <li key={r.id}>
              {t("whatIf.traceLine", {
                effect: t(`effects.${r.effect}`),
                rule: r.description,
                answer: t(`whatIf.answers.${r.answer}`),
              })}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{t("whatIf.noRules")}</p>
      )}
    </div>
  );
}

type WhatIfPanelProps = {
  draft: RuleDraft | undefined;
  draftId: string | undefined;
  bots: readonly Named[];
  people: readonly Named[];
};

/** Describe an action, see the rules' answer. The rule being edited takes part as it would be saved. */
function WhatIfPanel({ draft, draftId, bots, people }: WhatIfPanelProps) {
  const { t } = useTranslation(["workspaceRules"]);
  const [rows, setRows] = useState<FactRow[]>(() => [newFact("tool"), newFact("action_kind")]);
  const [decision, setDecision] = useState<RuleDecision>();
  const [problem, setProblem] = useState<string>();
  const check = async (e: FormEvent) => {
    e.preventDefault();
    const facts: Partial<Record<RuleFact, string | string[]>> = {};
    const unknown: RuleFact[] = [];
    for (const r of rows) {
      if (r.known === "unknown") unknown.push(r.fact);
      else {
        const v = whatIfValue(r.value);
        if (v !== undefined) facts[r.fact] = v;
      }
    }
    const body = draft ? bodyOf(draft) : undefined;
    setProblem(undefined);
    try {
      setDecision(
        await rulesApi.whatIf({
          facts,
          unknown,
          ...(body ? { draft: body } : {}),
          ...(draftId ? { draftId } : {}),
        }),
      );
    } catch (err) {
      setDecision(undefined);
      setProblem(errorMessage(err));
    }
  };
  return (
    <form
      aria-label={t("whatIf.title")}
      className="@container space-y-3 rounded-lg border border-card-border p-4"
      onSubmit={check}
    >
      <h3 className="text-lg">{t("whatIf.title")}</h3>
      <p className="text-sm text-muted-foreground">{t("whatIf.intro")}</p>
      {draft && <p className="text-sm">{t("whatIf.withDraft")}</p>}
      <ul className="space-y-2">
        {rows.map((row, i) => (
          <WhatIfFact
            key={row.key}
            row={row}
            index={i}
            bots={bots}
            people={people}
            onChange={(r) => setRows(rows.map((x, j) => (j === i ? r : x)))}
            onRemove={() => setRows(rows.filter((_, j) => j !== i))}
          />
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setRows([...rows, newFact("web_host")])}
        >
          {t("whatIf.addFact")}
        </Button>
        <Button type="submit">{t("whatIf.check")}</Button>
      </div>
      {problem && <Alert theme="danger">{problem}</Alert>}
      {decision && <Outcome decision={decision} />}
    </form>
  );
}

const draftOf = (rule: WorkspaceRuleRow): { draft: RuleDraft; nested: boolean } => {
  const form = rule.condition ? fromCondition(rule.condition) : undefined;
  return {
    draft: {
      effect: rule.effect,
      description: rule.description,
      state: rule.state,
      ...(form ?? { join: "all", rows: [emptyRow()] }),
    },
    nested: Boolean(rule.condition) && !form,
  };
};

type Editing = { rule: WorkspaceRuleRow | undefined; draft: RuleDraft; nested: boolean };

/** Studio > Rules. A page, not a drawer: an administrator writes and tries rules here. */
export function WorkspaceRulesPage({ admin }: { admin: boolean }) {
  const { t } = useTranslation(["workspaceRules"]);
  const list = useQuery({ ...rulesQueries.list(), enabled: admin });
  const peopleQuery = useQuery({ ...rulesQueries.people(), enabled: admin });
  const reach = useQuery({ ...rulesQueries.reach(), enabled: admin });
  const { bots: botRows } = useBots();
  const bots: Named[] = (botRows ?? []).map((b) => ({ id: b.id, name: b.name }));
  const people: Named[] = (peopleQuery.data ?? []).map((p: WorkspacePerson) => ({
    id: p.userId,
    name: p.name,
  }));
  const [editing, setEditing] = useState<Editing>();
  const [error, setError] = useState<string>();
  if (!admin) return <Alert theme="warn">{t("adminOnly")}</Alert>;
  const rules = list.data ?? [];
  return (
    <div className="space-y-6">
      <p className="text-sm text-pretty text-muted-foreground">{t("intro")}</p>
      {reach.data?.problem && <Alert theme="warn">{t(`unreachable.${reach.data.problem}`)}</Alert>}
      {(error || list.error) && <Alert theme="danger">{error ?? errorMessage(list.error)}</Alert>}
      {!editing && (
        <Button
          type="button"
          onClick={() => setEditing({ rule: undefined, draft: emptyDraft(), nested: false })}
        >
          {t("add")}
        </Button>
      )}
      {editing && (
        <RuleEditor
          key={editing.rule?.id ?? "new"}
          draft={editing.draft}
          editing={editing.rule}
          nested={editing.nested}
          bots={bots}
          people={people}
          onDraft={(draft) => setEditing({ ...editing, draft })}
          onDone={() => setEditing(undefined)}
        />
      )}
      {list.isSuccess && !rules.length && <p className="text-sm">{t("empty")}</p>}
      {rules.length > 0 && (
        <ul aria-label={t("listLabel")} className="space-y-3">
          {rules.map((rule) => (
            <RuleItem
              key={rule.id}
              rule={rule}
              bots={bots}
              people={people}
              onError={setError}
              onEdit={() => setEditing({ rule, ...draftOf(rule) })}
            />
          ))}
        </ul>
      )}
      <WhatIfPanel draft={editing?.draft} draftId={editing?.rule?.id} bots={bots} people={people} />
    </div>
  );
}

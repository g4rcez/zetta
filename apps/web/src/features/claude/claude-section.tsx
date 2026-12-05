import { AdvancedSection } from "@/components/advanced-section";
import { ActionHint } from "@/components/action-hint";
import {
  RobotIcon as BotIcon,
  PencilSimpleIcon,
  PlusIcon,
  SparkleIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { BotSkills } from "../skills/bot-skills";

import { EditorField } from "@/components/editor/editor";
import { Button, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { MentionTextarea } from "../chat/mention";
import { errorMessage, type Bot } from "../chat/chat-client";
import { Badge, ConfirmButton, Empty, list, listItem, Modal } from "../shared/ui";
import {
  claudeApi,
  claudeQueries,
  parseMarkdown,
  toRules,
  type ClaudeAsset,
  type ClaudeAssetInput,
  type ClaudeConfig,
  type ClaudeSettings,
} from "./claude-api";
import { Alert } from "@g4rcez/components/alert";

/**
 * Bot settings > Agent settings. How this one bot runs Claude Code or Hermes: what it may do with code, extra allow/deny rules, an added system
 * prompt, a budget per run, plus the skills and sub-agents installed for it alone. Other bots never see them.
 */
export function ClaudeSection({ bot, notify }: { bot: Bot; notify: (m: string) => void }) {
  const { t } = useTranslation(["claude"]);
  const qc = useQueryClient();
  const settings = useQuery(claudeQueries.settings(bot.id));
  const data = settings.data;
  const error = settings.error ? errorMessage(settings.error) : undefined;
  const reload = () => qc.invalidateQueries({ queryKey: ["claude", bot.id] });

  if (bot.harness !== "claude-code" && bot.harness !== "hermes")
    return <p className="text-xs text-muted-foreground">{t("otherHarness")}</p>;
  return (
    <section aria-label={t("title")} className="space-y-6 text-sm">
      {error && <Alert theme="danger">{error}</Alert>}
      {!data && !error && <Empty>{t("loading")}</Empty>}
      {data && (
        <>
          <PermissionsForm
            key={JSON.stringify(data.config)}
            bot={bot}
            data={data}
            notify={notify}
            onSaved={reload}
          />
          <Assets bot={bot} data={data} onChange={reload} notify={notify} />
          <BotSkills bot={bot} />
        </>
      )}
    </section>
  );
}

function PermissionsForm({
  bot,
  data,
  notify,
  onSaved,
}: {
  bot: Bot;
  data: ClaudeSettings;
  notify: (m: string) => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation(["claude"]);
  const c = data.config;
  const [preset, setPreset] = useState(c.preset);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const hermes = data.harness === "hermes";
  const current = data.options.presets.find((p) => p.id === preset);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    const f = new FormData(e.currentTarget);
    const dollars = String(f.get("budget") ?? "").trim();
    const next: ClaudeConfig = {
      preset,
      // Set under General; carried through so that saving this form does not clear it.
      effort: c.effort,
      allow: toRules(String(f.get("allow") ?? "")),
      deny: toRules(String(f.get("deny") ?? "")),
      appendPrompt: String(f.get("appendPrompt") ?? ""),
      maxBudgetCents: dollars ? Math.round(Number(dollars) * 100) : null,
    };
    try {
      if (next.maxBudgetCents !== null && !(next.maxBudgetCents >= 1))
        throw new Error(t("permissions.budgetError"));
      await claudeApi.save(bot.id, next);
      notify(t("permissions.saved"));
      onSaved();
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => void submit(e)}
      aria-label={t("permissions.label")}
      className="space-y-3"
    >
      <Select
        title={t("permissions.preset")}
        required={false}
        value={preset}
        onChange={(e) => setPreset(e.target.value as ClaudeConfig["preset"])}
        options={data.options.presets.map((p) => ({ value: p.id, label: p.title }))}
      />
      <p className="text-xs text-muted-foreground">
        {current?.description}{" "}
        {!data.container && (preset === "auto" || preset === "full")
          ? t("permissions.hostOnly")
          : ""}
        {!bot.codeAccess ? ` ${t("permissions.codeOff")}` : ""}
      </p>
      {/* Plain on purpose: tool and command patterns, not text for people. A mention picker would only get in the way. */}
      <EditorField
        title={hermes ? t("permissions.allowToolsets") : t("permissions.allow")}
        name="allow"
        defaultValue={c.allow.join("\n")}
        rows={3}
        // Not translated: toolset names and permission rules are code.
        placeholder={hermes ? "vision\nbrowser" : "WebFetch\nBash(npm test:*)"}
      />
      <p className="-mt-2 text-xs text-muted-foreground">
        {t("permissions.onePerLine")}{" "}
        {hermes
          ? data.container
            ? t("permissions.toolsetsInContainer")
            : t("permissions.toolsetsOnHost")
          : data.container
            ? t("permissions.rulesInContainer")
            : t("permissions.rulesOnHost")}
      </p>
      {/* Plain on purpose: tool and command patterns (see above). */}
      <EditorField
        title={hermes ? t("permissions.denyToolsets") : t("permissions.deny")}
        name="deny"
        defaultValue={c.deny.join("\n")}
        rows={3}
        // Not translated: toolset names and permission rules are code.
        placeholder={hermes ? "web\nterminal" : "Bash(rm:*)\nWebFetch"}
      />
      <p className="-mt-2 text-xs text-muted-foreground">{t("permissions.denyNote")}</p>
      <MentionTextarea
        title={hermes ? t("permissions.extraHermes") : t("permissions.extraClaude")}
        name="appendPrompt"
        defaultValue={c.appendPrompt}
        rows={4}
        maxLength={data.options.limits.prompt}
      />
      <p className="text-xs text-muted-foreground">{t("permissions.thinking")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {hermes ? (
          <input
            type="hidden"
            name="budget"
            value={c.maxBudgetCents ? (c.maxBudgetCents / 100).toFixed(2) : ""}
          />
        ) : (
          <Input
            title={t("permissions.budget")}
            name="budget"
            inputMode="decimal"
            defaultValue={c.maxBudgetCents ? (c.maxBudgetCents / 100).toFixed(2) : ""}
            placeholder={t("permissions.noLimit")}
          />
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" size="sm" loading={busy} disabled={busy}>
        {t("permissions.save")}
      </Button>
    </form>
  );
}

function Assets({
  bot,
  data,
  onChange,
  notify,
}: {
  bot: Bot;
  data: ClaudeSettings;
  onChange: () => Promise<void>;
  notify: (m: string) => void;
}) {
  const { t } = useTranslation(["claude", "common"]);
  const [editing, setEditing] = useState<{ kind: "skill" | "agent"; asset?: ClaudeAsset }>();
  const [error, setError] = useState<string>();
  async function act(work: () => Promise<unknown>, done?: string) {
    setError(undefined);
    try {
      await work();
      if (done) notify(done);
      await onChange();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const toggle = (a: ClaudeAsset) =>
    act(() => claudeApi.updateAsset(bot.id, a.id, { ...a, enabled: !a.enabled }));
  return (
    <div className="space-y-4">
      {error && <Alert theme="danger">{error}</Alert>}
      {data.harness === "hermes" && (
        <p className="text-xs text-muted-foreground">{t("assets.hermes")}</p>
      )}
      {(["skill", "agent"] as const)
        .filter((kind) => kind === "skill" || data.harness !== "hermes")
        .map((kind) => {
          const rows = data.assets.filter((a) => a.kind === kind);
          const Icon = kind === "skill" ? SparkleIcon : BotIcon;
          return (
            <div key={kind} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-medium">
                  {kind === "skill"
                    ? t("assets.skillsFor", { name: bot.name })
                    : t("assets.agentsFor", { name: bot.name })}
                </h4>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => setEditing({ kind })}
                >
                  <PlusIcon aria-hidden className="size-3.5" />{" "}
                  {kind === "skill" ? t("assets.addSkill") : t("assets.addAgent")}
                </Button>
              </div>
              {rows.length === 0 ? (
                <Empty>{kind === "skill" ? t("assets.noSkills") : t("assets.noAgents")}</Empty>
              ) : (
                <ul className={list}>
                  {rows.map((a) => (
                    <li key={a.id} className={`${listItem} flex items-start gap-3`}>
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium">{a.name}</span>
                          {!a.enabled && <Badge>{t("assets.off")}</Badge>}
                          {a.model && a.model !== "inherit" && <Badge tone="info">{a.model}</Badge>}
                        </span>
                        <span className="line-clamp-2 block text-xs text-muted-foreground">
                          {a.description}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                        <input
                          type="checkbox"
                          className="mr-1 size-4 accent-[var(--primary)]"
                          aria-label={t("assets.isOn", { name: a.name })}
                          checked={a.enabled}
                          onChange={() => void toggle(a)}
                        />
                        <ActionHint label={t("assets.edit", { name: a.name })}>
                          <Button
                            size="xs"
                            variant="outline"
                            type="button"
                            aria-label={t("assets.edit", { name: a.name })}
                            onClick={() => setEditing({ kind, asset: a })}
                          >
                            <PencilSimpleIcon aria-hidden className="size-3" />
                          </Button>
                        </ActionHint>
                        <ConfirmButton
                          size="xs"
                          label={t("common:remove")}
                          question={t("assets.removeQuestion", { name: a.name })}
                          confirmLabel={t("common:remove")}
                          variant="destructive"
                          onConfirm={() =>
                            act(
                              () => claudeApi.removeAsset(bot.id, a.id),
                              t("assets.removed", { name: a.name }),
                            )
                          }
                        />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      <p className="text-xs text-muted-foreground">
        <TrashIcon aria-hidden className="mr-1 inline size-3" />
        {t("assets.limit", { limit: data.options.limits.assetsPerKind })}
      </p>
      {editing && (
        <AssetDialog
          bot={bot}
          data={data}
          kind={editing.kind}
          asset={editing.asset}
          onClose={() => setEditing(undefined)}
          onSaved={async () => {
            notify(editing.kind === "skill" ? t("assets.skillSaved") : t("assets.agentSaved"));
            await onChange();
          }}
        />
      )}
    </div>
  );
}

function AssetDialog({
  bot,
  data,
  kind,
  asset,
  onClose,
  onSaved,
}: {
  bot: Bot;
  data: ClaudeSettings;
  kind: "skill" | "agent";
  asset?: ClaudeAsset | undefined;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation(["claude", "common"]);
  const [v, setV] = useState({
    name: asset?.name ?? "",
    description: asset?.description ?? "",
    body: asset?.body ?? "",
    tools: (asset?.tools ?? []).join(", "),
    model: asset?.model ?? "inherit",
  });
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV((p) => ({ ...p, [k]: e.target.value }));
  const setText = (k: keyof typeof v) => (text: string) => setV((p) => ({ ...p, [k]: text }));
  function fill() {
    const p = parseMarkdown(paste);
    setV((cur) => ({
      name: p.name ?? cur.name,
      description: p.description ?? cur.description,
      body: p.body || cur.body,
      tools: p.tools ? p.tools.join(", ") : cur.tools,
      model: p.model && data.options.models.includes(p.model) ? p.model : cur.model,
    }));
    setPaste("");
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    const input: ClaudeAssetInput = {
      kind,
      name: v.name.trim(),
      description: v.description.trim(),
      body: v.body,
      tools:
        kind === "agent"
          ? v.tools
              .split(",")
              .map((tool) => tool.trim())
              .filter(Boolean)
          : [],
      model: kind === "agent" ? v.model : null,
      enabled: asset?.enabled ?? true,
    };
    try {
      await (asset
        ? claudeApi.updateAsset(bot.id, asset.id, input)
        : claudeApi.addAsset(bot.id, input));
      await onSaved();
      onClose();
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  const skill = kind === "skill";
  const label = asset
    ? skill
      ? t("dialog.editSkill")
      : t("dialog.editAgent")
    : skill
      ? t("dialog.addSkill")
      : t("dialog.addAgent");
  const title = asset
    ? skill
      ? t("dialog.editSkillFor", { name: bot.name })
      : t("dialog.editAgentFor", { name: bot.name })
    : skill
      ? t("dialog.addSkillFor", { name: bot.name })
      : t("dialog.addAgentFor", { name: bot.name });
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3" aria-label={label}>
        {!asset && (
          <AdvancedSection
            title={kind === "skill" ? t("dialog.importSkill") : t("dialog.importAgent")}
            defaultOpen={false}
          >
            <div className="space-y-2">
              {/* Plain on purpose: a pasted file for another tool, where `@` has its own meaning. */}
              <EditorField title={t("dialog.paste")} value={paste} onChange={setPaste} rows={5} />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!paste.trim()}
                onClick={fill}
              >
                {t("dialog.fill")}
              </Button>
              <p className="text-xs text-muted-foreground">
                {kind === "agent" ? t("dialog.keptAgent") : t("dialog.keptSkill")}
              </p>
            </div>
          </AdvancedSection>
        )}
        <Input
          title={t("dialog.name")}
          value={v.name}
          onChange={set("name")}
          // Not translated: example file names of a skill or an agent.
          placeholder={kind === "skill" ? "release-notes" : "code-reviewer"}
          disabled={Boolean(asset)}
          autoComplete="off"
        />
        {/* Plain on purpose: this is written into a SKILL.md or agent file for Claude Code, where `@` means a file reference, not a bot. */}
        <EditorField
          title={kind === "skill" ? t("dialog.whenSkill") : t("dialog.whenAgent")}
          value={v.description}
          onChange={setText("description")}
          rows={2}
          maxLength={data.options.limits.description}
        />
        {/* Plain on purpose: the body of a SKILL.md or agent file (see above). */}
        <EditorField
          title={t("dialog.instructions")}
          value={v.body}
          onChange={setText("body")}
          rows={6}
          maxLength={data.options.limits.body}
        />
        {kind === "agent" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              title={t("dialog.tools")}
              value={v.tools}
              onChange={set("tools")}
              placeholder={t("dialog.toolsPlaceholder")}
            />
            <Select
              title={t("dialog.model")}
              required={false}
              value={v.model}
              onChange={set("model")}
              options={data.options.models.map((m) => ({ value: m, label: m }))}
            />
          </div>
        )}
        {error && <Alert theme="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t("common:cancel")}
          </Button>
          <Button
            type="submit"
            size="sm"
            loading={busy}
            disabled={busy || !v.name.trim() || !v.description.trim() || !v.body.trim()}
          >
            {asset ? t("common:save") : t("dialog.install")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

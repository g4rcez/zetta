// What the onboarding chat cannot take as a message, each as a card under the question that asks for it: a key or a password (a
// masked field, never a line of the conversation), a picture to pick, an engine's model. They look like the cards a bot opens in a chat
// for the same reason (chat/form-card.tsx).
import { EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { thinkingFor } from "@zetta/harness/models";
import { useState, type ReactNode } from "react";

import { ActionHint } from "@/components/action-hint";
import type { AvatarValue } from "@/components/bot-avatar";
import { Button, Input, Select } from "@/components/ui";

import { BotAvatarPicker } from "../chat/bot-avatar-picker";
import { modelOptions } from "../chat/bot-presets";
import { ENGINE_DEFAULT, thinkingOptions } from "../engine-accounts/thinking";
import { KEY_HELP_TEXT } from "./chat-flow";

/** A card in the conversation, as the chat's form card draws one. */
export function OnboardingCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="my-1 max-w-xl space-y-3 rounded-lg border bg-card p-3 text-sm"
    >
      <header className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 font-medium">{title}</h3>
      </header>
      {children}
    </section>
  );
}

export function KeyCard({
  initial,
  busy,
  onSubmit,
}: {
  /** The key the page was opened with (the desktop app passes it), already in the field. */
  initial: string;
  busy: "idle" | "busy";
  onSubmit: (key: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [shown, setShown] = useState<"hidden" | "shown">("hidden");
  const label = shown === "shown" ? "Hide key" : "Show key";
  return (
    <OnboardingCard title="Setup key">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim() && busy === "idle") onSubmit(value);
        }}
      >
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Input
              title="Setup key"
              name="connection-key"
              type={shown === "shown" ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              required
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <ActionHint label={label}>
            <Button
              type="button"
              variant="outline"
              aria-label={label}
              aria-pressed={shown === "shown"}
              onClick={() => setShown((s) => (s === "shown" ? "hidden" : "shown"))}
            >
              {shown === "shown" ? <EyeSlashIcon /> : <EyeIcon />}
            </Button>
          </ActionHint>
        </div>
        <p className="text-xs text-pretty text-muted-foreground">{KEY_HELP_TEXT}</p>
        <Button type="submit" size="sm" disabled={busy === "busy" || !value.trim()}>
          {busy === "busy" ? "Checking…" : "Send the key"}
        </Button>
      </form>
    </OnboardingCard>
  );
}

export function PasswordCard({
  email,
  busy,
  onSubmit,
}: {
  /** The sign-in name the password belongs to, for a password manager. */
  email: string;
  busy: "idle" | "busy";
  /** The password, once it is long enough and typed twice the same. */
  onSubmit: (password: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  return (
    <OnboardingCard title="Your password">
      <form
        className="space-y-3"
        // The card says what is wrong under the field; the browser's own bubble would say it a second way.
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (busy === "busy") return;
          const found = {
            ...(password.length < 8 ? { password: "At least 8 characters" } : {}),
            ...(password !== confirm ? { confirm: "The two passwords are different" } : {}),
          };
          setErrors(found);
          if (!found.password && !found.confirm) onSubmit(password);
        }}
      >
        <input
          type="email"
          name="username"
          autoComplete="username"
          value={email}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            title="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            autoFocus
            value={password}
            error={errors.password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Input
            title="Confirm password"
            name="confirm"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            error={errors.confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
        <Button type="submit" size="sm" disabled={busy === "busy"}>
          {busy === "busy" ? "Creating…" : "Create my account"}
        </Button>
      </form>
    </OnboardingCard>
  );
}

/** A card that waits for one press: the picture, the engine's sign-in, the plugins. */
export function ActionCard({
  title,
  action,
  busy = "idle",
  onAction,
  children,
}: {
  title: string;
  /** The button that answers the question. */
  action: string;
  busy?: "idle" | "busy";
  onAction: () => void;
  children: ReactNode;
}) {
  return (
    <OnboardingCard title={title}>
      {children}
      <Button type="button" size="sm" disabled={busy === "busy"} onClick={onAction}>
        {action}
      </Button>
    </OnboardingCard>
  );
}

export function PictureField({
  value,
  onChange,
}: {
  value: AvatarValue | null;
  onChange: (value: AvatarValue | null) => void;
}) {
  return <BotAvatarPicker botId="new-bot" kind="chief" value={value} onChange={onChange} />;
}

export function ModelFields({
  harness,
  model,
  setModel,
  effort,
  setEffort,
}: {
  harness: string;
  model: string;
  setModel: (model: string) => void;
  /** The thinking level; empty is the engine's default. */
  effort: string;
  setEffort: (effort: string) => void;
}) {
  const levels = thinkingOptions(harness);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          title="Model"
          required={false}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          options={modelOptions(harness, model)}
        />
        {levels.length > 0 && (
          <Select
            title="Thinking level"
            required={false}
            value={thinkingFor(harness, effort) ?? ENGINE_DEFAULT}
            onChange={(e) => setEffort(e.target.value)}
            options={levels}
          />
        )}
      </div>
      {levels.length > 0 && (
        <p className="text-xs text-pretty text-muted-foreground">
          Higher levels think longer and cost more. Leave the engine's default if you are unsure.
        </p>
      )}
    </>
  );
}

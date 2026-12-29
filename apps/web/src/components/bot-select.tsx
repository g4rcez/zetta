import { useMemo, useState } from "react";

import { BotAvatar, type AvatarValue } from "@/components/bot-avatar";
import { BotIdentity } from "@/components/bot-identity";
import { Autocomplete } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";

/** The part of a bot the picker needs. The full `Bot` of the chat client fits. */
export type BotSelectBot = {
  id: string;
  name: string;
  avatar?: AvatarValue | null;
  kind?: "chief" | "specialist";
  role?: string;
  description?: string;
};

/** One option of the list: the bot's avatar, its name and, under it, what it is for. */
function BotOption({ bot }: { bot: BotSelectBot }) {
  // So the role is drawn again when the language changes.
  useTranslation(["shell"]);
  return <BotIdentity bot={bot} size={24} sub={shownBotRole(bot)} />;
}

/**
 * Picks ONE of the person's bots. Every option is drawn with `BotIdentity` and its role (`botRole`), never as a plain name, so two bots
 * with similar names can be told apart. Built on the library `Autocomplete` (type to search by name).
 *
 * In a `<form>` it works like the library `Select`: the `Autocomplete` writes the chosen bot id to a hidden input called `name`, so
 * `new FormData(form).get(name)` is the id (an empty string when nothing is chosen), and `required` blocks the submit until one is.
 * Use it controlled (`value` + `onChange`) or uncontrolled (`defaultValue`, read the form on submit).
 */
export type BotSelectProps = {
  bots: readonly BotSelectBot[];
  /** The chosen bot id; "" is none. Leave it out to let the form hold the value (`defaultValue`). */
  value?: string;
  defaultValue?: string;
  onChange?: (botId: string) => void;
  label: string;
  name?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  /** What the person types, for a list the server searches (`bots` is then one page of it). Empty again when the box is reopened. */
  onSearch?: (q: string) => void;
};

export function BotSelect({
  bots,
  value,
  defaultValue,
  onChange,
  label,
  name,
  placeholder,
  disabled,
  required = false,
  onSearch,
}: BotSelectProps) {
  const { t } = useTranslation(["shell"]);
  const [own, setOwn] = useState(defaultValue ?? "");
  const current = value ?? own;
  // Stable references: the Autocomplete re-reads its options on every change of this list.
  const options = useMemo(
    () =>
      bots.map((bot) => ({
        value: bot.id,
        label: bot.name,
        Render: () => <BotOption bot={bot} />,
      })),
    [bots],
  );
  const chosen = bots.find((b) => b.id === current);
  const pick = (id: string) => {
    setOwn(id);
    onChange?.(id);
  };
  return (
    // The library reports a choice through `onChange`, but a clear (the x button) only fires a bubbling `input` event on its hidden field.
    // A real box, not `contents`: the parent's `space-y-*` puts its margin on this element.
    <div
      className="w-full min-w-0"
      onInput={(e) => {
        const field = e.target as HTMLInputElement;
        if (field.type === "hidden") pick(field.value);
        else onSearch?.(field.value);
      }}
      // Only the box itself: a press on an option moves focus too, and must not change the options under the pointer.
      onFocus={(e) => {
        if ((e.target as Element).getAttribute("role") === "combobox") onSearch?.("");
      }}
    >
      <Autocomplete
        title={label}
        name={name}
        placeholder={placeholder ?? t("botSelect.placeholder")}
        emptyMessage={t("botSelect.empty")}
        required={required}
        disabled={disabled}
        left={chosen ? <BotAvatar bot={chosen} size={20} /> : undefined}
        options={options}
        // Always controlled here: the library warns when it gets a `defaultValue` as well as its own value.
        value={current}
        onChange={(e) => pick(e.target.value)}
      />
    </div>
  );
}

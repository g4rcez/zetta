import type { ReactNode } from "react";

import { Switch } from "@g4rcez/components/switch";
import { useTranslation } from "@/i18n";

type ToggleCardProps = {
  /** Icon or avatar shown at the start of the card. */
  leading: ReactNode;
  title: string;
  description?: string;
  /** Small muted line under the description (kind, visibility, model...). */
  detail?: string;
  checked: boolean;
  disabled?: boolean;
  /** Accessible name of the checkbox, since the card's text is not a plain label. */
  label: string;
  onChange: (checked: boolean) => void;
};

/** One selectable row (plugin, MCP server or bot): leading visual, name, Enabled/Off badge, description and a checkbox. Highlights when on. */
export function ToggleCard({
  leading,
  title,
  description,
  detail,
  checked,
  disabled = false,
  label,
  onChange,
}: ToggleCardProps) {
  const { t } = useTranslation(["plugins"]);
  return (
    // The whole card is a target for the pointer; the switch inside is the control for the keyboard and for assistive technology.
    <div
      onClick={(e) => {
        if (disabled || (e.target as Element).closest("[data-toggle-switch]")) return;
        onChange(!checked);
      }}
      className={`flex items-center gap-3 rounded-lg border p-3 transition-colors ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-muted/50"} ${checked ? "border-primary/40 bg-primary/5" : "bg-card"}`}
    >
      <span className="flex size-10 shrink-0 items-center justify-center text-muted-foreground">
        {leading}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate font-medium">{title}</span>
          <span
            className={`rounded px-1.5 py-0.5 text-xs ${checked ? "bg-muted text-foreground" : "bg-muted text-muted-foreground"}`}
          >
            {checked ? t("card.enabled") : t("card.off")}
          </span>
        </span>
        {description && (
          <span className="line-clamp-2 block text-xs text-muted-foreground">{description}</span>
        )}
        {detail && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{detail}</span>
        )}
      </span>
      <span data-toggle-switch="" className="shrink-0">
        <Switch
          size="small"
          aria-label={label}
          checked={checked}
          disabled={disabled}
          onCheck={onChange}
        />
      </span>
    </div>
  );
}

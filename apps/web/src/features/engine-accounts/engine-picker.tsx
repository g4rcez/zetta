import { EngineLogo } from "@/components/engine-logo";

import type { EngineChoice } from "./engine-choices";

/** One engine to pick, with its mark. A native radio, so a form reads it and the arrow keys move between them. */
function EngineTile({
  name,
  choice,
  checked,
  onPick,
}: {
  name: string;
  choice: EngineChoice;
  checked: boolean;
  onPick: (value: string) => void;
}) {
  const mark = choice.mark ?? choice.value;
  return (
    <label
      className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring ${checked ? "border-primary bg-primary/[0.06] text-foreground" : "text-muted-foreground hover:border-foreground/25 hover:text-foreground"}`}
    >
      <input
        type="radio"
        name={name}
        value={choice.value}
        checked={checked}
        onChange={() => onPick(choice.value)}
        className="sr-only"
      />
      {mark && <EngineLogo harness={mark} size={18} />}
      <span>{choice.label}</span>
      {choice.note && <span className="text-xs text-muted-foreground">{choice.note}</span>}
    </label>
  );
}

export function EnginePicker({
  title,
  name,
  value,
  choices,
  onPick,
  className,
}: {
  title: string;
  name: string;
  value: string;
  choices: readonly EngineChoice[];
  onPick: (value: string) => void;
  className?: string;
}) {
  return (
    <fieldset className={className}>
      <legend className="mb-1.5 text-sm font-medium">{title}</legend>
      <div className="flex flex-wrap gap-2">
        {choices.map((choice) => (
          <EngineTile
            key={choice.value}
            name={name}
            choice={choice}
            checked={choice.value === value}
            onPick={onPick}
          />
        ))}
      </div>
    </fieldset>
  );
}

import { ActionHint } from "@/components/action-hint";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui";
import {
  AVATAR_CHARACTERS,
  AVATAR_SHAPES,
  AVATAR_SWATCHES,
  BotAvatar,
  characterOf,
  type AvatarValue,
} from "@/components/bot-avatar";
import { t as translate, useTranslation } from "@/i18n";

const SIZE = 128;

/** The package names its shapes, characters and color parts in English. These are the translations, by the package's ids. */
const PRESET_KEYS = {
  arrow: "shell:avatar.preset.arrow",
  blob: "shell:avatar.preset.blob",
  circle: "shell:avatar.preset.circle",
  square: "shell:avatar.preset.square",
  pill: "shell:avatar.preset.pill",
  drop: "shell:avatar.preset.drop",
  bell: "shell:avatar.preset.bell",
  hexagon: "shell:avatar.preset.hexagon",
  diamond: "shell:avatar.preset.diamond",
  star: "shell:avatar.preset.star",
  triangle: "shell:avatar.preset.triangle",
  pentagon: "shell:avatar.preset.pentagon",
  octagon: "shell:avatar.preset.octagon",
  cross: "shell:avatar.preset.cross",
  arch: "shell:avatar.preset.arch",
  parallelogram: "shell:avatar.preset.parallelogram",
  kite: "shell:avatar.preset.kite",
  burst: "shell:avatar.preset.burst",
  orbit: "shell:avatar.preset.orbit",
  mouse: "shell:avatar.preset.mouse",
  robot: "shell:avatar.preset.robot",
  cat: "shell:avatar.preset.cat",
  owl: "shell:avatar.preset.owl",
  spark: "shell:avatar.preset.spark",
  ghost: "shell:avatar.preset.ghost",
  rocket: "shell:avatar.preset.rocket",
  frog: "shell:avatar.preset.frog",
} as const;
/** A color part has no id in the package: its English name is it. */
const PART_KEYS = {
  Background: "shell:avatar.part.background",
  Planet: "shell:avatar.part.planet",
  Slash: "shell:avatar.part.slash",
  Fur: "shell:avatar.part.fur",
  "Ears & nose": "shell:avatar.part.earsNose",
  Casing: "shell:avatar.part.casing",
  "Eyes & antenna": "shell:avatar.part.eyesAntenna",
  Muzzle: "shell:avatar.part.muzzle",
  Feathers: "shell:avatar.part.feathers",
  "Beak & pupils": "shell:avatar.part.beakPupils",
  "Big star": "shell:avatar.part.bigStar",
  "Small star": "shell:avatar.part.smallStar",
  Body: "shell:avatar.part.body",
  Cheeks: "shell:avatar.part.cheeks",
  Hull: "shell:avatar.part.hull",
  "Fins & flame": "shell:avatar.part.finsFlame",
  Skin: "shell:avatar.part.skin",
} as const;

/** The name to show for a shape or character; one this screen does not know shows the package's name. */
const presetName = (preset: { id: string; label: string }) =>
  Object.hasOwn(PRESET_KEYS, preset.id)
    ? translate(PRESET_KEYS[preset.id as keyof typeof PRESET_KEYS])
    : preset.label;
const partName = (part: string) =>
  Object.hasOwn(PART_KEYS, part) ? translate(PART_KEYS[part as keyof typeof PART_KEYS]) : part;

/** Crops to a centered square and downsizes so the stored data URL stays small. */
async function toDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const side = Math.min(bitmap.width, bitmap.height);
  canvas
    .getContext("2d")!
    .drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      SIZE,
      SIZE,
    );
  return canvas.toDataURL("image/webp", 0.85);
}

/**
 * Preset gallery + per-preset color pickers + image upload. Controlled: the parent decides when to save.
 * `id` seeds the generated preview shapes and names the upload input. `none` is the "no picture" choice: what it is called and how
 * it looks (default: the bot's generated picture).
 */
export function AvatarPicker({
  id,
  kind,
  value,
  onChange,
  none,
}: {
  id: string;
  kind?: "chief" | "specialist";
  value: AvatarValue | null | undefined;
  onChange: (v: AvatarValue | null) => void;
  none?: { label: string; title?: string; preview?: ReactNode };
}) {
  const { t } = useTranslation(["shell", "common"]);
  const [error, setError] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  const character = value?.kind === "preset" ? characterOf(value.preset) : undefined;
  const color =
    value?.kind === "preset" ? (value.colors[0] ?? AVATAR_SWATCHES[0]!) : AVATAR_SWATCHES[0]!;
  const custom = !AVATAR_SWATCHES.includes(color);
  const bot = (avatar: AvatarValue | null) => ({ id, avatar, kind });

  async function upload(f: File | undefined) {
    if (!f) return;
    setError(undefined);
    if (!f.type.startsWith("image/")) return setError(t("avatar.notImage"));
    try {
      onChange({ kind: "image", src: await toDataUrl(f) });
    } catch {
      setError(t("avatar.readError"));
    }
    if (file.current) file.current.value = "";
  }
  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">{t("avatar.picture")}</legend>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("avatar.group")}>
        <ActionHint label={none?.label ?? t("avatar.generated")}>
          <button
            type="button"
            role="radio"
            aria-checked={!value}
            aria-label={none?.label ?? t("avatar.generated")}
            onClick={() => onChange(null)}
            className={`rounded-xl p-1 focus-visible:outline-2 focus-visible:outline-ring ${!value ? "ring-2 ring-primary" : "hover:bg-muted"}`}
          >
            {none?.preview ?? <BotAvatar bot={bot(null)} size={44} />}
          </button>
        </ActionHint>
        {AVATAR_SHAPES.map((p, i) => {
          const on = value?.kind === "preset" && value.preset === p.id;
          // Unselected previews each use their own swatch so shapes are easy to tell apart.
          const shown = on ? color : AVATAR_SWATCHES[i % AVATAR_SWATCHES.length]!;
          const name = presetName(p);
          return (
            <ActionHint key={p.id} label={name}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={name}
                onClick={() => onChange({ kind: "preset", preset: p.id, colors: [shown] })}
                className={`rounded-xl p-1 focus-visible:outline-2 focus-visible:outline-ring ${on ? "ring-2 ring-primary" : "hover:bg-muted"}`}
              >
                <BotAvatar bot={bot({ kind: "preset", preset: p.id, colors: [shown] })} size={44} />
              </button>
            </ActionHint>
          );
        })}
        <span aria-hidden="true" className="mx-1 w-px self-stretch bg-border" />
        {AVATAR_CHARACTERS.map((p) => {
          const on = value?.kind === "preset" && value.preset === p.id;
          const name = presetName(p);
          return (
            <ActionHint key={p.id} label={name}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={name}
                onClick={() =>
                  onChange({
                    kind: "preset",
                    preset: p.id,
                    colors: on ? value.colors : [...p.colors],
                  })
                }
                className={`rounded-xl p-1 focus-visible:outline-2 focus-visible:outline-ring ${on ? "ring-2 ring-primary" : "hover:bg-muted"}`}
              >
                <BotAvatar
                  bot={bot({
                    kind: "preset",
                    preset: p.id,
                    colors: on ? value.colors : [...p.colors],
                  })}
                  size={44}
                />
              </button>
            </ActionHint>
          );
        })}
        {value?.kind === "image" && (
          <span className="rounded-xl p-1 ring-2 ring-primary">
            <BotAvatar bot={bot(value)} size={44} />
          </span>
        )}
      </div>
      {value?.kind === "preset" && character && (
        <div className="flex flex-wrap items-center gap-4">
          {character.colorLabels.map((part, i) => (
            <label key={part} className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="color"
                aria-label={t("avatar.partColor", {
                  character: presetName(character),
                  part: partName(part),
                })}
                value={value.colors[i] ?? character.colors[i]}
                onChange={(e) =>
                  onChange({
                    ...value,
                    colors: character.colors.map((d, j) =>
                      j === i ? e.target.value : (value.colors[j] ?? d),
                    ),
                  })
                }
                className="size-7 cursor-pointer rounded border bg-transparent p-0"
              />
              {partName(part)}
            </label>
          ))}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onChange({ ...value, colors: [...character.colors] })}
          >
            {t("avatar.reset")}
          </Button>
        </div>
      )}
      {value?.kind === "preset" && !character && (
        <div
          className="flex flex-wrap items-center gap-2"
          role="radiogroup"
          aria-label={t("avatar.colorGroup")}
        >
          {AVATAR_SWATCHES.map((c) => (
            <ActionHint key={c} label={t("avatar.color", { color: c })}>
              <button
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={t("avatar.color", { color: c })}
                onClick={() => onChange({ ...value, colors: [c] })}
                className={`size-7 rounded-full focus-visible:outline-2 focus-visible:outline-ring ${color === c ? "ring-2 ring-primary ring-offset-2 ring-offset-card" : ""}`}
                style={{ backgroundColor: c }}
              />
            </ActionHint>
          ))}
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span
              className={`relative size-7 rounded-full has-focus-visible:outline-2 has-focus-visible:outline-ring ${custom ? "ring-2 ring-primary ring-offset-2 ring-offset-card" : ""}`}
              // A rainbow wheel until a color is picked, then the picked color.
              style={{
                background: custom
                  ? color
                  : "radial-gradient(circle, #fff, transparent 65%), conic-gradient(red, yellow, lime, aqua, blue, magenta, red)",
              }}
            >
              <input
                type="color"
                aria-label={t("avatar.customColor")}
                value={color}
                onChange={(e) => onChange({ ...value, colors: [e.target.value] })}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              />
            </span>
            {t("avatar.custom")}
          </label>
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="sr-only"
          // Hidden behind the "Upload picture" button, and out of the tab order so keyboard users meet the button once.
          tabIndex={-1}
          aria-label={t("avatar.upload")}
          id={`avatar-upload-${id}`}
          onChange={(e) => void upload(e.target.files?.[0])}
        />
        <Button type="button" size="sm" variant="outline" onClick={() => file.current?.click()}>
          {t("avatar.upload")}
        </Button>
        {value?.kind === "image" && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
            {t("common:remove")}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}

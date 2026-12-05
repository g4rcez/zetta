import { Alert } from "@g4rcez/components/alert";
import { CoffeeIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { Button, Radiobox } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import {
  KEEP_AWAKE_KEY,
  KEEP_AWAKE_VALUES,
  setKeepAwake,
  useKeepAwake,
  wakeLockSupported,
} from "@/lib/keep-awake";
import { useTheme } from "@/components/theme-provider";
import { SIDEBAR_SIDE_KEY, SIDEBAR_SIDES, usePreferences } from "./preferences";
import { Section } from "./section";
import { isHexColor, lowestContrast, MIN_PRIMARY_CONTRAST, readGrounds, type Theme } from "./theme";
import { ThemePicker } from "./theme-picker";
import { LanguagePicker } from "./language-picker";
import { TEXT_SIZE_KEY, TEXT_SIZES } from "./text-size";
import { TIME_FORMAT_KEY, TIME_FORMATS } from "./time-format";

export function DisplaySection() {
  const { t } = useTranslation(["preferences"]);
  const { preferences, set } = usePreferences();
  const { theme: deviceTheme, resolvedTheme } = useTheme();
  const chosen = preferences.theme ?? (deviceTheme as Theme | undefined);
  // The colors on screen now: the theme's grounds, and the main color the theme shows when the person made no choice.
  const [screen, setScreen] = useState<{ grounds: string[]; primary: string }>({
    grounds: [],
    primary: "#000000",
  });
  useEffect(() => {
    // After the frame: the theme and the `.dark` class are applied by effects of the provider and of next-themes.
    const frame = requestAnimationFrame(() => {
      const root = document.documentElement;
      const primary = getComputedStyle(root).getPropertyValue("--primary").trim();
      setScreen({ grounds: readGrounds(root), primary: isHexColor(primary) ? primary : "#000000" });
    });
    return () => cancelAnimationFrame(frame);
  }, [preferences.theme, preferences.primaryColor, resolvedTheme]);
  const keepAwake = useKeepAwake();
  const { grounds, primary } = screen;
  const ratio =
    preferences.primaryColor && grounds.length
      ? lowestContrast(preferences.primaryColor, grounds)
      : undefined;

  return (
    <Section id="display" title={t("display.title")} description={t("display.description")}>
      <div className="space-y-6">
        <LanguagePicker />
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">{t("display.theme")}</legend>
          <ThemePicker value={chosen} onChange={(theme) => set({ theme })} />
          <p className="text-xs text-muted-foreground">{t("display.savedOnAccount")}</p>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("display.mainColor")}</legend>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="color"
              name="primary-color"
              aria-label={t("display.mainColor")}
              value={preferences.primaryColor ?? primary}
              onChange={(e) => set({ primaryColor: e.target.value.toLowerCase() })}
              className="size-8 cursor-pointer rounded-md border border-field bg-transparent p-0.5"
            />
            <span className="font-mono text-xs text-muted-foreground">
              {preferences.primaryColor ?? t("display.themeColor")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={preferences.primaryColor === null}
              onClick={() => set({ primaryColor: null })}
            >
              {t("display.useThemeColor")}
            </Button>
          </div>
          {ratio !== undefined && ratio < MIN_PRIMARY_CONTRAST ? (
            <Alert theme="warn">
              {t("display.lowContrast", {
                ratio: ratio.toLocaleString(intlLocale(), {
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                }),
                minimum: MIN_PRIMARY_CONTRAST,
              })}
            </Alert>
          ) : null}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("display.sidebar")}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {SIDEBAR_SIDES.map((side) => (
              <Radiobox
                key={side}
                name="sidebar-side"
                checked={preferences.sidebarSide === side}
                onChange={() => set({ sidebarSide: side })}
              >
                {t(SIDEBAR_SIDE_KEY[side])}
              </Radiobox>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("display.howMuch")}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Radiobox
              name="nav-mode"
              checked={preferences.navMode === "simple"}
              onChange={() => set({ navMode: "simple" })}
            >
              {t("display.simple")}
            </Radiobox>
            <Radiobox
              name="nav-mode"
              checked={preferences.navMode !== "simple"}
              onChange={() => set({ navMode: "full" })}
            >
              {t("display.full")}
            </Radiobox>
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("display.textSize")}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {TEXT_SIZES.map((size) => (
              <Radiobox
                key={size}
                name="text-size"
                checked={preferences.textSize === size}
                onChange={() => set({ textSize: size })}
              >
                {t(TEXT_SIZE_KEY[size])}
              </Radiobox>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t("display.textSizeNote")}</p>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("display.timeFormat")}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {TIME_FORMATS.map((f) => (
              <Radiobox
                key={f}
                name="time-format"
                checked={preferences.timeFormat === f}
                onChange={() => set({ timeFormat: f })}
              >
                {t(TIME_FORMAT_KEY[f])}
              </Radiobox>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="flex items-center gap-1.5 text-sm font-medium">
            <CoffeeIcon aria-hidden="true" className="size-4" />
            {t("display.keepAwake")}
          </legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {KEEP_AWAKE_VALUES.map((mode) => (
              <Radiobox
                key={mode}
                name="keep-awake"
                checked={keepAwake === mode}
                onChange={() => setKeepAwake(mode)}
              >
                {t(KEEP_AWAKE_KEY[mode])}
              </Radiobox>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t("display.keepAwakeNote")}</p>
          {wakeLockSupported() ? null : (
            <Alert theme="warn">{t("display.keepAwakeUnsupported")}</Alert>
          )}
        </fieldset>
      </div>
    </Section>
  );
}

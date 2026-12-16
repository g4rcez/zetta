import { ActionHint } from "@/components/action-hint";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button, MENU_DANGER, Menu, MenuGroup, MenuItem, MenuSeparator } from "@/components/ui";
import { Skeleton } from "@g4rcez/components";
import {
  CaretUpDownIcon,
  ChartBarIcon,
  SlidersHorizontalIcon,
  UserIcon,
} from "@phosphor-icons/react";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "@/lib/notify";

import { LANGUAGE_NAMES, LANGUAGES } from "@zetta/core/language";
import { usePreferences } from "@/features/preferences/preferences";
import { useTranslation } from "@/i18n";
import { useChooseLanguage } from "@/features/preferences/use-choose-language";
import { useProfile } from "@/features/preferences/profile-api";
import { TEXT_SIZE_KEY, TEXT_SIZES } from "@/features/preferences/text-size";
import { TIME_FORMAT_KEY, TIME_FORMATS } from "@/features/preferences/time-format";
import { UserAvatar } from "@/components/user-avatar";
import { railRow } from "@/components/rail-row";
import { sidebarFooterRow, sidebarFooterSlot } from "@/components/sidebar-styles";
import { authClient } from "@/lib/auth-client";
import { AuthenticationRequestError } from "@/lib/auth-transport";

export default function UserMenu({
  compact = false,
  inline = false,
  rail,
  children,
}: {
  compact?: boolean;
  inline?: boolean;
  rail?: "collapsed" | "expanded";
  /** Menu items the surface adds above "Sign Out". */
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  const { t } = useTranslation(["shell", "preferences"]);
  const { preferences, set } = usePreferences();
  const [language, chooseLanguage] = useChooseLanguage();
  const { data: session, isPending } = authClient.useSession();
  const { data: profile } = useProfile(Boolean(session));
  const [signingOut, setSigningOut] = useState(false);
  const signOutPending = useRef(false);

  async function signOut() {
    if (signOutPending.current) return;
    signOutPending.current = true;
    setSigningOut(true);
    try {
      const result = await authClient.signOut();
      if (result.error) throw new AuthenticationRequestError("unavailable");
      await navigate({ to: "/" });
    } catch {
      // no-excuse-ok: catch -- report only a fixed message at the user action boundary.
      toast.error(t("account.signOutError"));
    } finally {
      signOutPending.current = false;
      setSigningOut(false);
    }
  }

  if (isPending) {
    return <Skeleton as="div" decorative className={inline ? "h-8! w-20!" : "size-8! sm:w-24!"} />;
  }

  if (!session) {
    return (
      <Link to="/login">
        {inline ? (
          <span className="inline-flex h-8 items-center rounded-md px-3 text-sm font-medium hover:bg-accent">
            {t("account.signIn")}
          </span>
        ) : (
          <Button variant="outline">{t("account.signIn")}</Button>
        )}
      </Link>
    );
  }

  // With visible text the name starts with it (WCAG 2.5.3); icon-only forms keep a label.
  const label =
    rail === "expanded" || inline ? undefined : t("account.menuFor", { name: session.user.name });
  const trigger = rail ? (
    <ActionHint label={label}>
      <button
        type="button"
        aria-label={label}
        className={rail === "expanded" ? sidebarFooterRow : railRow}
      >
        <span className={rail === "expanded" ? sidebarFooterSlot : "contents"}>
          <UserAvatar
            name={session.user.name}
            avatar={profile?.avatar}
            size={rail === "expanded" ? 24 : 20}
          />
        </span>
        {rail === "expanded" ? (
          <>
            <span className="min-w-0 flex-1 truncate">{session.user.name}</span>
            <span className="sr-only">{t("account.menuSuffix")}</span>
            <CaretUpDownIcon aria-hidden="true" className="size-4 shrink-0" />
          </>
        ) : null}
      </button>
    </ActionHint>
  ) : inline ? (
    // No hint: it shows the user's name.
    <button
      type="button"
      aria-label={label}
      className="flex h-8 max-w-48 items-center gap-2 rounded-md px-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring"
    >
      <UserAvatar name={session.user.name} avatar={profile?.avatar} size={24} />
      <span className="hidden min-w-0 truncate sm:block">{session.user.name}</span>
      <span className="sr-only">{t("account.menuSuffix")}</span>
    </button>
  ) : compact ? (
    <ActionHint label={label}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        className="size-10 rounded-full bg-secondary text-sm font-semibold"
      >
        <UserAvatar name={session.user.name} avatar={profile?.avatar} size={32} />
      </Button>
    </ActionHint>
  ) : (
    // No hint: it shows the user's name.
    <Button
      variant="outline"
      size="icon"
      aria-label={label}
      className="sm:w-auto sm:max-w-40 sm:px-2.5"
    >
      <UserIcon aria-hidden="true" className="sm:hidden" />
      <span className="hidden min-w-0 truncate sm:block">{session.user.name}</span>
    </Button>
  );

  return (
    // The menu opens below its trigger and flips above it where the rail sits at the bottom of the screen.
    <Menu
      asChild
      hover={false}
      title=""
      floatingClassName="w-64 max-w-[calc(100vw-1rem)]"
      label={trigger}
    >
      <div className="w-full px-2.5 py-1.5">
        <p className="text-sm font-medium break-words">{session.user.name}</p>
        <p className="text-xs break-all text-muted-foreground">{session.user.email}</p>
      </div>
      <MenuSeparator />
      <MenuItem
        title={t("account.preferences")}
        onClick={() => void navigate({ to: "/preferences" })}
      >
        <SlidersHorizontalIcon />
        {t("account.preferences")}
      </MenuItem>
      <MenuItem title={t("links.usage")} onClick={() => void navigate({ to: "/usage" })}>
        <ChartBarIcon />
        {t("links.usage")}
      </MenuItem>
      <MenuSeparator />
      <MenuGroup label={t("account.textSize")}>
        {TEXT_SIZES.map((size) => (
          <MenuItem
            key={size}
            title={t(TEXT_SIZE_KEY[size])}
            role="menuitemradio"
            checked={size === preferences.textSize}
            onClick={() => set({ textSize: size })}
          >
            {t(TEXT_SIZE_KEY[size])}
          </MenuItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup label={t("account.timeFormat")}>
        {TIME_FORMATS.map((f) => (
          <MenuItem
            key={f}
            title={t(TIME_FORMAT_KEY[f])}
            role="menuitemradio"
            checked={f === preferences.timeFormat}
            onClick={() => set({ timeFormat: f })}
          >
            {t(TIME_FORMAT_KEY[f])}
          </MenuItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup label={t("account.language")}>
        {[null, ...LANGUAGES].map((option) => {
          const name = option ? LANGUAGE_NAMES[option] : t("account.browserLanguage");
          return (
            <MenuItem
              key={option ?? "browser"}
              title={name}
              role="menuitemradio"
              checked={option === language}
              onClick={() => chooseLanguage(option)}
            >
              {name}
            </MenuItem>
          );
        })}
      </MenuGroup>
      <MenuSeparator />
      {children}
      <MenuItem
        title={t("account.signOut")}
        className={MENU_DANGER}
        disabled={signingOut}
        onClick={() => void signOut()}
      >
        {signingOut ? t("account.signingOut") : t("account.signOut")}
      </MenuItem>
    </Menu>
  );
}

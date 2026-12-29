import { ArrowsClockwiseIcon, CopyIcon, ProhibitIcon } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";

import { ActionHint } from "@/components/action-hint";
import { Button, Input, Select } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { relativeTime } from "../shared/relative-time";
import { useCopy } from "../shared/use-copy";
import { linkUrl, type PortalLink, type PortalRole } from "./portals-api";

const ROLE_KEY = {
  viewer: "portals:links.viewer",
  approver: "portals:links.approver",
} as const satisfies Record<PortalRole, string>;

const day = (iso: string) =>
  new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(new Date(iso));

/** A link that was just made. Its address is here once: only a fingerprint is kept, so it cannot be shown again. */
export function ShownLink({
  token,
  label,
  onDone,
}: {
  token: string;
  label: string;
  onDone: () => void;
}) {
  const { t } = useTranslation(["portals"]);
  const { copied, copy } = useCopy(() => toast.error(t("links.copyFailed")));
  const url = linkUrl(token);
  return (
    <div role="status" className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
      <p className="text-sm font-medium">{t("links.shownTitle")}</p>
      <p className="text-xs text-muted-foreground">{t("links.shownHelp")}</p>
      <div className="flex items-center gap-2">
        <input
          readOnly
          aria-label={t("links.shownLabel", { label })}
          value={url}
          className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1.5 font-mono text-xs"
          onFocus={(e) => e.currentTarget.select()}
        />
        <ActionHint label={copied ? t("links.copied") : t("links.copy")}>
          <Button
            size="icon-xs"
            variant="outline"
            aria-label={copied ? t("links.copied") : t("links.copy")}
            onClick={() => void copy(url)}
          >
            <CopyIcon aria-hidden="true" className="size-4" />
          </Button>
        </ActionHint>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t("links.dismiss")}
        </Button>
      </div>
    </div>
  );
}

/** Making a link: who it is for, what it can do, and for how many days. */
export function LinkForm({
  busy,
  disabled,
  onMake,
}: {
  busy: boolean;
  disabled: boolean;
  onMake: (v: { label: string; role: PortalRole; days: number }) => void;
}) {
  const { t } = useTranslation(["portals"]);
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<PortalRole>("viewer");
  const [days, setDays] = useState("30");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(days);
    if (label.trim() && Number.isInteger(n)) onMake({ label: label.trim(), role, days: n });
  };
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
      <Input
        title={t("links.label")}
        info={t("links.labelHint")}
        name="label"
        maxLength={120}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      <Select
        title={t("links.role")}
        value={role}
        onChange={(e) => setRole(e.target.value === "approver" ? "approver" : "viewer")}
        options={[
          { value: "viewer", label: t(ROLE_KEY.viewer) },
          { value: "approver", label: t(ROLE_KEY.approver) },
        ]}
      />
      <Input
        title={t("links.days")}
        name="days"
        type="number"
        min={1}
        max={365}
        value={days}
        onChange={(e) => setDays(e.target.value)}
      />
      <div className="flex items-end">
        <Button type="submit" disabled={busy || disabled || !label.trim()}>
          {busy ? t("links.making") : t("links.make")}
        </Button>
      </div>
    </form>
  );
}

/** One link of the portal: who it is for, what it can do, until when, and whether it was opened. */
export function LinkRow({
  link,
  busy,
  onRotate,
  onRevoke,
}: {
  link: PortalLink;
  busy: boolean;
  onRotate: (link: PortalLink) => void;
  onRevoke: (link: PortalLink) => void;
}) {
  const { t } = useTranslation(["portals"]);
  const expired = new Date(link.expiresAt).getTime() < Date.now();
  const live = !link.revokedAt && !expired;
  const when = link.revokedAt
    ? t("links.revoked")
    : expired
      ? t("links.expired", { when: day(link.expiresAt) })
      : t("links.expires", { when: day(link.expiresAt) });
  return (
    <li className="space-y-1 px-3 py-2.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-medium">
          {t("links.row", { label: link.label, role: t(ROLE_KEY[link.role]) })}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <ActionHint label={t("links.rotate")}>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("links.rotate")}
              disabled={busy}
              onClick={() => onRotate(link)}
            >
              <ArrowsClockwiseIcon aria-hidden="true" className="size-4" />
            </Button>
          </ActionHint>
          {live && (
            <ActionHint label={t("links.revoke")}>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t("links.revoke")}
                disabled={busy}
                onClick={() => onRevoke(link)}
              >
                <ProhibitIcon aria-hidden="true" className="size-4" />
              </Button>
            </ActionHint>
          )}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {when} ·{" "}
        {link.lastSeenAt
          ? t("links.seen", { when: relativeTime(link.lastSeenAt) })
          : t("links.neverSeen")}
      </p>
    </li>
  );
}

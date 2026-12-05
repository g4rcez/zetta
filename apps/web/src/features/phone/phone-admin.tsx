import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  PHONE_PROVIDER_IDS,
  type PhoneNumberStatus,
  type PhoneProviderId,
} from "@zetta/core/phone";
import { useState, type FormEvent } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { BotSelect } from "@/components/bot-select";
import { LoadMore } from "@/components/load-more";
import { PickerPages } from "@/components/picker-pages";
import { Button, Input, Select } from "@/components/ui";
import { intlLocale, t, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import { formatPhone } from "./format";
import {
  phoneApi,
  phoneQueries,
  type PhoneAdminNumber,
  type PhoneAssignableBot,
  type PhoneOptout,
} from "./phone-api";
import { PHONE_STATUS_FILTERS, type PhoneSearch, type PhoneStatusFilter } from "./phone-filters";
import { PROVIDER_NAME } from "./phone-provider";
import { PhoneSetup } from "./phone-setup";

const STATUS_KEY = {
  requested: "phone:admin.status.requested",
  pending_review: "phone:admin.status.pendingReview",
  active: "phone:admin.status.active",
  held: "phone:admin.status.held",
  released: "phone:admin.status.released",
  failed: "phone:admin.status.failed",
} as const satisfies Record<PhoneNumberStatus, string>;
const INBOUND_KEY = {
  owner_only: "phone:admin.inbound.ownerOnly",
  anyone: "phone:admin.inbound.anyone",
  off: "phone:admin.inbound.off",
} as const;
const OPTOUT_REASON_KEY = {
  caller_request: "phone:admin.optoutReason.callerRequest",
  operator: "phone:admin.optoutReason.operator",
  complaint: "phone:admin.optoutReason.complaint",
} as const satisfies Record<PhoneOptout["reason"], string>;

type Run = (work: () => Promise<unknown>, done?: string) => void;
type How = "push" | "replace";

/** The status as a person reads it: the release date when the number is held. */
const statusText = (n: PhoneAdminNumber) =>
  n.status === "held" && n.heldUntil
    ? t("phone:admin.heldUntil", {
        date: new Date(n.heldUntil).toLocaleDateString(intlLocale()),
      })
    : t(STATUS_KEY[n.status]);

/** What a bot is to an administrator choosing one: the owner's name and whether it already has a number. */
const botChoices = (bots: readonly PhoneAssignableBot[], without?: string) =>
  bots
    .filter((b) => b.id !== without)
    .map((b) => ({
      id: b.id,
      name: b.name,
      kind: b.kind,
      role: b.hasNumber ? t("phone:admin.hasNumber", { owner: b.ownerName }) : b.ownerName,
    }));

type PickerProps = {
  label: string;
  name: string;
  value: string;
  onChange: (botId: string) => void;
  /** A bot not offered: the one that already holds the number. */
  without?: string;
  required?: boolean;
};
/** A bot of the installation to give a number to. The server sends them a page at a time and searches by bot or owner name. */
function AssignableBotSelect({ label, name, value, onChange, without, required }: PickerProps) {
  const { t } = useTranslation(["phone"]);
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<PhoneAssignableBot>();
  const list = useInfiniteQuery({
    ...phoneQueries.bots(q.trim()),
    // The options stay while a search is on its way.
    placeholderData: keepPreviousData,
  });
  const found = flatItems(list.data);
  // The chosen bot stays an option while a search shows others.
  const bots =
    chosen && chosen.id === value && !found.some((b) => b.id === value)
      ? [chosen, ...found]
      : found;
  return (
    <div className="space-y-2">
      <BotSelect
        label={label}
        name={name}
        bots={botChoices(bots, without)}
        value={value}
        onChange={(id) => {
          setChosen(bots.find((b) => b.id === id));
          onChange(id);
        }}
        placeholder={t("admin.searchBot")}
        {...(required ? { required } : {})}
      />
      <PickerPages
        label={t("admin.searchAllBots")}
        q={q}
        onSearch={setQ}
        long={(list.data?.pages.length ?? 0) > 1 || list.hasNextPage}
        hasMore={list.hasNextPage}
        loadingMore={list.isFetchingNextPage}
        more={() => void list.fetchNextPage()}
      />
    </div>
  );
}

type RowProps = {
  n: PhoneAdminNumber;
  busy: boolean;
  run: Run;
};
type RowMode = "idle" | "reassign" | "release";

function NumberRow({ n, busy, run }: RowProps) {
  const { t } = useTranslation(["phone", "common"]);
  const [mode, setMode] = useState<RowMode>("idle");
  const [target, setTarget] = useState("");
  const movable = n.status === "active" || n.status === "held";
  const releasable = movable || n.status === "pending_review";
  const label = n.number
    ? formatPhone(n.number)
    : `${n.country}${n.areaCode ? ` (${n.areaCode})` : ""}`;
  return (
    <>
      <tr className="border-t align-top">
        <td className="px-3 py-2 font-medium whitespace-nowrap">
          <code>{label}</code>
        </td>
        <td className="px-3 py-2">{PROVIDER_NAME[n.provider]}</td>
        <td className="px-3 py-2">
          <BotIdentity bot={{ id: n.botId, name: n.botName, kind: n.botKind }} size={24} />
        </td>
        <td className="px-3 py-2">{n.ownerName}</td>
        <td className="px-3 py-2">{statusText(n)}</td>
        <td className="px-3 py-2">{t(INBOUND_KEY[n.inbound])}</td>
        <td className="px-3 py-2">
          <span className="flex flex-wrap justify-end gap-2">
            {n.status === "requested" && (
              <>
                <Button size="sm" disabled={busy} onClick={() => run(() => phoneApi.approve(n.id))}>
                  {t("admin.approve")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run(() => phoneApi.reject(n.id))}
                >
                  {t("admin.turnDown")}
                </Button>
              </>
            )}
            {movable && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setMode(mode === "reassign" ? "idle" : "reassign")}
              >
                {t("admin.reassign")}
              </Button>
            )}
            {releasable && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setMode(mode === "release" ? "idle" : "release")}
              >
                {t("admin.release")}
              </Button>
            )}
          </span>
        </td>
      </tr>
      {mode === "reassign" && (
        <tr className="bg-muted/40">
          <td colSpan={7} className="px-3 py-3">
            <form
              aria-label={t("admin.reassignForm", { number: label })}
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                run(
                  () => phoneApi.reassign(n.id, target).then(() => setMode("idle")),
                  t("admin.moved"),
                );
              }}
            >
              <div className="min-w-64 flex-1">
                <AssignableBotSelect
                  label={t("admin.giveThis")}
                  name={`reassign-${n.id}`}
                  without={n.botId}
                  value={target}
                  onChange={setTarget}
                  required
                />
              </div>
              <Button type="submit" size="sm" disabled={busy || !target}>
                {t("admin.move")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setMode("idle")}>
                {t("common:cancel")}
              </Button>
            </form>
            <p className="mt-2 text-xs text-pretty text-muted-foreground">
              {t("admin.reassignNote")}
            </p>
          </td>
        </tr>
      )}
      {mode === "release" && (
        <tr className="bg-muted/40">
          <td colSpan={7} className="flex flex-wrap items-center gap-3 px-3 py-3 text-sm">
            <span>{t("admin.releaseAsk", { number: label })}</span>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => run(() => phoneApi.operatorRelease(n.id))}
            >
              {t("admin.releaseNow")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMode("idle")}>
              {t("keepIt")}
            </Button>
          </td>
        </tr>
      )}
    </>
  );
}

type FiltersProps = { search: PhoneSearch; setSearch: (next: PhoneSearch, how: How) => void };
function Filters({ search, setSearch }: FiltersProps) {
  const { t } = useTranslation(["phone"]);
  const statuses = [
    { value: "all", label: t("admin.allStatuses") },
    ...PHONE_STATUS_FILTERS.map((s) => ({ value: s, label: t(STATUS_KEY[s]) })),
  ];
  const providers = [
    { value: "all", label: t("admin.allProviders") },
    ...PHONE_PROVIDER_IDS.map((p) => ({ value: p, label: PROVIDER_NAME[p] })),
  ];
  return (
    <form
      aria-label={t("admin.filter")}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => e.preventDefault()}
    >
      <Select
        title={t("admin.statusColumn")}
        name="status"
        required={false}
        value={search.status ?? "all"}
        options={statuses}
        onChange={(e) => {
          const { status: _drop, ...rest } = search;
          const v = e.target.value as PhoneStatusFilter | "all";
          setSearch(v === "all" ? rest : { ...rest, status: v }, "push");
        }}
      />
      <Select
        title={t("provider")}
        name="provider"
        required={false}
        value={search.provider ?? "all"}
        options={providers}
        onChange={(e) => {
          const { provider: _drop, ...rest } = search;
          const v = e.target.value as PhoneProviderId | "all";
          setSearch(v === "all" ? rest : { ...rest, provider: v }, "push");
        }}
      />
      <Input
        title={t("admin.search")}
        name="q"
        autoComplete="off"
        value={search.q ?? ""}
        placeholder={t("admin.searchPlaceholder")}
        onChange={(e) => {
          const { q: _drop, ...rest } = search;
          setSearch(e.target.value ? { ...rest, q: e.target.value } : rest, "replace");
        }}
      />
    </form>
  );
}

type AttachProps = {
  ready: readonly PhoneProviderId[];
  defaultProvider: PhoneProviderId | null | undefined;
  busy: boolean;
  run: Run;
};
/** Use a number the administrator already owns at one of the providers: it is found on the account and given to a bot. */
function AttachForm({ ready, defaultProvider, busy, run }: AttachProps) {
  const { t } = useTranslation(["phone"]);
  const choice = ready.length > 1;
  const [number, setNumber] = useState("");
  const [botId, setBotId] = useState("");
  const [provider, setProvider] = useState<PhoneProviderId>(
    defaultProvider && ready.includes(defaultProvider) ? defaultProvider : (ready[0] ?? "telnyx"),
  );
  function submit(event: FormEvent) {
    event.preventDefault();
    run(
      () =>
        phoneApi.attach({ number, botId, ...(choice ? { provider } : {}) }).then(() => {
          setNumber("");
          setBotId("");
        }),
      t("admin.attached"),
    );
  }
  return (
    <form onSubmit={submit} aria-label={t("admin.attach")} className="space-y-3">
      <h3 className="text-sm font-medium">{t("admin.attach")}</h3>
      <p className="text-xs text-pretty text-muted-foreground">{t("admin.attachHelp")}</p>
      <div className="grid items-end gap-3 sm:grid-cols-2">
        <Input
          title={t("admin.theNumber")}
          name="attachNumber"
          autoComplete="off"
          value={number}
          placeholder="+1 202 555 0123"
          onChange={(e) => setNumber(e.target.value)}
        />
        {choice && (
          <Select
            title={t("provider")}
            name="attachProvider"
            required={false}
            value={provider}
            options={ready.map((id) => ({ value: id, label: PROVIDER_NAME[id] }))}
            onChange={(e) => setProvider(e.target.value as PhoneProviderId)}
          />
        )}
        <AssignableBotSelect
          label={t("admin.giveTo")}
          name="attachBot"
          value={botId}
          onChange={setBotId}
        />
      </div>
      <Button type="submit" size="sm" disabled={busy || number.trim().length < 7 || !botId}>
        {t("admin.attachSubmit")}
      </Button>
    </form>
  );
}

type OptoutProps = { o: PhoneOptout; busy: boolean; run: Run };
function OptoutRow({ o, busy, run }: OptoutProps) {
  const { t } = useTranslation(["phone", "common"]);
  return (
    <li className="flex items-center gap-3 rounded border p-2 text-sm">
      <code>{o.number}</code>
      <span className="text-xs text-muted-foreground">{t(OPTOUT_REASON_KEY[o.reason])}</span>
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto"
        disabled={busy}
        onClick={() => run(() => phoneApi.removeOptout(o.id))}
      >
        {t("common:remove")}
      </Button>
    </li>
  );
}

type OptoutsProps = { busy: boolean; run: Run };
/** The installation-wide do-not-call list. */
function Optouts({ busy, run }: OptoutsProps) {
  const { t } = useTranslation(["phone"]);
  const optouts = useInfiniteQuery(phoneQueries.optouts());
  const [add, setAdd] = useState("");
  return (
    <section className="space-y-3" aria-label={t("admin.doNotCall")}>
      <h3 className="text-sm font-medium">{t("admin.doNotCall")}</h3>
      <p className="text-xs text-pretty text-muted-foreground">{t("admin.doNotCallHelp")}</p>
      <ul className="space-y-2">
        {flatItems(optouts.data).map((o) => (
          <OptoutRow key={o.id} o={o} busy={busy} run={run} />
        ))}
        <LoadMore
          as="li"
          hasMore={optouts.hasNextPage}
          loading={optouts.isFetchingNextPage}
          onMore={() => void optouts.fetchNextPage()}
        />
      </ul>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const value = add;
          setAdd("");
          run(() => phoneApi.addOptout(value));
        }}
      >
        <Input
          title={t("admin.addNumber")}
          name="optoutNumber"
          autoComplete="off"
          value={add}
          placeholder="+1 202 555 0100"
          onChange={(e) => setAdd(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={busy || add.trim().length < 7}
        >
          {t("admin.add")}
        </Button>
      </form>
    </section>
  );
}

type AreaProps = { search: PhoneSearch; setSearch: (next: PhoneSearch, how: How) => void };

/** The numbers, attach and the do-not-call list: what happens once a provider is connected. */
function NumbersArea({ search, setSearch }: AreaProps) {
  const { t } = useTranslation(["phone", "common"]);
  // The old rows stay while a changed filter is on its way.
  const numbers = useInfiniteQuery({
    ...phoneQueries.numbers(search),
    placeholderData: keepPreviousData,
  });
  const summary = useQuery({
    ...phoneQueries.numbersSummary(search),
    placeholderData: keepPreviousData,
  });
  const offer = useQuery(phoneQueries.offer());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  function run(work: () => Promise<unknown>, message: string = t("admin.done")) {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    work()
      .then(() => setDone(message))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  }
  if (numbers.isPending || summary.isPending || offer.isPending)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("common:loading")}
      </p>
    );
  const failed = numbers.error ?? summary.error;
  if (failed)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(failed)}
      </p>
    );
  const shown = flatItems(numbers.data);
  const { total, matching } = summary.data ?? { total: 0, matching: 0 };
  const filtered = Boolean(search.status || search.provider || search.q);
  const on = offer.data?.on ?? false;
  const ready = (offer.data?.providers ?? []).map((p) => p.id);
  return (
    <div className="space-y-6">
      <h2 className="text-base font-semibold">{t("admin.numbers")}</h2>
      {!on && (
        <p className="text-sm text-pretty text-muted-foreground">{t("admin.afterConnect")}</p>
      )}
      {total === 0 ? (
        on && <p className="text-sm text-pretty text-muted-foreground">{t("admin.noneYet")}</p>
      ) : (
        <section className="space-y-3" aria-label={t("admin.numbers")}>
          <Filters search={search} setSearch={setSearch} />
          <p className="text-xs text-muted-foreground" role="status">
            {matching === total
              ? t("admin.total", { count: total })
              : t("admin.shownOf", { shown: matching, count: total })}
          </p>
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("admin.noMatch")}{" "}
              {filtered && (
                <Link to="/studio/$tab" params={{ tab: "phone" }} search={{}} className="underline">
                  {t("admin.clearFilters")}
                </Link>
              )}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("admin.number")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("provider")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("admin.botColumn")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("admin.owner")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("admin.statusColumn")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("admin.whoMayCall")}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">
                      <span className="sr-only">{t("admin.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((n) => (
                    <NumberRow key={n.id} n={n} busy={busy} run={run} />
                  ))}
                </tbody>
              </table>
              <LoadMore
                hasMore={numbers.hasNextPage}
                loading={numbers.isFetchingNextPage}
                onMore={() => void numbers.fetchNextPage()}
              />
            </div>
          )}
        </section>
      )}
      {on && (
        <AttachForm
          ready={ready}
          defaultProvider={offer.data?.defaultProvider}
          busy={busy}
          run={run}
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {done && !error && (
        <p role="status" className="text-sm text-muted-foreground">
          {done}
        </p>
      )}
      <Optouts busy={busy} run={run} />
    </div>
  );
}

type PageProps = {
  /** Administrators only: anyone else sees a sentence and nothing is asked of the server. */
  admin: boolean;
  /** The person who set the server up: the providers and their keys are theirs to change. */
  root: boolean;
  search: PhoneSearch;
  setSearch: (next: PhoneSearch, how: How) => void;
};

/**
 * Everything about phone numbers, for administrators: the setup (providers, keys, who can ask) on top, then every number (who has it,
 * at which provider, in what state; approve, release, reassign; attach one that is already owned) and the do-not-call list. The
 * filters live in the address (`search`).
 */
export function PhoneNumbersPage({ admin, root, search, setSearch }: PageProps) {
  const { t } = useTranslation(["phone"]);
  if (!admin) return <p className="text-sm text-muted-foreground">{t("admin.adminsOnly")}</p>;
  return (
    <div className="space-y-8">
      <PhoneSetup publicAddress={root ? "own" : "server"} />
      <NumbersArea search={search} setSearch={setSearch} />
    </div>
  );
}

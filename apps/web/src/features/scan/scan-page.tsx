import { Alert } from "@g4rcez/components/alert";
import {
  ArrowSquareOutIcon,
  BarcodeIcon,
  CheckIcon,
  CopyIcon,
  QrCodeIcon,
  ScanIcon,
} from "@phosphor-icons/react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { isStoreGtin, parseGtin } from "@zetta/core/gtin";
import type { Product } from "@zetta/core/product-label";
import { useState, type FormEvent } from "react";

import { PageFrame, PageHeader } from "@/components/page-header";
import { Button, Input } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { nativeKind, scanCode, type ScanKind } from "@/lib/native";
import { toast } from "@/lib/notify";
import { ApiError, call } from "../chat/chat-client";
import { formText } from "../shared/form-data";
import { card, Loading } from "../shared/ui";
import { useCopy } from "../shared/use-copy";
import { ProductCard } from "./product-card";
import { readScanned, type LinkRefusal, type LinkWarning, type Scanned } from "./scanned-text";

const WARNING_KEY = {
  not_encrypted: "scan:qr.notEncrypted",
  lookalike: "scan:qr.lookalike",
  ip_address: "scan:qr.ipAddress",
} as const satisfies Record<LinkWarning, string>;
const REFUSED_KEY = {
  credentials: "scan:qr.credentials",
  sign_in: "scan:qr.signIn",
} as const satisfies Record<LinkRefusal, string>;

const productQuery = (gtin: string) =>
  queryOptions({
    queryKey: ["products", gtin],
    queryFn: () => call<{ product: Product }>(`/api/products/${gtin}`).then((r) => r.product),
    staleTime: 60 * 60_000,
    retry: false,
  });

const cameraError = (error: unknown) =>
  error instanceof Error && error.message === "UNKNOWN_METHOD"
    ? translate("scan:camera.oldApp")
    : translate("scan:camera.unavailable");

/** What a QR code says. Nothing opens until the person presses, and only a web link can. */
function ScannedCard({ scanned }: { scanned: Scanned }) {
  const { t } = useTranslation(["scan"]);
  const { copied, copy } = useCopy(() => toast.error(t("qr.copyFailed")));
  const content = scanned.kind === "link" ? scanned.url : scanned.text;
  return (
    <section aria-label={t("qr.result")} className={`${card} space-y-3`}>
      {scanned.kind === "link" ? (
        <div>
          <p className="text-muted-foreground">{t("qr.goesTo")}</p>
          <p className="text-lg font-medium break-all">{scanned.host}</p>
        </div>
      ) : (
        <p className="text-muted-foreground">{t("qr.text")}</p>
      )}
      <p className="max-h-60 overflow-y-auto rounded-md bg-muted px-3 py-2 font-mono text-sm break-all whitespace-pre-wrap">
        {content}
      </p>
      {scanned.kind === "link" &&
        scanned.warnings.map((warning) => (
          <Alert key={warning} theme="warn">
            {t(WARNING_KEY[warning])}
          </Alert>
        ))}
      {scanned.kind === "text" && scanned.refused && (
        <Alert theme="danger">{t(REFUSED_KEY[scanned.refused])}</Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void copy(content)}>
          {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
          {copied ? t("qr.copied") : t("qr.copy")}
        </Button>
        {scanned.kind === "link" && (
          <a
            href={scanned.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ArrowSquareOutIcon aria-hidden="true" className="size-4" />
            {t("qr.open")}
          </a>
        )}
      </div>
    </section>
  );
}

function ProductResult({ gtin }: { gtin: string }) {
  const { t } = useTranslation(["scan", "common"]);
  const query = useQuery(productQuery(gtin));
  if (query.data) return <ProductCard product={query.data} />;
  if (!query.isError || query.isFetching) return <Loading />;
  const code = query.error instanceof ApiError ? query.error.code : "";
  if (code === "NOT_FOUND")
    return <Alert theme="info">{t("product.notFound", { code: gtin })}</Alert>;
  return (
    <div className="space-y-2">
      <Alert theme="danger">{t(code === "BUSY" ? "product.busy" : "product.unreachable")}</Alert>
      <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
        {t("common:tryAgain")}
      </Button>
    </div>
  );
}

/**
 * Reads a QR code or the barcode of a supermarket product with the phone's camera (`/scan`). The product's number is in the address; what a
 * QR code holds never is, because it can be a secret. In a browser there is no camera here, and the number is typed.
 */
export function ScanPage({
  code,
  onCode,
}: {
  /** The product number in the address, as it was typed or linked. */
  code: string | undefined;
  onCode: (code: string | undefined) => void;
}) {
  const { t } = useTranslation(["scan"]);
  const [scanned, setScanned] = useState<Scanned>();
  const [problem, setProblem] = useState<string>();
  const camera = nativeKind() === "mobile";
  const gtin = code ? parseGtin(code) : null;

  const lookUp = (text: string) => {
    setScanned(undefined);
    const read = parseGtin(text);
    setProblem(read ? undefined : t("product.badCode"));
    onCode(read ?? undefined);
  };
  const scan = async (kind: ScanKind) => {
    setProblem(undefined);
    try {
      const text = await scanCode(kind);
      if (text === null) return;
      if (kind === "product") return lookUp(text);
      onCode(undefined);
      setScanned(readScanned(text));
    } catch (error) {
      setProblem(cameraError(error));
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    lookUp(formText(new FormData(event.currentTarget), "code"));
  };

  return (
    <PageFrame width="form">
      <PageHeader icon={ScanIcon} title={t("title")} lede={t("lede")} />
      {camera ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Button type="button" onClick={() => void scan("product")}>
            <BarcodeIcon aria-hidden="true" className="size-5" />
            {t("camera.product")}
          </Button>
          <Button type="button" variant="outline" onClick={() => void scan("qr")}>
            <QrCodeIcon aria-hidden="true" className="size-5" />
            {t("camera.qr")}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("camera.onlyApp")}</p>
      )}
      <form className="flex items-end gap-2" onSubmit={submit}>
        <div className="min-w-0 flex-1">
          <Input
            key={gtin ?? ""}
            title={t("product.number")}
            name="code"
            inputMode="numeric"
            autoComplete="off"
            maxLength={20}
            defaultValue={gtin ?? ""}
            required
          />
        </div>
        <Button type="submit" variant="outline">
          {t("product.lookUp")}
        </Button>
      </form>
      <div aria-live="polite" className="space-y-4">
        {problem && <Alert theme="danger">{problem}</Alert>}
        {scanned ? (
          <ScannedCard scanned={scanned} />
        ) : gtin && isStoreGtin(gtin) ? (
          <Alert theme="info">{t("product.storeCode")}</Alert>
        ) : gtin ? (
          <ProductResult key={gtin} gtin={gtin} />
        ) : (
          code && !problem && <Alert theme="danger">{t("product.badCode")}</Alert>
        )}
      </div>
    </PageFrame>
  );
}

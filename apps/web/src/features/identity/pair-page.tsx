import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { redeemPairing } from "../preferences/pair-phone";

/**
 * Where the QR code of Preferences leads. It trades the code in the address for a session, then moves on. The route passes what
 * happens next, so this page never reads the router.
 */
export function PairPage({
  code,
  onDone,
  onSignIn,
  redeem = redeemPairing,
}: {
  code: string;
  onDone: () => void;
  onSignIn: () => void;
  redeem?: (code: string) => Promise<void>;
}) {
  const { t } = useTranslation(["identity"]);
  // `message` is what the server answered. Without one the code is gone, and the text follows the language shown.
  const [failure, setFailure] = useState<{ message?: string }>();
  // The code works once: a second run of this effect must not spend it again and replace the result with a failure.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Drop the code from the address bar and the history at once.
    window.history.replaceState(null, "", window.location.pathname);
    if (!code) return setFailure({});
    redeem(code).then(onDone, (e) => setFailure(e instanceof Error ? { message: e.message } : {}));
  }, [code, onDone, redeem]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center gap-4 p-6 text-center">
      {failure ? (
        <>
          <h1 className="text-lg font-medium">{t("pair.failedTitle")}</h1>
          <p role="alert" className="text-sm text-muted-foreground">
            {failure.message ?? t("pair.expired")}
          </p>
          <Button type="button" onClick={onSignIn}>
            {t("pair.signInWithEmail")}
          </Button>
        </>
      ) : (
        <>
          <h1 className="text-lg font-medium">{t("pair.signingIn")}</h1>
          <p role="status" className="text-sm text-muted-foreground">
            {t("pair.pairing")}
          </p>
        </>
      )}
    </main>
  );
}

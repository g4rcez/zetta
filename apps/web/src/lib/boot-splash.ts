import type { AnyRouter } from "@tanstack/react-router";

/**
 * The splash of `index.html` covers the app until the router has settled on its first page: every redirect followed (the start page sends
 * a signed-in person on), the sign-in checked, or the reason why it could not be. So nobody sees a page they are only passing through.
 */
export function liftBootSplash(router: Pick<AnyRouter, "subscribe">) {
  const stop = router.subscribe("onResolved", () => {
    stop();
    document.getElementById("boot")?.remove();
  });
}

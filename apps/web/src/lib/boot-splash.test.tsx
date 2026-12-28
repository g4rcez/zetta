import { expect, test } from "bun:test";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";

import { setupDom } from "../features/skills/dom-env";
import { liftBootSplash } from "./boot-splash";

setupDom();
// The page renders by itself, as in a browser: `act` would hold every step back until the end, and the order of the steps is the point.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
// The router restores the scroll position after each navigation; the test DOM has no window.scrollTo.
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens an app like ours: the start page checks the sign-in and sends the person on, and the dashboard checks it again. */
async function openApp(checkSignIn: () => Promise<void>) {
  document.body.innerHTML = '<div id="app"></div><div id="boot"></div>';
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        beforeLoad: async () => {
          await wait(20);
          throw redirect({ to: "/dashboard" });
        },
        component: () => "Public home",
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/dashboard",
        beforeLoad: checkSignIn,
        pendingMs: 0,
        pendingMinMs: 0,
        pendingComponent: () => "Checking",
        errorComponent: () => "Could not check",
        component: () => "Dashboard",
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  /** What the page said when the splash went away. */
  const uncovered: (string | null)[] = [];
  const app = document.getElementById("app")!;
  document.getElementById("boot")!.remove = function remove(this: HTMLElement) {
    uncovered.push(app.textContent);
    this.parentNode?.removeChild(this);
  };
  liftBootSplash(router);
  const reactRoot = createRoot(app);
  reactRoot.render(<RouterProvider router={router as never} />);
  await wait(200);
  const covered = document.getElementById("boot") !== null;
  reactRoot.unmount();
  return { uncovered, covered };
}

test("the splash goes away once, on the page the person ends up on", async () => {
  expect(await openApp(() => wait(40).then(() => undefined))).toEqual({
    uncovered: ["Dashboard"],
    covered: false,
  });
});

test("a sign-in check that fails uncovers the reason", async () => {
  expect(
    await openApp(async () => {
      await wait(20);
      throw new Error("offline");
    }),
  ).toEqual({ uncovered: ["Could not check"], covered: false });
});

test("while the sign-in is still being checked, the splash stays", async () => {
  expect(await openApp(() => new Promise(() => {}))).toEqual({ uncovered: [], covered: true });
});

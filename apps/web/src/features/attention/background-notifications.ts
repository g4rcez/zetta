import { mentionsUser } from "@zetta/core/mentions";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { t } from "@/i18n";
import { callPage } from "@/lib/page";

import { chatClient, type Conversation } from "../chat/chat-client";
import { artifactsApi } from "../artifacts/artifacts-api";
import { routinesQueries } from "../routines/routines-api";
import { nativeNotificationState, showNative } from "./summary";

const INTERVAL_MS = 30_000;
const HIDDEN_INTERVAL_MS = 60_000; // alerts matter most while the tab is hidden, so it keeps polling, just less often
const away = () => document.hidden || !document.hasFocus();

/**
 * Slack-style alerts for work that finished while the window was not in focus: a bot answered a chat,
 * a routine ran, an artifact was created. Polls the existing list endpoints and compares with what the
 * previous poll saw, so the first poll after load only records a baseline.
 */
export function useBackgroundNotifications() {
  const qc = useQueryClient();
  useEffect(() => {
    if (nativeNotificationState() === "unsupported") return;
    const chats = new Map<string, string>();
    // The latest write any poll has seen: a chat written after it moved up into the page since then.
    let since = "";
    const runs = new Map<string, string | null | undefined>();
    // The latest run any poll has seen: a routine that ran after it moved up into the page since then.
    let ranSince = "";
    const artifacts = new Set<string>();
    // The newest artifact any poll has seen: one older than that only moved into the page.
    let madeSince = "";
    let primed = false;
    let stopped = false;
    let polling = false;

    async function poll() {
      if (stopped || polling || nativeNotificationState() !== "granted") return;
      // In focus nobody needs an alert: send nothing. The next poll after the window loses focus starts a new baseline.
      if (!away()) {
        primed = false;
        return;
      }
      polling = true;
      try {
        // Each poll needs the answer of now to compare with the last one, so no cached value is good enough (`staleTime: 0`).
        const fresh = { staleTime: 0 };
        const [{ items: conversations }, routines, { items: list }] = await Promise.all([
          // The first page of the latest writes: whatever changed since the last poll is at its head.
          callPage<Conversation>("/api/conversations", { sort: "recent" }),
          // The page of the routines that ran last, the same way.
          qc.fetchQuery({ ...routinesQueries.recent(), ...fresh }),
          qc.fetchQuery({
            queryKey: ["artifacts", "notifications"],
            // Newest first, pins not ahead: whatever was made since the last poll is at the head of the first page.
            queryFn: () => artifactsApi.list({ pins: "mixed" }),
            ...fresh,
          }),
        ]);
        const notify = primed && away();
        const changed = conversations.filter((c) => {
          const before = chats.get(c.id);
          chats.set(c.id, c.updatedAt);
          if (!notify) return false;
          if (before !== undefined) return before !== c.updatedAt;
          // New to the page: an older chat that was written again, not one created since.
          return c.updatedAt > since && !!c.createdAt && c.createdAt <= since;
        });
        for (const c of conversations) if (c.updatedAt > since) since = c.updatedAt;
        // Only the newest message of each. Not through the chat's cache: that would read every page it holds.
        const newest = await Promise.all(changed.map((c) => chatClient.latestMessages(c.id, 1)));
        for (const [i, c] of changed.entries()) {
          const last = newest[i]!.items.at(-1);
          // A reply that calls `@user` already raised its own attention card, and that card notifies.
          if (
            last?.role === "assistant" &&
            last.status === "complete" &&
            last.content.trim() &&
            !mentionsUser(last.content)
          )
            showNative(
              c.title || t("attention:newReply"),
              last.content,
              `chat-${c.id}`,
              `/chat/${c.id}`,
            );
        }
        for (const r of routines.items) {
          const before = runs.get(r.id);
          runs.set(r.id, r.lastRunAt);
          // New to a page that does not hold them all: it ran since the last read, or it only moved up.
          const ran =
            before !== undefined
              ? before !== r.lastRunAt
              : !!routines.nextCursor && !!r.lastRunAt && r.lastRunAt > ranSince;
          // A failed run raised a decision card in Inbox, and that card notifies: a second alert would say it twice.
          if (notify && r.status !== "failed" && r.lastRunAt && ran)
            showNative(
              t("attention:routineRan", { title: r.title }),
              "",
              `routine-${r.id}-${r.lastRunAt}`,
              "/routines",
            );
        }
        for (const r of routines.items)
          if (r.lastRunAt && r.lastRunAt > ranSince) ranSince = r.lastRunAt;
        for (const a of list) {
          if (notify && !artifacts.has(a.id) && a.createdAt > madeSince)
            showNative(
              t("attention:artifactReady", { title: a.title }),
              a.description,
              `artifact-${a.id}`,
              `/artifacts/${a.id}`,
            );
          artifacts.add(a.id);
        }
        for (const a of list) if (a.createdAt > madeSince) madeSince = a.createdAt;
        primed = true;
      } catch {
        /* signed out or offline: try again on the next tick */
      } finally {
        polling = false;
      }
    }
    // The baseline is taken when the window goes away, so a change in the first seconds away still raises an alert.
    const onAway = () => void poll();
    window.addEventListener("blur", onAway);
    document.addEventListener("visibilitychange", onAway);
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      await poll();
      if (!stopped)
        timer = setTimeout(() => void loop(), document.hidden ? HIDDEN_INTERVAL_MS : INTERVAL_MS);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("blur", onAway);
      document.removeEventListener("visibilitychange", onAway);
    };
  }, [qc]);
}

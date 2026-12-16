import { queryOptions } from "@tanstack/react-query";
import type { AttentionMark } from "@zetta/core/attention-kinds";
import type { BriefSchedule } from "@zetta/core/brief";
import { call } from "../chat/chat-client";

/** `GET /api/brief/schedule`: the person's schedule and the timezone it is read in. */
export type BriefScheduleView = { schedule: BriefSchedule; timezone: string };
/** `GET /api/bots/:id/raising`: what this person marked worth raising for one bot, and whether it raises everyday items. */
export type RaisingView = {
  lines: string[];
  state: "on" | "paused";
  limits: { lines: number; lineChars: number };
};

export const briefQueries = {
  schedule: () =>
    queryOptions({
      queryKey: ["brief", "schedule"] as const,
      queryFn: () => call<BriefScheduleView>("/api/brief/schedule"),
    }),
  raising: (botId: string) =>
    queryOptions({
      queryKey: ["brief", "raising", botId] as const,
      queryFn: () => call<RaisingView>(`/api/bots/${botId}/raising`),
    }),
};

export const briefApi = {
  saveSchedule: (s: BriefSchedule) => call<BriefScheduleView>("/api/brief/schedule", "PUT", s),
  /** Marks a card a bot raised. `paused`: the bot stopped raising everyday items because of it. */
  mark: (cardId: string, mark: AttentionMark) =>
    call<{ ok: true; mark: AttentionMark; paused: boolean }>(
      `/api/attention/${cardId}/feedback`,
      "POST",
      { mark },
    ),
  saveRaising: (botId: string, lines: string[]) =>
    call<RaisingView>(`/api/bots/${botId}/raising`, "PUT", { lines }),
  resumeRaising: (botId: string) =>
    call<{ ok: true }>(`/api/bots/${botId}/raising/resume`, "POST", {}),
};

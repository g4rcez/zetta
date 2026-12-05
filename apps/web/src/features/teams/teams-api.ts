import { queryOptions } from "@tanstack/react-query";
import type { AvatarValue } from "@zetta/core/avatar";

import { call } from "../chat/chat-client";
import { fetchAllPages, pageInfiniteOptions } from "@/lib/page";
import { STATIC } from "@/lib/query-policy";

/** Past this many bots a team still works, but every turn carries more context (see TEAM_SIZE_WARNING_KEY). */
export const TEAM_SIZE_WARNING_AT = 6;
export const TEAM_SIZE_WARNING_KEY = "teams:sizeWarning";
export const TEAM_KINDS = ["chief", "member"] as const;
export type TeamKind = (typeof TEAM_KINDS)[number];
export const TEAM_ROLE_COLORS = [
  "slate",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
] as const;
export type TeamRoleColor = (typeof TEAM_ROLE_COLORS)[number];
export const TEAM_ROLE_ICONS = [
  "user",
  "magnifying-glass",
  "code",
  "pencil",
  "check-circle",
  "palette",
  "chart-bar",
  "bug",
  "compass",
  "shield",
] as const;
export type TeamRoleIcon = (typeof TEAM_ROLE_ICONS)[number];
export type TeamRoleInput = {
  name: string;
  description: string;
  color: TeamRoleColor;
  icon: TeamRoleIcon;
};
export type TeamRole = TeamRoleInput & { id: string };
export type TeamBox = { x: number; y: number; w: number; h: number };
export type TeamPoint = { x: number; y: number };
export type TeamMember = {
  botId: string;
  name: string;
  kind: TeamKind;
  roleId: string | null;
  /** The role's name, empty without a role. */
  role: string;
  canvas: TeamPoint;
};
export type Team = {
  id: string;
  name: string;
  goal: string;
  /** Shared by every room of the team. */
  context: string;
  canvas: TeamBox;
  version: number;
  members: TeamMember[];
};
export type TeamSave = {
  expectedVersion: number;
  name: string;
  goal: string;
  /** Left out: the team's context stays as it is. */
  context?: string;
  canvas: TeamBox;
  members: Omit<TeamMember, "name" | "role">[];
};

/** `title` is the person's job title, else the title of their seat in the company chart; empty when neither is written. */
export type TeamPerson = {
  userId: string;
  name: string;
  role: "owner" | "member";
  avatar?: AvatarValue | null;
  title?: string;
};
export type TeamCandidate = {
  userId: string;
  name: string;
  avatar?: AvatarValue | null;
  title?: string;
};

/** What narrows the list of teams: `q` is any part of the name, `botId` keeps the teams that bot is in. */
export type TeamFilter = { q?: string; botId?: string };

export const teamsApi = {
  /** Roles fill a short select: the whole set. */
  roles: () => fetchAllPages<TeamRole>("/api/team-roles"),
  createRole: (v: TeamRoleInput) =>
    call<{ role: TeamRole }>("/api/team-roles", "POST", v).then((r) => r.role),
  updateRole: (id: string, v: TeamRoleInput) =>
    call<{ role: TeamRole }>(`/api/team-roles/${id}`, "PUT", v).then((r) => r.role),
  deleteRole: (id: string) => call(`/api/team-roles/${id}`, "DELETE"),
  /** Every team. Only for the canvas, which draws the whole graph and saves each team from what it holds. */
  all: () => fetchAllPages<Team>("/api/teams"),
  get: (id: string) => call<{ team: Team }>(`/api/teams/${id}`).then((r) => r.team),
  create: (name: string, canvas: TeamBox) =>
    call<{ team: Team }>("/api/teams", "POST", { name, canvas }).then((r) => r.team),
  save: (id: string, v: TeamSave) =>
    call<{ team: Team }>(`/api/teams/${id}`, "PUT", v).then((r) => r.team),
  archive: (id: string) => call(`/api/teams/${id}`, "DELETE"),
  /** The team's chat: its open room, or a new one. Opening it does not wake the chief. */
  chat: (id: string) =>
    call<{ discussionId: string }>(`/api/teams/${id}/chat`, "POST").then((r) => r.discussionId),
  addPerson: (id: string, userId: string) =>
    call<{ people: TeamPerson[] }>(`/api/teams/${id}/people`, "POST", { userId }).then(
      (r) => r.people,
    ),
  removePerson: (id: string, userId: string) =>
    call<{ people: TeamPerson[] }>(
      `/api/teams/${id}/people/${encodeURIComponent(userId)}`,
      "DELETE",
    ).then((r) => r.people),
  startRoom: (id: string, v: { title: string; firstMessage?: string; goal?: string }) =>
    call<{ discussionId: string }>(`/api/teams/${id}/rooms`, "POST", v).then((r) => r.discussionId),
};

/** Every key starts with "teams": invalidating `["teams"]` refreshes the lists, one team and its people. */
export const teamsQueries = {
  list: ({ q, botId }: TeamFilter = {}) => {
    // The server takes at most 100 characters of a search.
    const search = q?.slice(0, 100) || undefined;
    return {
      ...pageInfiniteOptions<Team>(["teams", "list", { q: search, botId }], "/api/teams", {
        q: search,
        botId,
      }),
      ...STATIC,
    };
  },
  all: () => queryOptions({ queryKey: ["teams", "all"], queryFn: () => teamsApi.all(), ...STATIC }),
  roles: () =>
    queryOptions({ queryKey: ["teams", "roles"], queryFn: () => teamsApi.roles(), ...STATIC }),
  detail: (id: string) =>
    queryOptions({ queryKey: ["teams", id], queryFn: () => teamsApi.get(id) }),
  people: (id: string) =>
    pageInfiniteOptions<TeamPerson>(["teams", id, "people"], `/api/teams/${id}/people`),
  /** `q` is any part of the name; 100 at a time, the most a picker can show without asking again. */
  candidates: (id: string, q = "") =>
    pageInfiniteOptions<TeamCandidate>(
      ["teams", id, "candidates", q],
      `/api/teams/${id}/candidates`,
      { q, limit: 100 },
    ),
};

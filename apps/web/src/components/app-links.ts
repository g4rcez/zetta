import {
  SquaresFourIcon,
  CalendarDotsIcon,
  BellIcon,
  CalendarIcon,
  FileArchiveIcon,
  GaugeIcon,
  KanbanIcon,
  ChatsIcon,
  DevicesIcon,
  TreeStructureIcon,
  PlugIcon,
  HashIcon,
  BrainIcon,
  LightningIcon,
  CodeIcon,
  AppWindowIcon,
  FolderSimpleIcon,
  UsersThreeIcon,
  UserCircleIcon,
  RobotIcon,
  LightbulbIcon,
  EnvelopeSimpleIcon,
  HourglassMediumIcon,
  HardDrivesIcon,
  PaintBrushIcon,
  ChartBarIcon,
  FilmSlateIcon,
  FolderIcon,
  PlugsConnectedIcon,
  HandshakeIcon,
} from "@phosphor-icons/react";

/** Main rail destinations, in rail order (the command palette binds Alt+1… to them in this order). Each `group` is one contiguous run, rendered as a labelled section. */
export const appLinks = [
  {
    id: "chat",
    to: "/chat/{-$chatId}",
    group: "Work",
    labelKey: "shell:links.chat",
    icon: ChatsIcon,
  },
  { id: "rooms", to: "/rooms", group: "Work", labelKey: "shell:links.rooms", icon: HashIcon },
  {
    id: "calendar",
    to: "/agenda",
    group: "Work",
    labelKey: "shell:links.calendar",
    icon: CalendarIcon,
  },
  { id: "inbox", to: "/catch-up", group: "Work", labelKey: "shell:links.inbox", icon: BellIcon },
  {
    id: "studio",
    to: "/studio",
    group: "Build",
    labelKey: "shell:links.studio",
    icon: SquaresFourIcon,
  },
  {
    id: "routines",
    to: "/routines",
    group: "Build",
    labelKey: "shell:links.routines",
    icon: CalendarDotsIcon,
  },
  {
    id: "plugins",
    to: "/studio/$tab",
    params: { tab: "plugins" },
    group: "Build",
    labelKey: "shell:links.plugins",
    icon: PlugIcon,
  },
  {
    id: "computer",
    to: "/studio/$tab",
    params: { tab: "computer" },
    group: "Build",
    labelKey: "shell:links.computer",
    icon: DevicesIcon,
  },
  {
    id: "dashboard",
    to: "/dashboard",
    group: "Oversee",
    labelKey: "shell:links.dashboard",
    icon: GaugeIcon,
  },
  { id: "tasks", to: "/tasks", group: "Oversee", labelKey: "shell:links.tasks", icon: KanbanIcon },
  {
    id: "teams",
    to: "/teams",
    group: "Oversee",
    labelKey: "shell:links.teams",
    icon: TreeStructureIcon,
  },
  {
    id: "artifacts",
    to: "/artifacts",
    group: "Oversee",
    labelKey: "shell:links.artifacts",
    icon: FileArchiveIcon,
  },
  // Last, so adding it did not move the Alt+N hotkeys of the pages above. The sidebar shows it in its fixed block.
  {
    id: "memory",
    to: "/memory",
    group: "Oversee",
    labelKey: "shell:links.memory",
    icon: BrainIcon,
  },
  // Also last, for the same reason. The sidebar shows it under More, next to Plugins.
  {
    id: "skills",
    to: "/skills",
    group: "Build",
    labelKey: "shell:links.skills",
    icon: LightningIcon,
  },
  // Last again, so the Alt+N hotkeys above do not move. The sidebar shows it under More.
  {
    id: "playground",
    to: "/playground",
    group: "Build",
    labelKey: "shell:links.playground",
    icon: CodeIcon,
  },
  // Last again, so the Alt+N hotkeys above do not move. The sidebar shows it under More, after Skills.
  { id: "apps", to: "/apps", group: "Build", labelKey: "shell:links.apps", icon: AppWindowIcon },
  // Last again, so the Alt+N hotkeys above do not move. The sidebar shows it in its fixed block, after Tasks.
  {
    id: "projects",
    to: "/projects",
    group: "Oversee",
    labelKey: "shell:links.projects",
    icon: FolderSimpleIcon,
  },
  // Last again, so the Alt+N hotkeys above do not move. The sidebar shows it under More, next to Teams.
  {
    id: "organization",
    to: "/organization",
    group: "Oversee",
    labelKey: "shell:links.organization",
    icon: UsersThreeIcon,
  },
  // Last again. The sidebar shows it under More, after Organization.
  {
    id: "people",
    to: "/people",
    group: "Oversee",
    labelKey: "shell:links.people",
    icon: UserCircleIcon,
  },
  // Last again. The sidebar shows it under More, before Teams.
  { id: "bots", to: "/bots", group: "Build", labelKey: "shell:links.bots", icon: RobotIcon },
  // Last again, so the Alt+N hotkeys above do not move. The sidebar shows it under More, after Skills.
  {
    id: "lessons",
    to: "/lessons",
    group: "Build",
    labelKey: "shell:links.lessons",
    icon: LightbulbIcon,
  },
  // Last again. The sidebar shows it under More, after Memory.
  {
    id: "mail",
    to: "/mail",
    group: "Work",
    labelKey: "shell:links.mail",
    icon: EnvelopeSimpleIcon,
  },
  // Last again. The sidebar shows it under Tools, after Mail.
  {
    id: "ai-limits",
    to: "/ai-limits",
    group: "Oversee",
    labelKey: "shell:links.aiLimits",
    icon: HourglassMediumIcon,
  },
  // Last again. Only for whoever runs the server: the launcher and the command palette leave it out for everybody else.
  {
    id: "server",
    to: "/server",
    group: "Oversee",
    labelKey: "shell:links.server",
    icon: HardDrivesIcon,
    adminOnly: true,
  },
  // Last again. The sidebar shows it under Build, after Computer.
  {
    id: "canvas",
    to: "/canvas",
    group: "Build",
    labelKey: "shell:links.canvas",
    icon: PaintBrushIcon,
  },
  // Last again. The sidebar shows it under Tools, after AI limits; the account menu links it too.
  {
    id: "usage",
    to: "/usage",
    group: "Oversee",
    labelKey: "shell:links.usage",
    icon: ChartBarIcon,
  },
  // Last again, so the Alt+N hotkeys above do not move. The sidebar shows it under Work, after Projects.
  {
    id: "reviews",
    to: "/reviews",
    group: "Work",
    labelKey: "shell:links.reviews",
    icon: FilmSlateIcon,
  },
  // Last again, so no hotkey above moves.
  {
    id: "portals",
    to: "/portals",
    group: "Work",
    labelKey: "shell:links.portals",
    icon: HandshakeIcon,
  },
  // Last again, so no hotkey above moves.
  {
    id: "drive",
    to: "/drive",
    group: "Work",
    labelKey: "shell:links.drive",
    icon: FolderIcon,
  },
  {
    id: "connected-apps",
    to: "/connected-apps",
    group: "Build",
    labelKey: "shell:links.connectedApps",
    icon: PlugsConnectedIcon,
  },
] as const;

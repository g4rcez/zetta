/** The two-line row of a bot or a room: a 38px picture, the name and time, then what happened last (DESIGN.md "Sidebar structure"). */
export const conversationRow =
  "flex h-14.5 w-full min-w-0 items-center gap-3 rounded-xl px-2.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none";
export const conversationRowIdle = "hover:bg-sidebar-accent/60";
export const conversationRowCurrent = "bg-sidebar-accent";
/** The footer's rows, with their icon centred under the pictures above. */
export const sidebarFooterRow =
  "flex h-9 w-full min-w-0 items-center gap-3 rounded-lg px-2.5 text-left text-sm font-medium transition-colors hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring";
export const sidebarFooterSlot = "grid w-9.5 shrink-0 place-items-center";

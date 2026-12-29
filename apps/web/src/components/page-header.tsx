import type { Icon } from "@phosphor-icons/react";
import { cn } from "@zetta/ui/lib/utils";
import type { ReactNode } from "react";

/** How wide a page's content runs. One scale for the whole app, so a title sits where the eye expects it. */
const WIDTH = {
  /** Lists, grids and dashboards of things. */
  list: "max-w-6xl",
  /** One column of rows, such as people or notes: wide enough for a row, narrow enough to scan. */
  column: "max-w-4xl",
  /** A form or a reading page: a column that keeps lines short. */
  form: "max-w-3xl",
} as const;

export type PageWidth = keyof typeof WIDTH;

/** The scrolling page body every page of the app sits in: the same padding and the same widths. */
export function PageFrame({
  width = "list",
  children,
}: {
  width?: PageWidth;
  children: ReactNode;
}) {
  return (
    <div className="h-full overflow-y-auto">
      <div className={cn("mx-auto w-full min-w-0 space-y-6 p-4 md:p-8", WIDTH[width])}>
        {children}
      </div>
    </div>
  );
}

/** The top of a page: icon tile, title, one line saying what the page is for, and the page's main action on the right. */
export function PageHeader({
  icon: PageIcon,
  title,
  lede,
  actions,
}: {
  icon: Icon;
  title: ReactNode;
  lede?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start gap-x-3 gap-y-3 border-b pb-5">
      <span
        aria-hidden="true"
        className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
      >
        <PageIcon className="size-5" />
      </span>
      <div className="min-w-0 flex-1 basis-64">
        <h1 className="text-2xl text-balance">{title}</h1>
        {lede ? <p className="text-sm text-pretty text-muted-foreground">{lede}</p> : null}
      </div>
      {actions ? <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

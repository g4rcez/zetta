import type { ComponentProps, ReactElement } from "react";

import { ActionHint } from "@/components/action-hint";

/**
 * Hover and focus hint with a title and a description. `children` is the element that shows it. It passes the extra props and the
 * `ref` on, so it can be the trigger of a `Menu` with `asChild`.
 */
export function Hint({
  title,
  description,
  children,
  ...rest
}: {
  title: string;
  description: string;
  children: ReactElement;
} & Omit<ComponentProps<typeof ActionHint>, "label" | "children">) {
  return (
    <ActionHint
      {...rest}
      label={
        <span className="flex flex-col items-start gap-0.5">
          <span className="font-medium">{title}</span>
          <span className="opacity-70">{description}</span>
        </span>
      }
    >
      {children}
    </ActionHint>
  );
}

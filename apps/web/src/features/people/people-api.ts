import { queryOptions } from "@tanstack/react-query";
import type { AvatarValue } from "@zetta/core/avatar";

import { callPage, pageInfiniteOptions } from "@/lib/page";

/**
 * A member as other members see them: the lines they wrote about themselves, never an email. `title` is what to show under the name: the
 * job title, else the title of their seat in the company chart, else empty.
 */
export type Person = {
  userId: string;
  name: string;
  avatar: AvatarValue | null;
  jobTitle: string;
  title: string;
  department: string;
  about: string;
  contact: string;
};

export const peopleQueries = {
  /** Members, narrowed by `q` (name, title or department). Every key starts with "people": one invalidation refreshes them all. */
  list: (q = "") => pageInfiniteOptions<Person>(["people", q], "/api/people", { q }),
  /** One member by id; null when that person is not a member. */
  one: (userId: string) =>
    queryOptions({
      queryKey: ["people", "user", userId],
      queryFn: () =>
        callPage<Person>("/api/people", { userId }).then((page) => page.items[0] ?? null),
    }),
};

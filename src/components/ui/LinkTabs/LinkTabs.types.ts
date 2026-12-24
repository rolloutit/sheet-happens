import type { Route } from "next";

export type LinkTabsItem<Id extends string = string> = {
  id: Id;
  label: string;
  href: Route;
};

export type LinkTabsProps<Id extends string = string> = {
  /** Names the navigation for a screen reader. */
  label: string;
  items: readonly LinkTabsItem<Id>[];
  current: NoInfer<Id>;
  /** `pill` sits among other controls, `bar` is the main tab bar of a page. */
  variant?: "pill" | "bar";
  className?: string;
};

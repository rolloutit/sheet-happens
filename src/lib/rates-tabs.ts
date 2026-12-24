import type { Route } from "next";

/** The lists on the admin rates page, in the order of their tabs. The value is what the URL says. */
export const ratesTabs = ["hourly-rates", "client-rates", "orders", "salaries"] as const;
export type RatesTab = (typeof ratesTabs)[number];

/** Links from before the tabs, and those to one person's rates, name none: they mean the first. */
export function readRatesTab(value: string | string[] | undefined): RatesTab {
  return ratesTabs.find((tab) => tab === value) ?? ratesTabs[0];
}

export function ratesHref(tab: RatesTab, params: Record<string, string> = {}) {
  return `/admin/rates?${new URLSearchParams({ tab, ...params })}` as Route;
}

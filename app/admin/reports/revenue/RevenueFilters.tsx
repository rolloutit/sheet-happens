"use client";

import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";

import { Button } from "@/src/components/ui/Button";
import { Combobox } from "@/src/components/ui/Combobox";
import { MonthPicker } from "@/src/components/ui/MonthPicker";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import type { ReportFilterOption, ReportFilterOptions } from "@/src/server/reports";

export type RevenueFiltersProps = {
  /** The report the filters belong to. */
  path: "/admin/reports/revenue" | "/admin/reports/margin";
  from: string;
  to: string;
  projectIds: readonly string[];
  projectGroupIds: readonly string[];
  memberIds: readonly string[];
  options: ReportFilterOptions;
  presets: readonly {
    id: "lastMonth" | "thisMonth" | "thisYear" | "lastYear";
    from: string;
    to: string;
  }[];
};

/** Months and scope. A plain GET form, so a filtered report has an address of its own. */
export function RevenueFilters(props: RevenueFiltersProps) {
  const { path, from, to, projectIds, projectGroupIds, memberIds, options, presets } = props;
  const t = useTranslations("RevenueReport.filters");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const scopes = [
    { name: "project", values: projectIds, options: options.projects },
    { name: "group", values: projectGroupIds, options: options.projectGroups },
    { name: "member", values: memberIds, options: options.members },
  ] as const;

  const current = presets.find((preset) => preset.from === from && preset.to === to);

  function presetHref(preset: { from: string; to: string }) {
    const params = new URLSearchParams({ from: preset.from, to: preset.to });
    for (const { name, values } of scopes) for (const value of values) params.append(name, value);
    return `${path}?${params}` as Route;
  }

  return (
    <form
      // The pickers keep their own state, so a new address has to build them again.
      key={[from, to, ...scopes.map(({ values }) => values.join())].join("|")}
      action={path}
      className="grid gap-3 rounded-[var(--radius-lg)] border border-border bg-card px-4 py-4 shadow-soft"
    >
      <div className="flex flex-wrap items-center gap-2">
        {presets.map((preset) => {
          // In January "this month" and "this year" are the same, and one of them is enough.
          const active = preset === current;
          return (
            <Button key={preset.id} asChild size="sm" variant={active ? "primary" : "soft"}>
              <Link href={presetHref(preset)} aria-current={active ? "true" : undefined}>
                {t(`presets.${preset.id}`)}
              </Link>
            </Button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <MonthPicker
          id="revenue-from"
          name="from"
          label={t("from")}
          locale={locale}
          defaultValue={from}
          clearable={false}
          labels={pickerLabels.month}
          className="w-[10.75rem]"
        />
        <span className="text-muted-foreground" aria-hidden="true">
          –
        </span>
        <MonthPicker
          id="revenue-to"
          name="to"
          label={t("to")}
          locale={locale}
          defaultValue={to}
          clearable={false}
          labels={pickerLabels.month}
          className="w-[10.75rem]"
        />
        {scopes.map((scope) => (
          <Combobox
            multiple
            key={scope.name}
            id={`revenue-${scope.name}`}
            name={scope.name}
            label={t(scope.name)}
            placeholder={t(`${scope.name}All`)}
            defaultValue={scope.values}
            labels={pickerLabels.combobox}
            className="w-full sm:w-[15rem]"
            options={toOptions(scope.options)}
          />
        ))}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button type="submit" variant="soft">
            {t("apply")}
          </Button>
          <Button asChild variant="ghost">
            <Link href={path}>{t("clear")}</Link>
          </Button>
        </div>
      </div>
    </form>
  );
}

function toOptions(options: readonly ReportFilterOption[]) {
  return options.map(({ value, label, caption }) => ({
    ...{ value, label },
    meta: caption ?? undefined,
  }));
}

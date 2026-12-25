"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { MonthPicker } from "@/src/components/ui/MonthPicker";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { quickMonthHref } from "@/src/lib/quick-routes";

/** Opens another month. QUiCK is asked again for it, which can take a few seconds. */
export function QuickMonthPicker({
  path,
  month,
  max,
}: {
  /** The page it is on. */
  path: Parameters<typeof quickMonthHref>[0];
  month: string;
  max: string;
}) {
  const t = useTranslations("QuickSplit");
  const locale = useLocale();
  const router = useRouter();
  const pickerLabels = usePickerLabels();
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex flex-wrap items-center gap-3">
      <MonthPicker
        id="quick-month"
        label={t("month")}
        locale={locale}
        value={month}
        max={max}
        clearable={false}
        disabled={pending}
        labels={pickerLabels.month}
        className="w-[12rem]"
        onValueChange={(value) => {
          if (value && value !== month)
            startTransition(() => router.push(quickMonthHref(path, value)));
        }}
      />
      <span role="status" className="text-sm text-muted-foreground">
        {pending ? t("loading") : ""}
      </span>
    </div>
  );
}

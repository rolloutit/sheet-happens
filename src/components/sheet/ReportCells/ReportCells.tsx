"use client";

import { useTranslations } from "next-intl";

import type { ProjectColorToken } from "@/src/lib/project-colors";
import { Badge } from "../../ui/Badge";
import { ProjectColorSwatch } from "../../ui/ProjectColorSwatch";
import type { ReportFigureProps, ReportProjectProps } from "./ReportCells.types";

/** What a row of a money report is about. */
export function ReportSubject({ children }: { children: string }) {
  return <span className="font-ui text-sm font-semibold text-foreground">{children}</span>;
}

export function ReportProject({
  projectName,
  projectColorToken,
  billingType,
  isInternal,
}: ReportProjectProps) {
  const t = useTranslations("RevenueReport");

  return (
    <span className="flex flex-wrap items-center gap-2">
      <ProjectColorSwatch colorToken={projectColorToken as ProjectColorToken} size="sm" />
      <ReportSubject>{projectName}</ReportSubject>
      {billingType === "FIXED_FEE" ? <Badge tone="info">{t("fixedFee")}</Badge> : null}
      {isInternal ? <Badge tone="neutral">{t("internal")}</Badge> : null}
    </span>
  );
}

/** A number in a table: lined up, and never broken in two. */
export function ReportFigure({ children, tone = "default" }: ReportFigureProps) {
  const color = {
    default: "text-foreground",
    muted: "text-muted-foreground",
    warning: "text-warning",
    danger: "text-destructive",
  }[tone];
  return <span className={`whitespace-nowrap text-sm tabular-nums ${color}`}>{children}</span>;
}

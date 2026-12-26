import { Loader2 } from "lucide-react";

import { Skeleton } from "@/src/components/ui/Skeleton";
import { cn } from "@/src/lib/utils";
import type { ReportLoadingProps } from "./ReportLoading.types";

/** Stands where a report will be while its data is on the way, like when another system is asked. */
export function ReportLoading({ label, className }: ReportLoadingProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn(
        "grid gap-4 rounded-[var(--radius-lg)] border border-border bg-card px-4 py-4 shadow-soft",
        className,
      )}
    >
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
        {label}
      </p>
      <Skeleton variant="table" lines={5} aria-hidden="true" />
    </div>
  );
}

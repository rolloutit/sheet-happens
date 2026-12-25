import { cn } from "@/src/lib/utils";
import type { AttentionBadgeProps } from "./AttentionBadge.types";

/** A round "!" inside a link or button whose destination holds something to decide. */
export function AttentionBadge({ label, className, ...props }: AttentionBadgeProps) {
  return (
    <span
      className={cn(
        "inline-grid size-[18px] shrink-0 place-items-center rounded-full bg-warning font-ui text-xs font-bold leading-none text-warning-foreground [text-shadow:none]",
        className,
      )}
      title={label}
      {...props}
    >
      <span aria-hidden="true">!</span>
      <span className="sr-only">, {label}</span>
    </span>
  );
}

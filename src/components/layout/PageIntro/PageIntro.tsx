import { cn } from "@/src/lib/utils";
import type { PageIntroProps } from "./PageIntro.types";

/** The first row of a signed-in page, under the header that already names it. */
export function PageIntro({ eyebrow, title, description, actions, className }: PageIntroProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-4 sm:flex-row sm:justify-between",
        title ? "sm:items-end" : "sm:items-center",
        className,
      )}
    >
      <div className="grid min-w-0 gap-1">
        {eyebrow ? (
          <p className="font-ui text-xs font-semibold uppercase tracking-[0.14em] text-accent">
            {eyebrow}
          </p>
        ) : null}
        {title ? (
          <h1 className="text-2xl font-semibold tracking-tight break-words text-foreground">
            {title}
          </h1>
        ) : null}
        {description ? (
          <p className="max-w-2xl text-sm leading-6 text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {/* From `xl` on the description gives way, so the figures and buttons stay on one line. */}
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 xl:shrink-0">{actions}</div>
      ) : null}
    </div>
  );
}

import { cva } from "class-variance-authority";

/**
 * A day cell of the grid. Adjacent-month days are striped and their content faded; today is
 * outlined; weekend columns sit on a faint wash so the narrow pair reads as one block. A public
 * holiday takes the leave calendar's rose wash, which is kept for holidays alone.
 */
export const monthCalendarCellVariants = cva(
  [
    "group/cell relative flex min-h-[7.75rem] min-w-0 flex-col items-stretch gap-1 border-b border-r border-border px-1 py-1.5 text-left xl:px-1.5",
    "transition-colors duration-[var(--duration-micro)] hover:bg-accent-soft/40",
    "focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
  ],
  {
    variants: {
      period: {
        current: "",
        adjacent:
          "bg-[repeating-linear-gradient(135deg,color-mix(in_srgb,var(--muted)_70%,transparent)_0_6px,transparent_6px_12px)]",
      },
      weekend: {
        true: "",
        false: "",
      },
      today: {
        true: "shadow-[inset_0_0_0_2px_var(--primary)]",
        false: "",
      },
      holiday: {
        true: "",
        false: "",
      },
    },
    compoundVariants: [
      { period: "current", weekend: true, holiday: false, className: "bg-muted/35" },
      {
        period: "current",
        holiday: true,
        className: "bg-[color-mix(in_srgb,var(--destructive-soft)_55%,var(--card))]",
      },
    ],
    defaultVariants: {
      period: "current",
      weekend: false,
      today: false,
      holiday: false,
    },
  },
);

/** A phone day row: one button, header line over its chips. */
export const monthCalendarRowVariants = cva(
  [
    "flex w-full min-w-0 flex-col items-stretch gap-1.5 px-3 py-2.5 text-left",
    "transition-colors duration-[var(--duration-micro)] hover:bg-accent-soft/40",
    "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
  ],
  {
    variants: {
      today: {
        true: "bg-accent-soft/30",
        false: "",
      },
    },
    defaultVariants: {
      today: false,
    },
  },
);

import { cva } from "class-variance-authority";

export const billableToggleVariants = cva(
  "inline-flex h-9 shrink-0 items-center justify-center gap-2 border text-sm font-medium transition-colors duration-[var(--duration-micro)] disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      variant: {
        icon: "w-9 rounded-full",
        labelled: "rounded-[var(--radius-md)] px-3",
      },
      billable: {
        true: "border-accent-line bg-accent-soft text-accent",
        false: "border-dashed border-border-strong bg-transparent text-muted-foreground",
      },
    },
    defaultVariants: { variant: "icon", billable: true },
  },
);

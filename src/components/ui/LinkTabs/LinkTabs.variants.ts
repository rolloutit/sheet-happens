import { cva } from "class-variance-authority";

export const linkTabsVariants = cva("", {
  variants: {
    variant: {
      pill: "inline-flex max-w-full flex-wrap justify-self-start rounded-[1.375rem] bg-secondary p-1",
      // Two columns on a phone, so four long labels stay in view; one row from there up.
      bar: "grid w-full grid-cols-2 sm:flex sm:flex-wrap sm:gap-x-2",
    },
  },
  defaultVariants: { variant: "pill" },
});

export const linkTabVariants = cva("inline-flex items-center font-semibold transition", {
  variants: {
    variant: {
      pill: "min-h-9 rounded-[var(--radius-pill)] px-4 font-body text-sm",
      // Each tab draws its piece of the line, so the line also closes every row that wraps.
      bar: "min-h-12 justify-center border-b-2 px-2 py-2 text-center font-body text-sm leading-tight sm:px-4 sm:text-base",
    },
    active: { true: "", false: "text-muted-foreground hover:text-foreground" },
  },
  compoundVariants: [
    { variant: "pill", active: true, className: "bg-primary text-primary-foreground shadow-soft" },
    { variant: "bar", active: true, className: "border-primary text-foreground" },
    {
      variant: "bar",
      active: false,
      className: "border-border hover:border-muted-foreground sm:border-transparent",
    },
  ],
  defaultVariants: { variant: "pill", active: false },
});

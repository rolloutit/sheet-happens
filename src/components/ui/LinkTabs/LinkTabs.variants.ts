import { cva } from "class-variance-authority";

export const linkTabsVariants = cva("", {
  variants: {
    variant: {
      pill: "inline-flex max-w-full flex-wrap justify-self-start rounded-[1.375rem] bg-secondary p-1",
      // Two columns until four long labels fit in one row, so none is out of view.
      bar: "grid w-full grid-cols-2 md:flex md:flex-wrap md:gap-x-1 xl:gap-x-2",
    },
  },
  defaultVariants: { variant: "pill" },
});

export const linkTabVariants = cva("relative inline-flex items-center font-semibold transition", {
  variants: {
    variant: {
      pill: "min-h-9 rounded-[var(--radius-pill)] px-4 font-body text-sm",
      // Each tab draws its piece of the line, so the line also closes every row that wraps. The focus
      // ring is inside the tab, because a bar that sticks has the page header right on top of it.
      bar: "min-h-12 justify-center border-b-2 px-2 py-2 text-center font-body text-sm leading-tight focus-visible:-outline-offset-4 md:px-3 md:text-base xl:px-4",
    },
    active: { true: "", false: "text-muted-foreground hover:text-foreground" },
  },
  compoundVariants: [
    { variant: "pill", active: true, className: "bg-primary text-primary-foreground shadow-soft" },
    { variant: "bar", active: true, className: "border-primary text-foreground" },
    {
      variant: "bar",
      active: false,
      className: "border-border hover:border-muted-foreground md:border-transparent",
    },
  ],
  defaultVariants: { variant: "pill", active: false },
});

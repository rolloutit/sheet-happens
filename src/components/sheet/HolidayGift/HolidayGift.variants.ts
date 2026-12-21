import { cva } from "class-variance-authority";

// The box is the one surface in the app that is allowed to be festive. Its wrapping paper, ribbon
// and bow are drawn in `app/globals.css` (`.holiday-gift-*`) because they are pseudo-element
// shapes and keyframes, not utilities; the variant only says which of the two moments is showing.
export const holidayGiftBoxVariants = cva(
  "holiday-gift-box relative isolate h-36 overflow-hidden rounded-[var(--radius-lg)] border border-border sm:h-40",
  {
    variants: {
      state: {
        wrapped: "holiday-gift-box--wrapped",
        unwrapped: "holiday-gift-box--unwrapped",
      },
    },
    defaultVariants: {
      state: "wrapped",
    },
  },
);

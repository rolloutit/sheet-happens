import type { VariantProps } from "class-variance-authority";
import type { ReactNode } from "react";

import type { holidayGiftBoxVariants } from "./HolidayGift.variants";

export type HolidayGiftState = NonNullable<VariantProps<typeof holidayGiftBoxVariants>["state"]>;

export type HolidayGiftProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the closed box says: who it is for, and the button that opens it. */
  wrapped: {
    eyebrow: string;
    title: string;
    body: string;
    unwrapLabel: string;
  };
  /** What is inside: the feature being handed over. */
  gift: {
    title: string;
    body: string;
    highlights: readonly string[];
    signature: string;
  };
  /** Shown under the unwrapped gift, typically a link to the feature itself. */
  actions?: ReactNode;
  closeLabel: string;
  /**
   * `falling` drops Christmas figures across the whole screen behind the box; `still` leaves the
   * screen calm. `prefers-reduced-motion` and the resource saver hide the figures either way.
   */
  figures?: "falling" | "still";
  /** Where the box starts each time it opens. A replay can start already unwrapped. */
  defaultState?: HolidayGiftState;
  onUnwrap?: () => void;
};

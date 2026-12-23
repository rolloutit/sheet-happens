import type { HTMLAttributes } from "react";

export type AttentionBadgeProps = Omit<HTMLAttributes<HTMLSpanElement>, "children"> & {
  /** What needs attention. Read out after the name of the control the badge sits in. */
  label: string;
};

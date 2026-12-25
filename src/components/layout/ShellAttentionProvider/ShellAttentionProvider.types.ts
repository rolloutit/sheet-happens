import type { ReactNode } from "react";

/** Navigation items whose page holds something to decide, by the item's id. */
export type ShellAttention = {
  people: boolean;
};

export type ShellAttentionProviderProps = {
  /** Resolved server-side in the root layout. */
  attention: ShellAttention;
  children: ReactNode;
};

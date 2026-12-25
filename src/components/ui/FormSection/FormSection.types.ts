import type { ReactNode } from "react";

export type FormSectionProps = {
  title: string;
  /** 2 for a section right under the page's `h1`, 3 (the default) for one inside another. */
  headingLevel?: 2 | 3;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
};

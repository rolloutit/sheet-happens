import type { HTMLAttributes } from "react";

export type CardVariant = "flat" | "elevated" | "featured" | "warning" | "danger" | "selected";
export type CardDensity = "sm" | "md" | "lg";

export type CardProps = HTMLAttributes<HTMLDivElement> & {
  variant?: CardVariant;
  density?: CardDensity;
  clickable?: boolean;
};

export type CardSectionProps = HTMLAttributes<HTMLDivElement>;
export type CardHeadingProps = HTMLAttributes<HTMLHeadingElement> & {
  /** 2 for a card right under the page's `h1`, 3 (the default) for one inside a section. */
  headingLevel?: 2 | 3;
};
export type CardTextProps = HTMLAttributes<HTMLParagraphElement>;

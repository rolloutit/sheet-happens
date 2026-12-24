import type { ReactNode } from "react";

type PageIntroBase = {
  /** One or two sentences on what the page is for. */
  description?: ReactNode;
  /** The page's figures and buttons, in the same row as the description. */
  actions?: ReactNode;
  className?: string;
};

/** A page the shell's header already names: it says nothing about its own name again. */
type NamedByHeader = PageIntroBase & { title?: undefined; eyebrow?: undefined };

/**
 * A page inside a section, about one thing the header does not name: a person's timesheet, a
 * contract. Its title is the page's `h1`, so its `AppShell` takes `pageHeading="body"`.
 */
type NamedByBody = PageIntroBase & {
  title: string;
  /** Only for what neither the header nor the title says, such as the type of a document. */
  eyebrow?: string;
};

export type PageIntroProps = NamedByHeader | NamedByBody;

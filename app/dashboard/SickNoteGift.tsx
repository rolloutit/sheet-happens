"use client";

import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Gift } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HolidayGift } from "@/src/components/sheet/HolidayGift";
import { Button } from "@/src/components/ui/Button";
import { markAnnouncementSeenAction } from "./actions";

const HIGHLIGHTS = ["pastLeave", "reminders", "dashboard", "zip", "accountant"] as const;

type SickNoteGiftProps = {
  /** The recipient's first name, for the tag on the box. */
  name: string;
} & (
  | {
      /** Opens by itself once and records that it was seen: the dashboard's first visit. */
      mode: "auto";
    }
  | {
      /** A button that unwraps it again, as often as anyone likes: the Help page. */
      mode: "replay";
    }
);

/** Kitti's Christmas present: the sick-note collection, tied with a red bow. */
export function SickNoteGift(props: SickNoteGiftProps) {
  const t = useTranslations("Announcements.sickNotes2026");
  const [open, setOpen] = useState(props.mode === "auto");
  const marked = useRef(false);

  useEffect(() => {
    if (props.mode !== "auto" || marked.current) return;
    // Marked on opening, not on unwrapping: closing the box unopened still counts as having been
    // offered it, and a reload must not drop the figures a second time.
    marked.current = true;
    void markAnnouncementSeenAction("sick-notes-2026");
  }, [props.mode]);

  const gift = (
    <HolidayGift
      open={open}
      onOpenChange={setOpen}
      closeLabel={t("close")}
      wrapped={{
        eyebrow: t("wrapped.eyebrow"),
        title: t("wrapped.title", { name: props.name }),
        body: t("wrapped.body"),
        unwrapLabel: t("wrapped.unwrap"),
      }}
      gift={{
        title: t("title"),
        body: t("body"),
        highlights: HIGHLIGHTS.map((key) => t(`highlights.${key}`)),
        signature: t("signature"),
      }}
      actions={
        <>
          <Button asChild variant="soft">
            <Link href={"/settings?section=payroll" as Route} onClick={() => setOpen(false)}>
              {t("settings")}
            </Link>
          </Button>
          <Button variant="primary" onClick={() => setOpen(false)}>
            {t("primary")}
          </Button>
        </>
      }
    />
  );

  if (props.mode === "auto") return gift;

  return (
    <>
      <Button variant="soft" icon={Gift} onClick={() => setOpen(true)}>
        {t("replay.button")}
      </Button>
      {gift}
    </>
  );
}

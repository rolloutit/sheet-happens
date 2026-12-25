import type { DurationDisplayFormat } from "@/src/lib/formatting";
import type { QuickPreview } from "@/src/server/quick";

export type QuickSplitPreviewProps = {
  preview: QuickPreview;
  durationDisplayFormat: DurationDisplayFormat;
  /** Where projects and people are paired. */
  pairingHref: string;
};

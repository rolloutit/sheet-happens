import { supportedLocales } from "@/src/i18n/locales";
import { getManualTopicsForAccess } from "@/src/server/info-pages/manual-content";

import { withParams } from "../links";
import type { SearchProvider } from "../types";
import { typeWords } from "../words";

const manual = withParams("/help", { tab: "manual" });

/** The chapters of the manual this viewer may read, by title and summary in either language. */
export const manualTopics: SearchProvider = {
  type: "manual-topic",
  isAvailable: () => true,
  last: true,
  async load({ viewer, locale }) {
    const topicsIn = (language: string) =>
      getManualTopicsForAccess({
        locale: language,
        role: viewer.isAdmin ? "ADMIN" : "MEMBER",
        profile: viewer.profile,
      }).filter(({ accessible }) => accessible);
    const everyLanguage = supportedLocales.flatMap(topicsIn);

    return topicsIn(locale).map(({ id, title, summary }) => ({
      id,
      title,
      subtitle: summary,
      href: `${manual}#${id}`,
      words: [
        typeWords.manual,
        ...everyLanguage
          .filter((topic) => topic.id === id)
          .flatMap((topic) => [topic.title, topic.summary]),
      ],
    }));
  },
  moreHref: () => manual,
};

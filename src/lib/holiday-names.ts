/**
 * A Hungarian public holiday as Nager.Date names it: `localName` is the Hungarian name, `name` the
 * English one. The server carries both, so a screen never needs a request locale to build its data.
 */
export type HolidayNames = {
  localName: string;
  name: string;
};

/** The holiday's name in the reader's language. */
export function holidayNameFor(holiday: HolidayNames, locale: string) {
  return locale === "hu" ? holiday.localName : holiday.name;
}

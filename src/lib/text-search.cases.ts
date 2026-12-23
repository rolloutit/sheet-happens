/**
 * What text folds to. `text-search.test.ts` checks `foldForSearch` against it, and
 * `src/server/search/time-entries.db.test.ts` the database's `fold_text`: time entries are matched there.
 */
export const foldCases: readonly [text: string, folded: string][] = [
  ["Árvíztűrő TÜKÖRFÚRÓGÉP", "arvizturo tukorfurogep"],
  ["e\u0301kezet ket kodponttal: a\u030A", "ekezet ket kodponttal: a"],
  ["Łódź, Ærø, Straße", "łodz, ærø, straße"],
  ["İzmir IĞDIR", "izmir igdir"],
  ["Кофе ИЙ ΑΘΉΝΑ", "кофе ии αθηνα"],
  ["a^b `kód` c·d ¨", "ab kod cd "],
  ["foo_bar 100% (x|y) \\d 🙂", "foo_bar 100% (x|y) \\d 🙂"],
  ["", ""],
];

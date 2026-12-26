import { LETTERS_LEFT, plainLetters } from "./invoice-text";

/*
 * The words the invoice check knows, in the languages contractors invoice in: Hungarian, English,
 * German, French, Spanish, Italian, Portuguese, Dutch, Swedish, Danish, Norwegian, Polish, Czech,
 * Slovak, Slovenian, Croatian, Serbian, Romanian, Bulgarian, Ukrainian, Russian, Greek, Turkish and
 * Vietnamese. A word that is missing here costs the admin a needless look, never a wrong "OK".
 *
 * `*` stands for any ending. Case and accents do not count.
 */

const ISSUE_DATE = `
  kiállítás dátuma|kiállítás kelte|kiállítás napja|kiállítás ideje|kiállítva|számla kelte|számla dátuma|
  dokumentum dátuma|kibocsátás dátuma|kibocsátás kelte|kelt|kelte|
  invoice date|date of issue|date of issuance|issue date|date issued|issued on|date of invoice|billing date|bill date|
  rechnungsdatum|ausstellungsdatum|ausgestellt am|belegdatum|
  date de facture|date de facturation|date de la facture|date d'émission|émise le|
  fecha de factura|fecha de la factura|fecha de emisión|fecha de expedición|fecha factura|
  data fattura|data della fattura|data di emissione|data emissione|
  data de emissão|data da fatura|data de emissao da fatura|
  factuurdatum|fakturadatum|fakturadato|fakturadag|
  data wystawienia|wystawiono dnia|data faktury|
  datum vystavení|datum vystavenia|dátum vystavenia|dátum vyhotovenia|vystaveno dne|
  datum izdaje|datum računa|datum izdavanja|datum fakture|datum izstavitve|datum izstavljanja|
  data emiterii|data facturii|data emiterii facturii|
  дата на издаване|дата на фактурата|дата складання|дата виставлення|дата рахунку|
  дата выставления|дата счета|дата составления|датум издавања|датум рачуна|датум фактуре|
  ημερομηνία έκδοσης|ημερομηνία τιμολογίου|fatura tarihi|düzenleme tarihi|ngày lập|ngày hóa đơn`;

const PERFORMANCE_DATE = `
  teljesítés dátuma|teljesítés napja|teljesítés ideje|teljesítés időpontja|teljesítés kelte|teljesítés|
  teljesítési dátum|teljesítési időpont|teljesítési idő|teljesítési időszak|elszámolási időszak|
  elszámolt időszak|számlázási időszak*|
  date of supply|supply date|service date|date of service|delivery date|date of delivery|tax point|
  performance date|date of performance|completion date|date of completion|service period|billing period|
  invoice period|invoicing period|period of service|period of performance|work period|service month|
  leistungsdatum|leistungszeitraum|leistungszeitpunkt|leistungsmonat|lieferdatum|liefer- und leistungsdatum|
  liefer-/leistungsdatum|abrechnungszeitraum|
  date de livraison|date de prestation|date de la prestation|date d'exécution|période de prestation|
  fecha de operación|fecha de prestación|fecha de servicio|fecha de entrega|periodo de servicio|
  data prestazione|data di esecuzione|data della prestazione|periodo di competenza|periodo di riferimento|
  data da prestação|período de referência|
  leveringsdatum|prestatiedatum|leverdatum|leveransdatum|leveringsdato|
  data sprzedaży|data wykonania|data wykonania usługi|data dostawy|data zakończenia dostawy|okres rozliczeniowy|
  datum uskutečnění*|datum zdanitelného plnění|datum plnění|duzp|dátum dodania|
  datum opravljanja|datum opravljene storitve|datum storitve|
  datum isporuke|datum prometa|datum prometa usluga|datum pružanja usluge|
  data livrării|data prestării|data prestării serviciilor|perioada facturată|
  дата на данъчното събитие|дата надання|дата оказания|дата оказания услуг|датум промета|
  ημερομηνία παροχής|teslim tarihi|hizmet dönemi`;

/** One of the work only where it stands alone: a payment has a period too. */
const ANY_PERIOD = `
  időszak|period|zeitraum|période|periodo|período|periode|okres|období|obdobie|obdobje|razdoblje|perioada|
  период|період|περίοδος|dönem`;

const DUE_DATE = `
  fizetési határidő|fizetési időszak|fizetési határideje|esedékesség*|lejárat|
  due date|payment due|payment due date|payment period|due|due on|pay by|payable by|date paid|payment date|
  fällig|fällig am|fälligkeit|fälligkeitsdatum|zahlbar bis|zahlungsziel|zahlungsfrist|zahlungszeitraum|
  échéance|date d'échéance|date de paiement|date limite de paiement|
  vencimiento|fecha de vencimiento|fecha de pago|scadenza|data scadenza|data di scadenza|
  vencimento|data de vencimento|vervaldatum|betaaldatum|förfallodatum|forfaldsdato|forfallsdato|
  termin płatności|datum splatnosti|dátum splatnosti|splatnost|
  rok plačila|datum zapadlosti|rok plaćanja|datum dospijeća|datum dospeća|datum valute|valuta plaćanja|
  scadență|data scadenței|data scadentă|termen de plată|
  срок за плащане|падеж|термін оплати|срок оплаты|датум доспећа|рок плаћања|датум валуте|
  ημερομηνία λήξης|son ödeme tarihi|vade tarihi|hạn thanh toán`;

/** What says when to pay without a date: `Payment terms`, `upon receipt`. */
const PAYMENT_TERMS = `
  fizetési feltétel*|payment term*|terms of payment|payment condition*|terms|
  zahlungsbedingung*|zahlungskondition*|zahlung innerhalb|zahlbar|
  conditions de paiement|modalités de paiement|délai de paiement|condiciones de pago|plazo de pago|
  condizioni di pagamento|termini di pagamento|condições de pagamento|prazo de pagamento|
  betalingstermijn|betalingsvoorwaard*|betalningsvillkor|betalingsbetingelser|
  warunki płatności|platební podmínky|platobné podmienky|plačilni pogoji|uvjeti plaćanja|uslovi plaćanja|
  condiții de plată|termen de plata|условия за плащане|умови оплати|условия оплаты|услови плаћања|
  όροι πληρωμής|ödeme koşulları|điều khoản thanh toán|
  upon receipt|on receipt|on presentation|upon presentation|immediately|end of the month|end of month|
  azonnal|kézhezvételkor|kézhezvétel*|hónap végéig|sofort|nach erhalt|bei erhalt|à réception|dès réception|
  a la recepción|inmediato|a vista|al ricevimento|immediato|à vista|imediato|direct te betalen|na ontvangst|
  omgående|natychmiast*|po otrzymaniu|ihned|okamžitě|ihneď|takoj|odmah|la primire|imediat|
  веднага|при получаване|негайно|при отриманні|немедленно|при получении|одмах|άμεσα|hemen`;

const DAY_COUNT = `
  nap|napon|napos|napot|naptári nap*|munkanap*|day|days|calendar day*|business day*|working day*|
  tag|tage|tagen|kalendertag*|werktag*|arbeitstag*|jour|jours|día|días|giorno|giorni|dia|dias|dag|dagen|dagar|dage|
  dzień|dni|dnia|dnů|dnu|dní|dnech|dan|dana|dneva|zi|zile|ден|дни|дня|дней|день|днів|дан|дана|
  ημέρα|ημέρες|ημερών|gün|ngày`;

/** Says nothing about which date it is. Beside the date itself it is the invoice's own. */
const ANY_DATE = "date|dátum|datum|dato|fecha|data|дата|датум|ημερομηνία|tarih|ngày|dated|issued";

/** `Rechnung Nr. 5 vom 30.11.2026`: what stands between the number of an invoice and its date. */
const DATED =
  "vom|of|dated|from|du|de|del|dal|van|z dnia|ze dne|zo dňa|z dne|od|din|din data|от|від|од";

const HOURS = `
  óra|órák|órát|órányi|óraszám|munkaóra|munkaórák|órák száma|hour|hours|hr|hrs|h|manhours|man-hours|working hours|
  std|stunde|stunden|stdn|arbeitsstunden|stundenanzahl|heure|heures|hora|horas|ora|ore|uur|uren|timmar|timme|tim|timer|time|
  godz|godzina|godziny|godzin|rbh|hod|hodina|hodiny|hodin|hodín|ura|ur|ure|uri|sat|sati|sata|
  час|часа|часове|часов|часы|ч|год|година|години|годин|сат|сати|сата|ώρα|ώρες|ωρες|saat|giờ`;

const MINUTES =
  "m|min|mins|minute|minutes|perc|minuten|minutos|minuti|minut|minuty|minuta|мин|хв|минут*";

/**
 * What a contractor can do for us. General words such as `service` or `szolgáltatás` are left out:
 * they are the heading of the column on most invoices, also over an empty one.
 */
const SERVICES = `
  szoftver*|*fejleszt*|programoz*|tanácsad*|tervez*|tesztel*|üzemeltet*|karbantart*|informatik*|mérnök*|
  projektmenedzs*|projektvezet*|marketing*|értékesít*|toborz*|könyvel*|oktat*|fordít*|szakért*|
  software*|develop*|programming*|coding|consult*|design*|testing|quality assurance|qa|devops|maintenance|engineering|
  project manage*|product manage*|data analy*|data scien*|machine learning|frontend|front-end|backend|back-end|
  full-stack|fullstack|web app*|mobile app*|recruit*|sales*|copywrit*|bookkeep*|accounting*|training*|translat*|
  it service*|it support|technical support|
  *entwickl*|programmier*|beratung*|gestaltung*|wartung*|it-dienst*|projektleit*|
  logiciel*|développ*|programmation|conseil*|conception|informatique*|maintenance|
  desarroll*|programación|consultor*|diseño*|informátic*|mantenimiento|
  svilupp*|programmazione|consulenz*|progettazione|informatic*|manutenzione|
  desenvolv*|programação|consultoria*|manutenção|
  *ontwikkel*|programmeer*|advies*|ontwerp*|onderhoud*|automatisering*|
  *utveckl*|programmering*|rådgiv*|*udvikl*|*utvikl*|konsult*|konsulent*|
  oprogramowan*|programow*|programist*|doradz*|doradcz*|konsultac*|projektow*|testowan*|informatycz*|
  vývoj*|programov*|konzult*|poradenst*|testován*|testovan*|návrh*|správa*|
  razvoj*|programir*|svetovanj*|savjetov*|savetov*|konzalting*|konsalting*|izrada softver*|izrada aplikac*|održavanj*|
  dezvolt*|programare*|consultan*|proiectare*|testare*|mentenanț*|
  разработ*|розроб*|програм*|консулт*|консульт*|тестув*|тестир*|проектир*|развој*|израд*|поддръжк*|
  ανάπτυξη*|λογισμικ*|προγραμματισμ*|συμβουλευτικ*|yazılım*|geliştirme*|danışman*|
  phần mềm*|lập trình*|tư vấn*`;

/** The twelve months. The longer form comes first; each may be cut short. */
const MONTHS = [
  "január*|january|januar*|jänner|janvier|enero|gennaio|janeiro|januari|stycz*|leden|ledna|siječ*|ianuarie|януар*|січ*|январ*|јануар*|ιανουαρ*|ocak|jan",
  "február*|february|februar*|feber|février|febrero|febbraio|fevereiro|februari|lut*|únor*|velj*|februarie|феврул*|феврал*|лют*|фебруар*|φεβρουαρ*|şubat|feb|févr",
  "március*|march|märz|mars|marzo|março|maart|marts|marzec|marca|březen|března|marec|ožuj*|mart|martie|март*|берез*|μαρτ*|mar|mrz|márc",
  "április*|april*|avril|abril|aprile|kwie*|duben|dubna|apríl*|travanj|travnja|aprilie|април*|апрел*|квіт*|απριλ*|nisan|apr|avr|abr|ápr",
  "május*|may|mai|mayo|maggio|maio|mei|maj|maja|květen|května|máj|mája|svib*|май|мая|трав*|мај*|μαι*|mayıs|máj",
  "június*|june|juni|juin|junio|giugno|junho|czerw*|červen|června|jún|júna|junij*|lip*|iunie|юни|июн*|черв*|јун*|ιουν*|haziran|jun|jún",
  "július*|july|juli|juillet|julio|luglio|julho|lipiec|lipca|červenec|července|júl|júla|julij*|srp*|iulie|юли|июл*|лип*|јул*|ιουλ*|temmuz|jul|júl",
  "augusztus*|august*|août|agosto|augustus|sierp*|srpen|srpna|avgust*|kolovoz*|август*|серп*|αυγουστ*|ağustos|aug|ago|avg",
  "szeptember*|september*|septembre|septiembre|settembre|setembro|wrze*|září|septembar|septembra|ruj*|septembrie|септемвр*|сентябр*|верес*|септемб*|σεπτεμβρ*|eylül|sept|sep|szept",
  "október*|october|oktober*|octobre|octubre|ottobre|outubro|październik*|października|říjen|října|oktobar|oktobra|listopada|octombrie|октомвр*|октябр*|жовт*|октоб*|οκτωβρ*|ekim|oct|okt",
  "november*|novembre|noviembre|novembro|listopad*|novembar|novembra|studen*|noiembrie|ноемвр*|ноябр*|листопад*|новемб*|νοεμβρ*|kasım|nov",
  "december*|dezember|décembre|diciembre|dicembre|dezembro|grud*|prosin*|decembar|decembra|decembrie|декемвр*|декабр*|груд*|децемб*|δεκεμβρ*|aralık|dec|dez|déc",
] as const;

/** What a company's name ends with. A word such as `Software` before it is no service. */
const LEGAL_FORMS = `
  kft|korlátolt|bt|betéti|zrt|nyrt|részvénytársaság|kkt|e v|ev|egyéni vállalkozó|ltd|limited|llc|inc|corp|plc|
  gmbh|ug|ag|kg|ohg|sarl|sas|sl|sa|srl|s r l|spa|bv|b v|ab|as|aps|oy|sp z o o|s r o|sro|d o o|doo|pfa|eood|ood|еоод|оод`;

/**
 * One pattern for all of the words, on text from `plainLetters`: the longest that fits, and with
 * any sign or line break where a phrase has a space, but no colon: that ends a label.
 */
const GAP = `[^${LETTERS_LEFT}\\d:]{1,3}`;

function anyOf(words: string) {
  const patterns = new Set(
    plainLetters(words)
      .split("|")
      .map((word) => word.trim())
      .filter(Boolean),
  );
  return [...patterns]
    .sort((a, b) => b.length - a.length)
    .map((word) =>
      word.replace(/[^\p{L}*]+|\*/gu, (sign) => (sign === "*" ? `[${LETTERS_LEFT}]*` : GAP)),
    )
    .join("|");
}

const whole = (pattern: string) => `(?<![${LETTERS_LEFT}])(?:${pattern})(?![${LETTERS_LEFT}])`;

export const words = {
  issueDate: whole(anyOf(ISSUE_DATE)),
  performanceDate: whole(anyOf(PERFORMANCE_DATE)),
  anyPeriod: whole(anyOf(ANY_PERIOD)),
  /** `Date due`, but not the two headings `Date` and `Due date`. */
  dueDate: whole(`${anyOf(DUE_DATE)}|date${GAP}due(?!${GAP}date)`),
  paymentTerms: whole(anyOf(PAYMENT_TERMS)),
  dayCount: whole(anyOf(DAY_COUNT)),
  anyDate: whole(anyOf(ANY_DATE)),
  dated: whole(anyOf(DATED)),
  hours: whole(anyOf(HOURS)),
  minutes: whole(anyOf(MINUTES)),
  services: whole(anyOf(SERVICES)),
  legalForms: whole(anyOf(LEGAL_FORMS)),
  /** Whole words, by the number of the month, from 0. A word can be two months in two languages. */
  months: MONTHS.map((month) => new RegExp(`^(?:${anyOf(month)})$`, "u")),
};

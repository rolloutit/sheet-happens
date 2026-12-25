/**
 * The official daily rates of the Hungarian central bank (MNB), in forints.
 *
 * The service answers over plain HTTP only: the same address is a 404 over HTTPS. Nothing about us is in
 * the question, and the answer is used only when it has exactly the expected form.
 */
const SERVICE_URL = "http://www.mnb.hu/arfolyamok.asmx";
const ACTION = "http://www.mnb.hu/webservices/MNBArfolyamServiceSoap/GetExchangeRates";
const TIMEOUT_MS = 10_000;
/** The longest time without a new rate is some days around Christmas or Easter. */
const DAYS_BACK = 12;

export type MnbRate = {
  /** Forints for one, like `365.80`. */
  rate: string;
  /** The day it was published. */
  publishedOn: string;
};

/**
 * The rate that is valid on a day like `2026-10-31`: the one published then, or on a day without one,
 * such as a weekend, the last before it. For a day still to come it is the last one there is. Null when
 * MNB did not answer, does not have the currency, or may still publish the rate of that day.
 */
export async function fetchMnbRate(
  currencyCode: string,
  day: string,
  { today, fetch: ask = fetch }: { today: string; fetch?: typeof fetch },
): Promise<MnbRate | null> {
  if (!/^[A-Z]{3}$/.test(currencyCode)) return null;
  const until = day > today ? today : day;
  const from = daysBefore(until, DAYS_BACK);

  let answer: string;
  try {
    const response = await ask(SERVICE_URL, {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${ACTION}"` },
      body: question(currencyCode, from, until),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    answer = await response.text();
  } catch {
    return null;
  }

  const rates = readRates(answer, currencyCode).filter(
    ({ publishedOn }) => publishedOn >= from && publishedOn <= until,
  );
  const latest = rates.sort((a, b) => b.publishedOn.localeCompare(a.publishedOn))[0];
  if (!latest || (latest.publishedOn < day && day === today)) return null;
  return latest;
}

const question = (currencyCode: string, from: string, to: string) =>
  `<?xml version="1.0" encoding="utf-8"?>` +
  `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
  `<GetExchangeRates xmlns="http://www.mnb.hu/webservices/"><startDate>${from}</startDate>` +
  `<endDate>${to}</endDate><currencyNames>${currencyCode}</currencyNames></GetExchangeRates>` +
  `</soap:Body></soap:Envelope>`;

/** The rates are an XML document of their own, escaped inside the answer. */
function readRates(answer: string, currencyCode: string): MnbRate[] {
  const xml = answer.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"');
  return [...xml.matchAll(/<Day date="(\d{4}-\d{2}-\d{2})">(.*?)<\/Day>/gs)].flatMap(
    ([, publishedOn, rates]) => {
      const found = [
        ...rates!.matchAll(/<Rate unit="(\d+)" curr="([A-Z]{3})">(\d+(?:,\d+)?)<\/Rate>/g),
      ].find(([, , currency]) => currency === currencyCode);
      if (!found) return [];
      // Some currencies are quoted for a hundred.
      const rate = Number(found[3]!.replace(",", ".")) / Number(found[1]);
      return Number.isFinite(rate) && rate > 0
        ? [{ rate: rate.toFixed(2), publishedOn: publishedOn! }]
        : [];
    },
  );
}

function daysBefore(day: string, count: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - count);
  return date.toISOString().slice(0, 10);
}

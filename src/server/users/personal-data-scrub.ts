/** What replaces a person's data. The same in every language: it is stored, not translated. */
export type Pseudonym = {
  firstName: string;
  lastName: string;
  displayName: string;
  email: string;
  initials: string;
};

export type ScrubTarget = {
  memberId: string;
  /** Every email the person is known by. */
  emails: readonly string[];
  /** Every full name the person is known by, in either order. */
  names: readonly string[];
  /** Other members who share one of those names, by id, with the names they share. */
  namesakes?: ReadonlyMap<string, readonly string[]>;
  pseudonym: Pseudonym;
};

/** `.invalid` is reserved (RFC 2606): no mail can ever reach it. */
export function buildPseudonym(number: number): Pseudonym {
  return {
    // Hungarian order, as on the attendance record: last name first.
    lastName: "Volt munkatárs",
    firstName: `#${number}`,
    displayName: `Volt munkatárs #${number}`,
    email: `anonymous-${number}@anonymized.invalid`,
    initials: `#${number}`,
  };
}

/** Where a one-word name may stand for the person. Elsewhere it could be a project or a first name. */
const DISPLAY_NAME_KEY = /^(display|member|contractor|actor|employee|by)Names?$|ByName$/;

/** Who did something, which need not be the member whose id the object carries. */
const ACTOR_NAME_KEY = /^(actor|by)Name$|ByName$/;

/**
 * Replaces a person in stored JSON: the name fields of every object that carries their id, and
 * their full names and emails in any other string. An object that carries a namesake's id keeps the
 * name they share. Returns the same reference when nothing changed, so the caller can skip the
 * write.
 */
export function scrubJson(
  value: unknown,
  target: ScrubTarget,
  /** The id of the member the value is known to be about, when the value itself does not say. */
  aboutMemberId?: string,
): unknown {
  return scrubValue(value, target, sharedNames(target, aboutMemberId), "");
}

function scrubValue(
  value: unknown,
  target: ScrubTarget,
  spared: readonly string[],
  parentKey: string,
): unknown {
  if (typeof value === "string") {
    const oneWord = DISPLAY_NAME_KEY.test(parentKey) && isOneOf(value, target.names);
    if (oneWord && !isOneOf(value, spared)) return target.pseudonym.displayName;
    return scrubText(value, target, spared);
  }

  if (Array.isArray(value)) {
    const next = value.map((item) => scrubValue(item, target, spared, parentKey));
    return next.some((item, index) => item !== value[index]) ? next : value;
  }

  if (value === null || typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  // A report's group names its member in `key`.
  const ids = [record.id, record.memberId, record.key];
  const isPerson = ids.includes(target.memberId);
  const namesake = ids.find((id) => typeof id === "string" && target.namesakes?.has(id));
  const inner = isPerson
    ? []
    : namesake === undefined
      ? spared
      : sharedNames(target, namesake as string);
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    const replacement =
      isPerson && typeof item === "string"
        ? personField(key, target)
        : key === "memberNames"
          ? scrubNamesById(item, record.memberIds, target)
          : null;
    next[key] = replacement ?? scrubValue(item, target, ACTOR_NAME_KEY.test(key) ? [] : inner, key);
    if (next[key] !== item) changed = true;
  }
  return changed ? next : value;
}

/** A report's filter lists its members as two arrays in the same order: ids and names. */
function scrubNamesById(names: unknown, ids: unknown, target: ScrubTarget) {
  if (!Array.isArray(names) || !Array.isArray(ids) || names.length !== ids.length) return null;
  const next = names.map((name, index) =>
    ids[index] === target.memberId
      ? target.pseudonym.displayName
      : scrubValue(name, target, sharedNames(target, ids[index] as string), "memberNames"),
  );
  return next.some((name, index) => name !== names[index]) ? next : names;
}

/** Replaces the person's emails and full names in a text, except the names in `spared`. */
export function scrubText(text: string, target: ScrubTarget, spared: readonly string[] = []) {
  let next = text;
  for (const email of target.emails) {
    next = replaceWhole(next, email, target.pseudonym.email);
  }
  for (const name of target.names) {
    // A single word could be anything; only a full name is looked for in a text.
    if (/\s/.test(name) && !isOneOf(name, spared)) {
      next = replaceWhole(next, name, target.pseudonym.displayName);
    }
  }
  return next;
}

function sharedNames(target: ScrubTarget, memberId: string | undefined) {
  return (memberId && target.namesakes?.get(memberId)) || [];
}

function isOneOf(value: string, names: readonly string[]) {
  const wanted = value.trim().toLowerCase();
  return names.some((name) => name.toLowerCase() === wanted);
}

function personField(key: string, { pseudonym }: ScrubTarget) {
  switch (key) {
    case "firstName":
    case "lastName":
    case "displayName":
    case "email":
    case "initials":
      return pseudonym[key];
    case "name":
    case "memberName":
    case "label":
      return pseudonym.displayName;
    default:
      return null;
  }
}

function replaceWhole(text: string, needle: string, replacement: string) {
  if (!needle) return text;
  const escaped = needle.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Not inside a longer word: "Kiss Ann" is not "Kiss Anna", nor "a@x.hu" part of "ba@x.hu".
  return text.replaceAll(
    new RegExp(`(?<![\\p{L}\\p{N}._%+-])${escaped}(?![\\p{L}\\p{N}])`, "giu"),
    () => replacement,
  );
}

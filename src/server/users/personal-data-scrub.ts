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

/**
 * Replaces a person in stored JSON: the name fields of every object that carries their id, and
 * their full names and emails in any other string. Returns the same reference when nothing
 * changed, so the caller can skip the write.
 */
export function scrubJson(value: unknown, target: ScrubTarget): unknown {
  if (typeof value === "string") return scrubText(value, target);

  if (Array.isArray(value)) {
    const next = value.map((item) => scrubJson(item, target));
    return next.some((item, index) => item !== value[index]) ? next : value;
  }

  if (value === null || typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  const isPerson = record.id === target.memberId || record.memberId === target.memberId;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    const replacement = isPerson && typeof item === "string" ? personField(key, target) : null;
    next[key] = replacement ?? scrubJson(item, target);
    if (next[key] !== item) changed = true;
  }
  return changed ? next : value;
}

export function scrubText(text: string, target: ScrubTarget) {
  let next = text;
  for (const email of target.emails) {
    next = replaceWhole(next, email, target.pseudonym.email);
  }
  for (const name of target.names) {
    if (text.trim().toLowerCase() === name.toLowerCase()) return target.pseudonym.displayName;
    // A single word could be anything inside a longer text; only a full name is looked for there.
    if (/\s/.test(name)) next = replaceWhole(next, name, target.pseudonym.displayName);
  }
  return next;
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

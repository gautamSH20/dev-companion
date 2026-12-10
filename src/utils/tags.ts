import { UserFacingError } from "./errors.js";

export const MAX_TAGS = 10;
const TAG_RE = /^[a-z0-9][a-z0-9 ._+#-]{0,29}$/;

/**
 * Cleans a list of tags: trimmed, lowercase, single spaces, de-duplicated.
 * Tags may only contain letters, digits, spaces and . _ + # - (max 30 chars),
 * so they never contain quotes or backslashes and are safe inside JSON.
 */
export function normalizeTags(input: readonly string[] | undefined): string[] {
  if (!input) return [];
  const tags: string[] = [];
  for (const raw of input) {
    const tag = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!TAG_RE.test(tag)) {
      throw new UserFacingError(
        `Invalid tag "${raw.slice(0, 40)}". Tags are 1-30 characters: letters, digits, spaces and . _ + # -`,
      );
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > MAX_TAGS) throw new UserFacingError(`Too many tags (maximum ${MAX_TAGS}).`);
  return tags;
}

export const serializeTags = (tags: string[]): string => JSON.stringify(tags);

/** Reads the JSON stored in the database. Returns [] if it is somehow malformed. */
export function parseTags(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

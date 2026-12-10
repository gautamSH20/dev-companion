/** Shared validation rules for GitHub names. Used by the tool schemas and by
 *  services, so the same rule is enforced wherever a name enters the system. */

export const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function isValidRepoName(name: string): boolean {
  return REPO_RE.test(name) && name !== "." && name !== "..";
}

/** True for "owner/repo" where both halves are legal GitHub names. */
export function isValidRepoSlug(slug: string): boolean {
  const parts = slug.split("/");
  return parts.length === 2 && OWNER_RE.test(parts[0]!) && isValidRepoName(parts[1]!);
}

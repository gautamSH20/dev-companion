/**
 * An error whose message is safe to show to the AI assistant.
 * Services throw these for expected problems (not found, bad input, rate limit).
 * Anything else is treated as unexpected and gets a generic message in the tool
 * result, while the FULL detail goes to the stderr log. That way you can debug
 * everything, and internals never leak into the conversation.
 */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

/** Replace anything that looks like a secret before text is logged. */
export function redact(text: string): string {
  let out = text;
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token && token.length >= 8) out = out.split(token).join("[REDACTED]");
  return out
    .replace(/github_pat_[A-Za-z0-9_]+/g, "[REDACTED]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]+/g, "[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
}

/** Log to stderr (stdout is reserved for the MCP protocol). Always redacted. */
export function log(message: string): void {
  console.error(`[dev-companion] ${redact(message)}`);
}

/**
 * Report a caught error: where it happened, its type, message and stack.
 * Call this in every catch block so nothing fails silently.
 */
export function logError(context: string, err: unknown): void {
  const detail = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
  log(`ERROR in ${context}: ${detail}`);
}

/** The longest message a person may write; anything longer has to come as a file. */
export const MAX_USER_TEXT_CHARS = 20_000;

/** For a chat message over the limit, which is refused rather than cut. */
export function tooLongNotice(length: number, advice: string): string {
  const n = (v: number) => v.toLocaleString("en-US");
  return `Your message is ${n(length)} characters; the limit is ${n(MAX_USER_TEXT_CHARS)}. It was not processed. ${advice}`;
}

export function wrapUntrusted(label: string, content: string, maxLen = 8000): string {
  const id = Math.random().toString(36).slice(2, 10);
  const truncated = content.length > maxLen
    ? content.slice(0, maxLen) + "\n[truncated]"
    : content;
  // Defang any opening or closing tag for this label (any ID) inside the content,
  // so attackers cannot inject structure that breaks the wrapper boundary.
  const safe = truncated.replace(
    new RegExp(`</?untrusted-${label}-[a-zA-Z0-9_-]+>`, "g"),
    "[redacted-tag]"
  );
  return `<untrusted-${label}-${id}>\n${safe}\n</untrusted-${label}-${id}>`;
}

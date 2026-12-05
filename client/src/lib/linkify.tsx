import type { ReactNode } from "react";

// http(s) links and bare www. links. Trailing punctuation is left out of the link.
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const TRAILING = /[.,;:!?)\]}'"]+$/;

/** Turns links in plain text into anchors. Everything else stays text, so nothing is parsed as HTML. */
export function linkify(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    let url = match[0];
    const trailing = url.match(TRAILING)?.[0] ?? "";
    url = url.slice(0, url.length - trailing.length);
    const start = match.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    const href = url.startsWith("www.") ? `https://${url}` : url;
    out.push(
      <a
        key={start}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="break-all text-accent underline underline-offset-2 hover:text-accent-hover"
      >
        {url}
      </a>,
    );
    last = start + url.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

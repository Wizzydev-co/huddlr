import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Chat } from "../hooks/useChat";
import { linkify } from "../lib/linkify";
import { SendIcon } from "./Icons";

const MAX_LENGTH = 1000;
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

const ERRORS = {
  "rate-limited": "You're sending messages too quickly. Wait a moment.",
  "too-long": `Messages can be up to ${MAX_LENGTH} characters.`,
  failed: "Couldn't send. Try again.",
  empty: "Couldn't send. Check your connection.",
} as const;

export default function ChatPanel({ chat, selfId, active }: { chat: Chat; selfId: string | null; active: boolean }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nearBottom = useRef(true);

  const { messages } = chat;

  // Follow new messages, unless you've scrolled up to read older ones. Your own always scroll.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const mine = messages.at(-1)?.senderId === selfId;
    if (nearBottom.current || mine) list.scrollTop = list.scrollHeight;
  }, [messages, selfId, active]);

  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active]);

  // Clear the box straight away so quick successive messages all go out; put the text back if it fails.
  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    const result = await chat.send(text);
    if (result.ok) {
      setError(null);
    } else {
      setError(ERRORS[result.error]);
      setDraft((current) => current || text);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        role="log"
        aria-label="Chat messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-4 py-3"
      >
        {messages.length === 0 && (
          <p className="m-auto max-w-56 text-center text-sm text-text-muted">
            No messages yet. Messages are visible to everyone in the meeting.
          </p>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          // Group consecutive messages from the same person within two minutes.
          const grouped = prev?.senderId === m.senderId && m.sentAt - prev.sentAt < 120_000;
          const mine = m.senderId === selfId;
          return (
            <div key={m.id} data-chat-message className={grouped ? "" : "mt-2 first:mt-0"}>
              {!grouped && (
                <p className="flex items-baseline gap-2 text-xs">
                  <span className="font-semibold text-text">{mine ? "You" : m.senderName}</span>
                  <time className="text-text-muted" dateTime={new Date(m.sentAt).toISOString()}>
                    {timeFormat.format(m.sentAt)}
                  </time>
                </p>
              )}
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{linkify(m.text)}</p>
            </div>
          );
        })}
      </div>

      <form
        className="border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {error && (
          <p role="alert" className="mb-2 text-xs text-danger">
            {error}
          </p>
        )}
        <div className="flex items-end gap-2 rounded-lg border border-border bg-surface-overlay px-3 py-2 focus-within:border-accent">
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter adds a line. Leave Enter alone while an IME is composing.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            rows={1}
            maxLength={MAX_LENGTH}
            placeholder="Send a message"
            aria-label="Message"
            className="max-h-32 min-h-6 flex-1 resize-none bg-transparent text-sm outline-none [field-sizing:content] placeholder:text-text-muted/70"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            aria-label="Send message"
            className="rounded-md p-1 text-accent transition hover:text-accent-hover disabled:text-text-muted/50"
          >
            <SendIcon width={18} height={18} />
          </button>
        </div>
        {draft.length > MAX_LENGTH * 0.9 && (
          <p className="mt-1 text-right text-xs text-text-muted">
            {draft.length}/{MAX_LENGTH}
          </p>
        )}
      </form>
    </div>
  );
}

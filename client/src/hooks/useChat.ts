import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessage, ChatResult } from "../lib/signaling";
import { socket } from "../lib/socket";

export interface Chat {
  messages: ChatMessage[];
  /** Messages from others that arrived while the chat panel was closed. */
  unread: number;
  send: (text: string) => Promise<ChatResult>;
}

/** Room chat over Socket.IO. Loads earlier messages once joined. */
export function useChat({ joined, selfId, open }: { joined: boolean; selfId: string | null; open: boolean }): Chat {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [unread, setUnread] = useState(0);
  const openRef = useRef(open);
  const selfRef = useRef(selfId);
  openRef.current = open;
  selfRef.current = selfId;

  useEffect(() => {
    if (!joined) return;
    const merge = (incoming: ChatMessage[]) =>
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const fresh = incoming.filter((m) => !seen.has(m.id));
        return fresh.length ? [...prev, ...fresh].sort((a, b) => a.sentAt - b.sentAt) : prev;
      });

    const onMessage = (message: ChatMessage) => {
      merge([message]);
      if (!openRef.current && message.senderId !== selfRef.current) setUnread((n) => n + 1);
    };
    socket.on("chat-message", onMessage);
    socket.emit("chat-history", (history) => merge(history));
    return () => {
      socket.off("chat-message", onMessage);
    };
  }, [joined]);

  useEffect(() => {
    if (open) setUnread(0);
  }, [open]);

  const send = useCallback(
    (text: string) =>
      new Promise<ChatResult>((resolve) => {
        if (!socket.connected) {
          resolve({ ok: false, error: "empty" });
          return;
        }
        socket.emit("chat-send", { text }, resolve);
      }),
    [],
  );

  return { messages, unread, send };
}

"use client";

import { CHAT_MESSAGE_MAX } from "@repo/contracts/constants";
import { Check, CheckCheck, Clock, SendHorizontal, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ChatState } from "@/components/chat/use-chat";
import type { Line } from "@/lib/chat";
import { formatTime } from "@/lib/orders";
import { cn } from "@/lib/utils";

/**
 * The conversation log and the composer, shared by the customer widget and the admin inbox. Bodies are plain text,
 * rendered as text (never HTML) with their line breaks. The log is a polite live region (new messages are read out);
 * Enter sends, Shift+Enter starts a new line; a counter shows the CHAT_MESSAGE_MAX limit.
 */
export function ChatPane({
  chat,
  label,
  typingText,
  nameOf,
  disabled,
  intro,
  notice,
  composerRef,
  className,
}: {
  chat: ChatState;
  /** Accessible name of the log. */
  label: string;
  /** "Le service client écrit…" / "Awa écrit…". */
  typingText: string;
  /** Sender name above our side's messages written by someone else (a colleague in the inbox). */
  nameOf?: (line: Line) => string | undefined;
  /** Why this user cannot write here (closed, a colleague's conversation); hides the composer. */
  disabled?: string;
  /** Shown above the log when there are no messages yet. */
  intro?: React.ReactNode;
  /** A line above the composer (e.g. "this conversation was closed"). */
  notice?: string;
  composerRef?: React.RefObject<HTMLTextAreaElement | null>;
  className?: string;
}) {
  const t = useTranslations("chat");
  const locale = useLocale();
  const [text, setText] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const counterId = useId();
  const inputId = useId();
  const [olderBusy, setOlderBusy] = useState(false);

  // Stay at the bottom as messages arrive, unless the user scrolled up to read; keep the view when older ones load.
  const pinned = useRef(true);
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else if (olderBusy) el.scrollTop += el.scrollHeight - height.current;
    height.current = el.scrollHeight;
  }, [chat.lines.length, chat.peerTyping, olderBusy]);

  const submit = () => {
    if (chat.send(text)) {
      setText("");
      pinned.current = true;
    }
  };
  const count = text.length;

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      {!chat.live && !chat.loading && (
        <p role="status" className="flex items-center gap-2 border-b border-border bg-warning/10 px-4 py-2 text-sm text-warning [&_svg]:size-4">
          <Clock aria-hidden strokeWidth={1.5} />
          {t("reconnecting")}
        </p>
      )}
      <div
        ref={log}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label={label}
        aria-busy={chat.loading || olderBusy}
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset"
      >
        {chat.thread.older && (
          <button
            type="button"
            disabled={olderBusy}
            onClick={() => {
              setOlderBusy(true);
              pinned.current = false;
              void chat.loadOlder().finally(() => setOlderBusy(false));
            }}
            className="self-center rounded-full px-3 py-1 text-sm underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            {olderBusy ? t("loading") : t("older")}
          </button>
        )}
        {chat.loading ? (
          <p className="m-auto text-sm text-muted-foreground">{t("loading")}</p>
        ) : chat.loadError && !chat.lines.length ? (
          <div role="alert" className="m-auto flex flex-col items-center gap-2 text-sm">
            <p className="text-danger">{t("loadError")}</p>
            <button type="button" onClick={chat.reload} className="underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
              {t("retry")}
            </button>
          </div>
        ) : (
          !chat.lines.length && intro
        )}
        {chat.lines.map((l) => (
          <Bubble key={l.key} line={l} name={nameOf?.(l)} time={formatTime(l.createdAt, locale)} onRetry={() => chat.retry(l.clientMessageId)} onDiscard={() => chat.discard(l.clientMessageId)} />
        ))}
      </div>
      <p aria-hidden className={cn("h-6 px-4 text-xs text-muted-foreground", !chat.peerTyping && "invisible")}>
        {typingText}
      </p>
      {chat.slow && (
        <p role="status" className="px-4 pb-2 text-sm text-warning">
          {t("slowDown")}
        </p>
      )}
      {notice && <p className="px-4 pb-2 text-sm text-muted-foreground">{notice}</p>}
      {disabled ? (
        <p className="border-t border-border bg-muted px-4 py-3 text-sm text-muted-foreground">{disabled}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="flex items-end gap-2 border-t border-border p-3"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor={inputId} className="sr-only">
              {t("message")}
            </label>
            <textarea
              id={inputId}
              ref={composerRef}
              rows={2}
              value={text}
              maxLength={CHAT_MESSAGE_MAX}
              aria-describedby={counterId}
              placeholder={t("placeholder")}
              onChange={(e) => {
                setText(e.target.value);
                if (e.target.value.trim()) chat.typing();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              className="max-h-40 min-h-11 w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 md:text-sm"
            />
            <p id={counterId} className={cn("text-right text-xs tabular-nums", count > CHAT_MESSAGE_MAX * 0.9 ? "text-warning" : "text-muted-foreground")}>
              {t("counter", { count, max: CHAT_MESSAGE_MAX })}
            </p>
          </div>
          <button
            type="submit"
            aria-label={t("send")}
            disabled={!text.trim()}
            className="mb-6 inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground outline-none hover:bg-brand-600 focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-50 [&_svg]:size-5"
          >
            <SendHorizontal strokeWidth={1.5} />
          </button>
        </form>
      )}
    </div>
  );
}

function Bubble({ line, name, time, onRetry, onDiscard }: { line: Line; name?: string; time: string; onRetry: () => void; onDiscard: () => void }) {
  const t = useTranslations("chat");
  const status = line.status;
  return (
    <div className={cn("flex max-w-[85%] flex-col gap-1", line.ours ? "items-end self-end" : "items-start self-start")}>
      {name && <span className="px-1 text-xs text-muted-foreground">{name}</span>}
      {/* plain text: React escapes it; pre-wrap keeps the sender's line breaks */}
      <p
        className={cn(
          "rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap",
          line.ours ? "rounded-br-md bg-black text-white" : "rounded-bl-md bg-muted text-foreground",
          status === "sending" && "opacity-70",
        )}
      >
        {line.body}
      </p>
      <span className="flex items-center gap-1 px-1 text-xs text-muted-foreground [&_svg]:size-3.5">
        {time}
        {status === "sending" && (
          <>
            <Clock aria-hidden strokeWidth={1.5} />
            <span>{t("sending")}</span>
          </>
        )}
        {status === "sent" && (
          <>
            <Check aria-hidden strokeWidth={1.5} />
            <span>{t("sent")}</span>
          </>
        )}
        {status === "read" && (
          <>
            <CheckCheck aria-hidden strokeWidth={1.5} className="text-info" />
            <span>{t("read")}</span>
          </>
        )}
      </span>
      {status === "failed" && (
        <span className="flex items-center gap-2 px-1 text-xs text-danger [&_svg]:size-3.5">
          <TriangleAlert aria-hidden strokeWidth={1.5} />
          {t("failed")}
          <button type="button" onClick={onRetry} className="underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
            {t("retry")}
          </button>
          <button type="button" onClick={onDiscard} className="underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
            {t("discard")}
          </button>
        </span>
      )}
    </div>
  );
}

/** Focus a ref'd element when `when` turns true (the widget opening, a conversation selected). */
export function useFocusWhen(ref: React.RefObject<HTMLElement | null>, when: boolean) {
  useEffect(() => {
    if (when) ref.current?.focus();
  }, [ref, when]);
}

"use client";

import Link from "next/link";
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { siteContact } from "@/lib/site-config";

type Message = { id: string; role: "user" | "assistant"; content: string };

const STORAGE_KEY = "pml-chat-v1";
const MAX_INPUT = 500;

const GREETING =
  "Xin chào, mình là Trợ lý PML. Mình có thể giúp bạn tìm hiểu dịch vụ thiết kế website, gói giá, mẫu giao diện và quy trình làm việc của PML Vietnam.";

const SUGGESTIONS = [
  "Thiết kế website giá bao nhiêu?",
  "Bao lâu thì nhận được website?",
  "Có mẫu website cho ngành của tôi không?",
  "Quy trình làm việc như thế nào?",
];

/** Dấu hiệu muốn mua: dự phòng khi model quên gắn [[LEAD]]. */
const INTENT =
  /(giá|báo giá|bao nhiêu|chi phí|gói|đăng ký|triển khai|tư vấn cho|muốn làm|cần làm|làm website|thuê)/i;

/** Gỡ marker [[LEAD]] (kể cả khi mới stream được một phần). */
function stripLeadMarker(text: string) {
  return text
    .replace(/\s*\[\[LEAD\]\]/g, "")
    .replace(/\s*\[{1,2}(?:L|LE|LEA|LEAD|LEAD\])?$/, "");
}

const FALLBACK_ERROR = `Xin lỗi, trợ lý đang gặp sự cố. Bạn vui lòng gọi hotline ${siteContact.phoneDisplay} hoặc nhắn Zalo để được hỗ trợ ngay.`;

function newId() {
  return Math.random().toString(36).slice(2, 10);
}

export function ChatWidget() {
  const [open, setOpenState] = useState(false);
  // Giữ dialog trong DOM đến hết animation đóng.
  const [mounted, setMounted] = useState(false);
  const setOpen = useCallback((next: boolean) => {
    if (next) setMounted(true);
    setOpenState(next);
  }, []);

  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => setMounted(false), 220);
    return () => clearTimeout(timer);
  }, [open, mounted]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  // idle: chưa hỏi, form: đang hiện form, done: đã gửi, dismissed: khách từ chối
  const [lead, setLead] = useState<"idle" | "form" | "done" | "dismissed">(
    "idle",
  );
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Khôi phục hội thoại trong phiên (sessionStorage, không lưu lâu dài).
  useEffect(() => {
    // Đọc sau hydrate (tránh lệch SSR), qua microtask để không setState đồng bộ trong effect.
    queueMicrotask(() => {
      try {
        const saved = sessionStorage.getItem(STORAGE_KEY);
        if (saved) setMessages(JSON.parse(saved) as Message[]);
      } catch {
        /* bỏ qua dữ liệu hỏng */
      }
    });
  }, []);

  useEffect(() => {
    if (busy) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-30)));
    } catch {
      /* private mode */
    }
  }, [messages, busy]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim().slice(0, MAX_INPUT);
      if (!text || busy) return;

      const userMessage: Message = { id: newId(), role: "user", content: text };
      const replyId = newId();
      const history = [...messages, userMessage];

      setMessages([
        ...history,
        { id: replyId, role: "assistant", content: "" },
      ]);
      setInput("");
      setBusy(true);

      const controller = new AbortController();
      abortRef.current = controller;

      const patchReply = (content: string) =>
        setMessages((current) =>
          current.map((m) => (m.id === replyId ? { ...m, content } : m)),
        );

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            messages: history.map(({ role, content }) => ({ role, content })),
          }),
        });

        if (!response.ok || !response.body) {
          const data = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          patchReply(
            response.status === 429 && data?.error
              ? data.error
              : FALLBACK_ERROR,
          );
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let acc = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          acc += decoder.decode(value, { stream: true });
          patchReply(stripLeadMarker(acc));
        }
        const cleaned = stripLeadMarker(acc).trim();
        patchReply(cleaned || FALLBACK_ERROR);
        if (cleaned && (/\[\[LEAD\]\]/.test(acc) || INTENT.test(text))) {
          setLead((current) => (current === "idle" ? "form" : current));
        }
      } catch (error) {
        if ((error as Error).name !== "AbortError") patchReply(FALLBACK_ERROR);
      } finally {
        setBusy(false);
      }
    },
    [busy, messages],
  );

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send(input);
  }

  function reset() {
    abortRef.current?.abort();
    setBusy(false);
    setMessages([]);
    setLead("idle");
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* noop */
    }
  }

  function onLeadSubmitted() {
    setLead("done");
    setMessages((current) => [
      ...current,
      {
        id: newId(),
        role: "assistant",
        content:
          "Cảm ơn bạn. Tư vấn viên PML Vietnam sẽ liên hệ lại với bạn sớm nhất có thể.",
      },
    ]);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-label={open ? "Đóng trợ lý chat PML" : "Mở trợ lý chat PML"}
        aria-expanded={open}
        className="group fixed bottom-5 right-4 z-50 flex items-center focus-visible:outline-none sm:bottom-6 sm:right-6"
      >
        <span className="contact-alo-label -mr-6 hidden whitespace-nowrap rounded-full border border-black/5 bg-white py-2.5 pl-4 pr-9 text-sm font-semibold text-footer shadow-lg shadow-black/10 lg:inline-flex">
          Chat với trợ lý PML
        </span>
        <span
          className={`contact-alo contact-alo-chat relative z-10 flex h-12 w-12 shrink-0 items-center justify-center rounded-full shadow-lg shadow-[#ff8a00]/40 transition-transform duration-300 ease-out group-hover:scale-110 group-focus-visible:ring-2 group-focus-visible:ring-[#ff8a00] group-focus-visible:ring-offset-2 ${
            open ? "contact-alo-chat-open" : ""
          }`}
        >
          <span className="contact-alo-ring" aria-hidden />
          <span
            className="contact-alo-ring contact-alo-ring-delay"
            aria-hidden
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/chatbot/chat-button.jpg"
            alt=""
            width={48}
            height={48}
            className="contact-alo-icon h-12 w-12 rounded-full object-cover"
          />
          <span
            aria-hidden
            className={`absolute inset-0 flex items-center justify-center rounded-full bg-[#ff8a00] text-white transition-all duration-300 ${
              open ? "scale-100 opacity-100" : "scale-50 opacity-0"
            }`}
          >
            <CloseIcon />
          </span>
        </span>
      </button>

      {mounted && (
        <section
          role="dialog"
          aria-label="Trợ lý PML"
          data-state={open ? "open" : "closed"}
          className="chat-dialog-in fixed inset-x-3 bottom-20 z-60 flex h-[min(34rem,calc(100dvh-6.5rem))] flex-col overflow-hidden rounded-2xl border border-black/10 bg-white text-foreground shadow-2xl shadow-black/25 sm:inset-x-auto sm:bottom-21 sm:right-6 sm:h-[min(34rem,calc(100dvh-7.5rem))] sm:w-92"
        >
          <header className="flex items-center gap-3 bg-[#F97316] px-4 py-3 text-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/chatbot/chat-button.jpg"
              alt=""
              width={36}
              height={36}
              className="h-9 w-9 rounded-full object-cover"
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold leading-tight">Trợ lý PML</p>
              <p className="text-xs text-white/70">
                Tư vấn dịch vụ thiết kế website
              </p>
            </div>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={reset}
                className="rounded-md px-2 py-1 text-xs text-white/80 hover:bg-white/10"
              >
                Làm mới
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Đóng chat"
              className="rounded-md p-1.5 text-white/80 hover:bg-white/10"
            >
              <CloseIcon />
            </button>
          </header>

          <div
            ref={scrollRef}
            className="flex-1 space-y-3 overflow-y-auto bg-bg-primary px-3 py-4"
            aria-live="polite"
          >
            <Bubble role="assistant">{GREETING}</Bubble>

            {messages.length === 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {SUGGESTIONS.map((text) => (
                  <button
                    key={text}
                    type="button"
                    onClick={() => void send(text)}
                    className="rounded-full border border-cta/40 bg-white px-3 py-1.5 text-left text-xs font-medium text-cta transition-colors hover:bg-cta hover:text-white"
                  >
                    {text}
                  </button>
                ))}
              </div>
            )}

            {messages.map((message) => (
              <Bubble key={message.id} role={message.role}>
                {message.role === "assistant" && !message.content ? (
                  <TypingDots />
                ) : message.role === "assistant" ? (
                  <RichText
                    text={message.content}
                    onNavigate={() => setOpen(false)}
                  />
                ) : (
                  message.content
                )}
              </Bubble>
            ))}

            {lead === "form" && !busy && (
              <LeadForm
                conversation={messages
                  .filter((m) => m.content)
                  .map(({ role, content }) => ({ role, content }))}
                onDone={onLeadSubmitted}
                onDismiss={() => setLead("dismissed")}
              />
            )}
          </div>

          <form
            onSubmit={onSubmit}
            className="flex items-end gap-2 border-t border-black/10 bg-white p-3"
          >
            <textarea
              ref={inputRef}
              value={input}
              onChange={(event) =>
                setInput(event.target.value.slice(0, MAX_INPUT))
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send(input);
                }
              }}
              rows={1}
              placeholder="Nhập câu hỏi của bạn..."
              aria-label="Tin nhắn"
              className="max-h-24 min-h-10 flex-1 resize-none rounded-xl border border-black/15 px-3 py-2 text-sm outline-none focus:border-cta"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Gửi"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cta text-white transition-opacity disabled:opacity-40"
            >
              <SendIcon />
            </button>
          </form>
          <p className="bg-white px-3 pb-2 text-center text-[11px] text-muted">
            Trợ lý AI có thể chưa chính xác. Hotline {siteContact.phoneDisplay}.
          </p>
        </section>
      )}
    </>
  );
}

function Bubble({
  role,
  children,
}: {
  role: "user" | "assistant";
  children: ReactNode;
}) {
  const isUser = role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] whitespace-pre-wrap wrap-break-word rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
          isUser
            ? "rounded-br-sm bg-cta text-white"
            : "rounded-bl-sm border border-black/5 bg-white text-foreground shadow-sm"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

function TypingDots() {
  return (
    <span
      className="inline-flex items-center gap-1 py-1"
      aria-label="Đang trả lời"
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </span>
  );
}

/**
 * Render Markdown tối giản (**đậm**, [nhãn](đường dẫn)) bằng React element,
 * không dùng dangerouslySetInnerHTML. Chỉ cho phép link nội bộ, tel:, Zalo.
 */
const TOKEN = /(\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g;

function isAllowedHref(href: string) {
  return (
    /^\/(?!\/)/.test(href) ||
    href.startsWith("tel:") ||
    href.startsWith("https://zalo.me/")
  );
}

function RichText({
  text,
  onNavigate,
}: {
  text: string;
  onNavigate: () => void;
}) {
  return (
    <>
      {text.split(TOKEN).map((part, index) => {
        const bold = part.match(/^\*\*([^*]+)\*\*$/);
        if (bold) return <strong key={index}>{bold[1]}</strong>;

        const link = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
        if (link) {
          const [, label, href] = link;
          if (!isAllowedHref(href))
            return <Fragment key={index}>{label}</Fragment>;
          if (href.startsWith("/")) {
            return (
              <Link
                key={index}
                href={href}
                onClick={onNavigate}
                className="font-semibold text-cta underline underline-offset-2"
              >
                {label}
              </Link>
            );
          }
          return (
            <a
              key={index}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-cta underline underline-offset-2"
            >
              {label}
            </a>
          );
        }
        return <Fragment key={index}>{part}</Fragment>;
      })}
    </>
  );
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden
      className="h-4 w-4"
    >
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      className="h-4 w-4"
    >
      <path d="M3.4 20.4 21 12 3.4 3.6 3.39 10.1 15 12 3.39 13.9l.01 6.5Z" />
    </svg>
  );
}

type LeadFormProps = {
  conversation: Array<{ role: "user" | "assistant"; content: string }>;
  onDone: () => void;
  onDismiss: () => void;
};

function LeadForm({ conversation, onDone, onDismiss }: LeadFormProps) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const cleanPhone = phone.replace(/[\s.\-]/g, "");
    if (!name.trim()) return setError("Vui lòng nhập họ tên.");
    if (!/^0\d{9}$/.test(cleanPhone))
      return setError("Số điện thoại không hợp lệ.");
    if (!consent)
      return setError("Vui lòng đồng ý để chúng tôi liên hệ tư vấn.");

    setError("");
    setSubmitting(true);
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          source: "chatbot",
          variant: "consult",
          name: name.trim(),
          phone: cleanPhone,
          consent: true,
          conversation,
        }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        setError(data?.error ?? "Không gửi được. Vui lòng thử lại.");
        return;
      }
      onDone();
    } catch {
      setError("Không gửi được. Vui lòng thử lại.");
    } finally {
      setSubmitting(false);
    }
  }

  const field =
    "w-full rounded-lg border border-black/15 px-3 py-2 text-sm outline-none focus:border-cta";

  return (
    <form
      onSubmit={submit}
      className="space-y-2 rounded-xl border border-cta/40 bg-white p-3 shadow-sm"
    >
      <p className="text-sm font-semibold">
        Để lại thông tin, tư vấn viên sẽ gọi lại cho bạn
      </p>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Họ và tên"
        autoComplete="name"
        maxLength={80}
        aria-label="Họ và tên"
        className={field}
      />
      <input
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder="Số điện thoại"
        autoComplete="tel"
        inputMode="tel"
        maxLength={15}
        aria-label="Số điện thoại"
        className={field}
      />
      <label className="flex items-start gap-2 text-xs leading-snug text-muted">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-0.5 accent-cta"
        />
        <span>
          Tôi đồng ý để PML Vietnam lưu họ tên, số điện thoại và tóm tắt nội
          dung trao đổi để liên hệ tư vấn, theo{" "}
          <Link
            href="/chinh-sach-bao-mat"
            target="_blank"
            className="font-semibold text-cta underline"
          >
            Chính sách bảo mật
          </Link>
          .
        </span>
      </label>
      {error && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting}
          className="flex-1 rounded-lg bg-cta px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {submitting ? "Đang gửi..." : "Gửi thông tin"}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-lg px-3 py-2 text-sm text-muted hover:bg-black/5"
        >
          Để sau
        </button>
      </div>
    </form>
  );
}

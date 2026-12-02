import { after, NextResponse } from "next/server";

import { summarizeConversation } from "@/lib/chatbot/gemini";
import { checkRateLimit } from "@/lib/chatbot/rate-limit";
import { parseTurns } from "@/lib/chatbot/turns";
import {
  markLeadEmailStatus,
  saveContactLead,
} from "@/lib/contact-leads/store";
import {
  EmailConfigError,
  sendContactLeadEmail,
  type ContactLead,
} from "@/lib/email/send-contact-lead";

type ContactPayload = {
  variant?: "consult" | "register";
  name?: string;
  phone?: string;
  email?: string;
  message?: string;
  selectedSample?: string;
  source?: string;
  consent?: boolean;
  conversation?: unknown;
};

function normalizePhone(value: string) {
  return value.replace(/[\s.\-]/g, "");
}

function refererPath(request: Request) {
  const referer = request.headers.get("referer");
  if (!referer) return undefined;
  try {
    return new URL(referer).pathname;
  } catch {
    return undefined;
  }
}

function emailErrorResponse(error: unknown) {
  if (error instanceof EmailConfigError) {
    console.error("[contact] missing email config", error.message);
    return NextResponse.json(
      { error: "Hệ thống email chưa được cấu hình." },
      { status: 503 },
    );
  }

  console.error("[contact] send failed", error);
  const detail = error instanceof Error ? error.message : "";
  if (/only send testing emails to your own email address/i.test(detail)) {
    return NextResponse.json(
      {
        error:
          "Resend chưa verify domain nhaweb.vn — hiện chỉ gửi được tới email tài khoản Resend.",
      },
      { status: 502 },
    );
  }
  return NextResponse.json(
    { error: "Không gửi được. Vui lòng thử lại sau." },
    { status: 502 },
  );
}

const SUMMARY_MAX = 500;

/** Tóm tắt bằng AI, dự phòng bằng các câu hỏi gần nhất của khách. Không lưu nguyên văn. */
async function buildChatSummary(raw: unknown) {
  const turns = parseTurns(raw, false);
  if (!turns) return undefined;

  const ai = await summarizeConversation(turns);
  const fallback = `Khách hỏi: ${turns
    .filter((t) => t.role === "user")
    .slice(-3)
    .map((t) => t.content.replace(/\s+/g, " "))
    .join(" | ")}`;
  const summary = ai || fallback;
  return `[Chatbot] ${summary}`.slice(0, SUMMARY_MAX);
}

export async function POST(request: Request) {
  let body: ContactPayload;

  try {
    body = (await request.json()) as ContactPayload;
  } catch {
    return NextResponse.json({ error: "Payload không hợp lệ." }, { status: 400 });
  }

  const name = body.name?.trim() ?? "";
  const phone = normalizePhone(body.phone ?? "");
  const email = body.email?.trim() ?? "";
  const message = body.message?.trim() ?? "";
  const variant = body.variant === "consult" ? "consult" : "register";
  const selectedSample = body.selectedSample?.trim() || undefined;

  if (!name) {
    return NextResponse.json({ error: "Thiếu tên." }, { status: 400 });
  }
  if (!/^0\d{9}$/.test(phone)) {
    return NextResponse.json(
      { error: "Số điện thoại không hợp lệ." },
      { status: 400 },
    );
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Email không hợp lệ." }, { status: 400 });
  }

  const isChatbot = body.source === "chatbot";
  let chatSummary: string | undefined;
  if (isChatbot) {
    if (body.consent !== true) {
      return NextResponse.json(
        { error: "Vui lòng đồng ý để PML Vietnam liên hệ tư vấn." },
        { status: 400 },
      );
    }
    const ip =
      request.headers.get("fly-client-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      "unknown";
    if (!checkRateLimit(`lead:${ip}`).ok) {
      return NextResponse.json(
        { error: "Bạn gửi hơi nhanh, vui lòng thử lại sau ít phút." },
        { status: 429 },
      );
    }
    chatSummary = await buildChatSummary(body.conversation);
  }

  const lead: ContactLead = {
    variant: isChatbot ? "consult" : variant,
    name,
    phone,
    email: email || undefined,
    message: (isChatbot ? chatSummary : message) || undefined,
    selectedSample,
    ...(isChatbot ? { source: "chatbot" as const, consentAt: new Date().toISOString() } : {}),
  };

  let leadId: string;
  try {
    leadId = await saveContactLead(lead, { sourcePath: refererPath(request) });
  } catch (error) {
    // CMS unavailable — email becomes the only record, so it must succeed before we report OK.
    console.error("[contact] save lead failed", error);
    try {
      await sendContactLeadEmail(lead);
    } catch (emailError) {
      return emailErrorResponse(emailError);
    }
    return NextResponse.json({ ok: true });
  }

  after(async () => {
    let sendError: unknown;
    try {
      await sendContactLeadEmail(lead);
    } catch (error) {
      sendError = error;
      console.error("[contact] send failed after save", leadId, error);
    }

    const detail = sendError instanceof Error ? sendError.message : undefined;
    await markLeadEmailStatus(leadId, sendError ? "failed" : "sent", detail).catch((patchError) =>
      console.error("[contact] update email status failed", leadId, patchError),
    );
  });

  return NextResponse.json({ ok: true });
}

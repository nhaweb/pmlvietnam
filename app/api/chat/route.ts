import { NextResponse } from "next/server";

import { GeminiConfigError, streamGeminiReply } from "@/lib/chatbot/gemini";
import { buildSystemPrompt } from "@/lib/chatbot/knowledge";
import { checkRateLimit } from "@/lib/chatbot/rate-limit";
import { parseTurns } from "@/lib/chatbot/turns";

export const runtime = "nodejs";

function clientKey(request: Request) {
  return (
    request.headers.get("fly-client-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

export async function POST(request: Request) {
  const limit = checkRateLimit(clientKey(request));
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Bạn gửi hơi nhanh, vui lòng thử lại sau ít phút." },
      { status: 429, headers: { "retry-after": String(limit.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Payload không hợp lệ." }, { status: 400 });
  }

  const turns = parseTurns((body as { messages?: unknown })?.messages);
  if (!turns) {
    return NextResponse.json({ error: "Tin nhắn không hợp lệ." }, { status: 400 });
  }

  try {
    const stream = await streamGeminiReply(
      buildSystemPrompt(),
      turns,
      request.signal,
    );
    return new Response(stream, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      },
    });
  } catch (error) {
    if (error instanceof GeminiConfigError) {
      console.error("[chat] missing GEMINI_API_KEY");
      return NextResponse.json(
        { error: "Chatbot chưa được cấu hình." },
        { status: 503 },
      );
    }
    console.error("[chat] gemini failed", error);
    return NextResponse.json(
      { error: "Trợ lý đang bận, vui lòng thử lại sau." },
      { status: 502 },
    );
  }
}

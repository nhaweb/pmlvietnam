import type { ChatTurn } from "@/lib/chatbot/gemini";

export const MAX_MESSAGE_CHARS = 600;
export const MAX_TURNS = 12;

/** Làm sạch danh sách lượt chat từ client. Trả null nếu sai định dạng. */
export function parseTurns(raw: unknown, mustEndWithUser = true): ChatTurn[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;

  const turns: ChatTurn[] = [];
  for (const item of raw.slice(-MAX_TURNS)) {
    const role = (item as { role?: unknown })?.role;
    const content = (item as { content?: unknown })?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      return null;
    }
    const text = content.trim().slice(0, MAX_MESSAGE_CHARS);
    if (text) turns.push({ role, content: text });
  }

  while (turns.length && turns[0].role !== "user") turns.shift();
  if (!turns.length) return null;
  if (mustEndWithUser && turns[turns.length - 1].role !== "user") return null;
  return turns;
}

/**
 * Giới hạn tần suất theo IP, lưu trong bộ nhớ tiến trình.
 * Phù hợp triển khai Fly.io 1 máy. Nếu scale nhiều máy, chuyển sang kho dùng chung.
 */
const WINDOWS = [
  { ms: 60_000, max: 8 },
  { ms: 60 * 60_000, max: 60 },
] as const;

const hits = new Map<string, number[]>();
let lastSweep = 0;

export function checkRateLimit(key: string, now = Date.now()) {
  if (now - lastSweep > 5 * 60_000) {
    lastSweep = now;
    for (const [k, times] of hits) {
      if (!times.length || now - times[times.length - 1] > WINDOWS[1].ms) {
        hits.delete(k);
      }
    }
  }

  const times = (hits.get(key) ?? []).filter((t) => now - t < WINDOWS[1].ms);

  for (const { ms, max } of WINDOWS) {
    const recent = times.filter((t) => now - t < ms);
    if (recent.length >= max) {
      const retryAfter = Math.ceil((recent[0] + ms - now) / 1000);
      hits.set(key, times);
      return { ok: false as const, retryAfter };
    }
  }

  times.push(now);
  hits.set(key, times);
  return { ok: true as const };
}

import type { NextFunction, Request, Response } from "express";

// ด่านกันยิงล่ม (ไม่ใช้แพ็กเกจเพิ่ม)
// 1) จำกัดจำนวนคำขอต่อ IP ต่อนาที (RATE_LIMIT_PER_MIN, ค่าเริ่ม 300; 0 = ปิด)
// 2) เส้นทางที่ต้องใช้ token: ไม่มี header token เลย → ตอบ 401 ทันที ก่อนอ่าน body ขนาดใหญ่ (สูงสุด 10mb)

/** IP จริงของผู้เรียก: Railway ใส่ X-Real-IP ให้ (ผู้เรียกปลอมเองไม่ได้) ห้ามใช้ X-Forwarded-For ตัวแรก */
export function clientIp(req: Request): string {
  const real = (req.header("x-real-ip") ?? "").trim();
  if (real) return real;
  const fwd = req.header("x-forwarded-for") ?? "";
  const last = fwd.split(",").pop()?.trim();
  return last || req.socket?.remoteAddress || "?";
}

export function createRateLimiter(perMinute: number, now: () => number = Date.now) {
  const hits = new Map<string, { windowStart: number; count: number }>();
  let lastSweep = now();
  return function rateLimit(req: Request, res: Response, next: NextFunction): void {
    if (perMinute <= 0 || req.path === "/health") {
      next();
      return;
    }
    const t = now();
    if (t - lastSweep > 60_000) {
      lastSweep = t;
      for (const [k, v] of hits) if (t - v.windowStart >= 60_000) hits.delete(k);
    }
    const ip = clientIp(req);
    let e = hits.get(ip);
    if (!e || t - e.windowStart >= 60_000) {
      e = { windowStart: t, count: 0 };
      hits.set(ip, e);
    }
    e.count += 1;
    if (e.count > perMinute) {
      res.setHeader("Retry-After", String(Math.ceil((e.windowStart + 60_000 - t) / 1000)));
      res.status(429).json({ error: "เรียกถี่เกินไป รอสักครู่แล้วลองใหม่" });
      return;
    }
    next();
  };
}

const TOKEN_PREFIXES = ["/integrations", "/posts", "/analytics", "/studio-api", "/tts", "/agents-api"];

/** เส้นทางนี้ต้องมี token ใน header เสมอหรือไม่ (ตรงกับที่ requireAdminOrDashboard / mediaRouter / mcp ตรวจ) */
export function needsTokenHeader(method: string, path: string): boolean {
  const p = path.toLowerCase();
  if (TOKEN_PREFIXES.some((pre) => p === pre || p.startsWith(pre + "/"))) return true;
  const m = method.toUpperCase();
  if (m === "POST" && (p === "/media" || p === "/media/")) return true;
  if (m === "POST" && (p === "/mcp" || p === "/mcp/")) return true; // /mcp/<secret> ตรวจใน mcp.ts เอง
  return false;
}

export function rejectMissingTokenEarly(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "OPTIONS" || !needsTokenHeader(req.method, req.path)) {
    next();
    return;
  }
  const has =
    req.header("x-admin-token") !== undefined ||
    req.header("x-dashboard-token") !== undefined ||
    req.header("authorization") !== undefined;
  if (!has) {
    res.status(401).json({ error: "token ไม่ถูกต้อง" });
    return;
  }
  next();
}

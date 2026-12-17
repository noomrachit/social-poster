import "dotenv/config";
import express from "express";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { authRouter } from "./routes/auth.js";
import { facebookAuthRouter } from "./routes/facebook-auth.js";
import { integrationsRouter } from "./routes/integrations.js";
import { postsRouter } from "./routes/posts.js";
import { analyticsRouter } from "./routes/analytics.js";
import { ttsRouter } from "./routes/tts.js";
import { mediaRouter } from "./routes/media.js";
import { studioRouter } from "./routes/studio.js";
import { legalRouter } from "./routes/legal.js";
import { agentsRouter } from "./routes/agents.js";
import { tiktokAuthRouter } from "./routes/tiktok-auth.js";
import { mcpRouter } from "./mcp.js";
import { requireAdminOrDashboard } from "./lib/dashboard-auth.js";
import { corsAllowlist } from "./lib/cors.js";
import { createRateLimiter, rejectMissingTokenEarly } from "./lib/guard.js";
import { runDuePosts } from "./lib/services.js";
import { pool } from "./db/pool.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = express();
// CORS แบบ allowlist (ENV CORS_ORIGINS) — ไม่ตั้ง = ปิด; ตอบ preflight ก่อน auth
app.use(corsAllowlist);
// กันยิงล่ม: จำกัดคำขอต่อ IP และปัดคำขอที่ไม่มี token ทิ้งก่อนอ่าน body (ดู lib/guard.ts)
app.use(createRateLimiter(Number(process.env.RATE_LIMIT_PER_MIN ?? 300)));
app.use(rejectMissingTokenEarly);
app.use(express.json({ limit: "10mb" }));

// สาธารณะ: health check สำหรับ Railway (ตั้ง Healthcheck Path = /health)
app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// สาธารณะ: Terms/Privacy และไฟล์ยืนยันโดเมน TikTok
app.use(legalRouter);

// หน้าเว็บสำหรับใช้งาน (ไม่มีข้อมูลลับในหน้านี้ — ข้อมูลทั้งหมดเรียก API ที่ต้องใช้ token)
app.use(express.static(join(__dirname, "..", "public")));

// เส้นทางที่ต้องใช้ token ระบุชัดเจนตรงนี้ที่เดียว (ไม่ใช้ router.use ใน router เพราะจะครอบเส้นทางอื่นที่ mount ทีหลัง)
app.use(["/integrations", "/posts", "/analytics", "/studio-api", "/tts", "/agents-api"], requireAdminOrDashboard);

// สาธารณะ: OAuth callback (Google เรียก) และ GET /media/:name (แพลตฟอร์มปลายทางดึงไฟล์) — POST /media ล็อกใน router เอง
app.use(authRouter);
app.use(facebookAuthRouter);
app.use(tiktokAuthRouter);
app.use(mediaRouter);
app.use(mcpRouter); // ตรวจสิทธิ์เองใน mcp.ts (Bearer/x-admin-token หรือ MCP_PATH_SECRET)
app.use(integrationsRouter);
app.use(postsRouter);
app.use(analyticsRouter);
app.use(ttsRouter);
app.use(studioRouter);
app.use(agentsRouter);

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`social-poster listening on port ${port}`);
});

// ตัวตั้งเวลา: ทุก 60 วินาที ยิงโพสต์ status = scheduled ที่ถึงเวลาแล้ว (ปิดได้ด้วย SCHEDULER_DISABLED=1)
if (process.env.SCHEDULER_DISABLED !== "1") {
  let running = false;
  setInterval(() => {
    if (running) return;
    running = true;
    runDuePosts()
      .catch((err) => console.error("scheduler error:", err))
      .finally(() => {
        running = false;
      });
  }, 60_000).unref();
}

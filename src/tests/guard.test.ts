import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp, createRateLimiter, needsTokenHeader, rejectMissingTokenEarly } from "../lib/guard.js";

function fakeReq(path: string, headers: Record<string, string> = {}, method = "GET"): any {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { path, method, socket: { remoteAddress: "10.0.0.1" }, header: (n: string) => h[n.toLowerCase()] };
}
function fakeRes(): any {
  const r: any = { statusCode: 200, headers: {} };
  r.status = (c: number) => ((r.statusCode = c), r);
  r.json = (b: unknown) => ((r.body = b), r);
  r.setHeader = (k: string, v: string) => (r.headers[k] = v);
  return r;
}

test("clientIp ใช้ X-Real-IP ไม่ใช้ X-Forwarded-For ตัวแรก", () => {
  assert.equal(clientIp(fakeReq("/", { "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.2.3.4, 9.9.9.9" })), "9.9.9.9");
  assert.equal(clientIp(fakeReq("/", { "x-forwarded-for": "1.2.3.4, 5.5.5.5" })), "5.5.5.5");
});

test("rate limiter บล็อกเมื่อเกินโควตา แม้ปลอม X-Forwarded-For", () => {
  let now = 0;
  const rl = createRateLimiter(3, () => now);
  const codes: number[] = [];
  for (let i = 0; i < 5; i++) {
    const res = fakeRes();
    let passed = false;
    rl(fakeReq("/posts", { "x-real-ip": "7.7.7.7", "x-forwarded-for": `${i}.0.0.1` }), res, () => (passed = true));
    codes.push(passed ? 200 : res.statusCode);
  }
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  now = 61_000;
  let passed = false;
  rl(fakeReq("/posts", { "x-real-ip": "7.7.7.7" }), fakeRes(), () => (passed = true));
  assert.ok(passed, "หน้าต่างใหม่ต้องผ่าน");
});

test("health ไม่โดนจำกัด", () => {
  const rl = createRateLimiter(1, () => 0);
  for (let i = 0; i < 3; i++) {
    let passed = false;
    rl(fakeReq("/health"), fakeRes(), () => (passed = true));
    assert.ok(passed);
  }
});

test("needsTokenHeader ครอบเส้นทางที่ต้องใช้ token", () => {
  assert.ok(needsTokenHeader("POST", "/posts"));
  assert.ok(needsTokenHeader("GET", "/Posts/abc"));
  assert.ok(needsTokenHeader("POST", "/media"));
  assert.ok(needsTokenHeader("POST", "/mcp"));
  assert.ok(!needsTokenHeader("GET", "/media/file.mp4"));
  assert.ok(!needsTokenHeader("POST", "/mcp/some-secret"));
  assert.ok(!needsTokenHeader("GET", "/postsx"));
  assert.ok(!needsTokenHeader("GET", "/privacy"));
});

test("ไม่มี token header → 401 ก่อนอ่าน body", () => {
  const res = fakeRes();
  let passed = false;
  rejectMissingTokenEarly(fakeReq("/posts", {}, "POST"), res, () => (passed = true));
  assert.ok(!passed);
  assert.equal(res.statusCode, 401);
  let ok = false;
  rejectMissingTokenEarly(fakeReq("/posts", { "x-dashboard-token": "x" }, "POST"), fakeRes(), () => (ok = true));
  assert.ok(ok);
});

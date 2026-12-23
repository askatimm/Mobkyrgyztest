const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { RevenueCatUnavailableError } = require("../lib/video_access");

// Exercise the actual callable handlers without Firebase credentials or S3.
function handlers({ account, finikUid, premium = true, unavailable = false, active = true } = {}) {
  const calls = { orders: [], premium: [], firestore: 0, signed: [], options: [] };
  class HttpsError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const data = { isActive: active, videoObjectKey: "A1/personal/greeting/001.mp4" };
  const config = {
    minio: { endPoint: "media.kyrgyztest.kg", accessKey: "dummy", secretKey: "dummy", bucket: "videos" },
    revenueCat: { apiKey: "dummy", entitlementId: "KyrgyzTest Pro" },
  };
  const modules = {
    "firebase-admin/auth": { getAuth: () => ({ getUser: async uid => {
      assert.equal(uid, "owner");
      return account;
    } }) },
    "./lib/finik": {
      quote: () => 10,
      create: async (_, uid) => { calls.orders.push(uid); return "https://qr.finik.kg/test"; },
      activeUntil: async (_,uid) => uid === finikUid ? 2000000000000 : null},
    "firebase-functions/v2": { setGlobalOptions() {} },
    "firebase-functions/v2/https": { HttpsError, onRequest: (_,fn) => fn, onCall: (options, callback) => {
      calls.options.push(options);
      return callback;
    } },
    "firebase-functions/params": { defineJsonSecret: (name) => ({ name, value: () => config }) },
    "firebase-functions/logger": { info() {}, warn() {}, error() {} },
    "firebase-admin/app": { initializeApp() {} },
    "firebase-admin/firestore": { getFirestore: () => ({ collection(name) {
      calls.firestore++;
      assert.equal(name, "videos", "no client Premium flag is queried");
      return { doc: () => ({ get: async () => ({ exists: true, data: () => data }) }) };
    } }) },
    "@aws-sdk/client-s3": {
      S3Client: class {}, GetObjectCommand: class { constructor(input) { this.input = input; } },
    },
    "@aws-sdk/s3-request-presigner": { getSignedUrl: async (_, command, options) => {
      calls.signed.push({ input: command.input, options });
      return "https://media.kyrgyztest.kg/videos/A1/personal/greeting/001.mp4?signature=dummy";
    } },
    "./lib/video_access": { RevenueCatUnavailableError, hasRevenueCatEntitlement: async (uid) => {
      calls.premium.push(uid);
      if (unavailable) throw new RevenueCatUnavailableError(503);
      return premium;
    } },
  };
  const context = { process: {env: {FINIK_ENABLED: "true"}}, fetch: () => {}, exports: {}, require: (name) => {
    assert.ok(modules[name], `unexpected module ${name}`);
    return modules[name];
  } };
  vm.runInNewContext(readFileSync(join(__dirname, "../index.js"), "utf8"), context);
  return { ...context.exports, calls };
}

test("anonymous playback never checks billing, reads metadata, or signs a URL", async () => {
  const app = handlers();
  await assert.rejects(app.getVideoPlaybackUrl({ data: { videoId: "lesson-1" } }), { code: "unauthenticated" });
  assert.equal(app.calls.premium.length, 0);
  assert.equal(app.calls.firestore, 0);
  assert.equal(app.calls.signed.length, 0);
});

test("a forged client Premium flag and UID never grant playback", async () => {
  const app = handlers({ premium: false });
  await assert.rejects(app.getVideoPlaybackUrl({ auth: { uid: "actual-user" },
    data: { videoId: "lesson-1", uid: "paid-user", isPremium: true, videoObjectKey: "another.mp4" },
  }), { code: "permission-denied" });
  assert.deepEqual(app.calls.premium, ["actual-user"]);
  assert.equal(app.calls.firestore, 0);
  assert.equal(app.calls.signed.length, 0);
});

test("RevenueCat outages never fall back to signing a playback URL", async () => {
  const app = handlers({ unavailable: true });
  await assert.rejects(app.getVideoPlaybackUrl({ auth: { uid: "user" }, data: { videoId: "lesson-1" } }), { code: "unavailable" });
  assert.equal(app.calls.firestore, 0);
  assert.equal(app.calls.signed.length, 0);
});

test("inactive lessons are unavailable even to a paid user", async () => {
  const app = handlers({ active: false });
  await assert.rejects(app.getVideoPlaybackUrl({ auth: { uid: "user" }, data: { videoId: "lesson-1" } }), { code: "not-found" });
  assert.equal(app.calls.signed.length, 0);
});

test("playback uses the authenticated UID and server metadata with a 15 minute TTL", async () => {
  const app = handlers();
  const result = await app.getVideoPlaybackUrl({ auth: { uid: "paid-user" },
    data: { videoId: "lesson-1", videoObjectKey: "forged.mp4" },
  });
  assert.equal(result.expiresIn, 900);
  assert.deepEqual(app.calls.premium, ["paid-user"]);
  assert.equal(app.calls.signed[0].input.Key, "A1/personal/greeting/001.mp4");
  assert.equal(app.calls.signed[0].input.Bucket, "videos");
  assert.equal(app.calls.signed[0].options.expiresIn, 900);
});

test("non-Premium users cannot receive even thumbnail URLs", async () => {
  const app = handlers({ premium: false });
  await assert.rejects(app.getVideoLessons({ auth: { uid: "user" },
    data: { level: "A1", sphere: "personal" },
  }), { code: "permission-denied" });
  assert.equal(app.calls.firestore, 0);
  assert.equal(app.calls.signed.length, 0);
});

test("AI writing rejects a forged Premium flag before reading topics or charging usage", async () => {
  const app = handlers({ premium: false });
  await assert.rejects(app.checkEssay({ auth: { uid: "actual-user" }, data: {
    essay: "A test essay", levelId: "level_b2", taskId: "task-1",
    uid: "paid-user", isPremium: true,
  } }), { code: "permission-denied", message: "PREMIUM_REQUIRED" });
  assert.deepEqual(app.calls.premium, ["actual-user"]);
  assert.equal(app.calls.firestore, 0);
});

test("AI writing binds the Premium and both provider secrets", () => {
  const app = handlers();
  const secrets = app.calls.options[2].secrets.map((secret) => secret.name || secret);
  assert.deepEqual(Array.from(secrets), ["VIDEO_ACCESS_CONFIG", "ESSAY_GEMINI_API_KEY", "ESSAY_OPENAI_API_KEY"]);
});

test("AI writing fails closed when RevenueCat cannot verify a subscription", async () => {
  const app = handlers({ unavailable: true });
  await assert.rejects(app.checkEssay({ auth: { uid: "user" }, data: {
    essay: "A test essay", levelId: "level_c1", taskId: "task-1",
  } }), { code: "unavailable" });
  assert.equal(app.calls.firestore, 0);
});

test("Finik grants playback and status only to the authenticated owner during RC outage", async () => {
  const app = handlers({finikUid:"paid", unavailable:true});
  const req = {auth:{uid:"paid"}, data:{videoId:"lesson-1"}};
  const status = await app.getPremiumStatus(req);
  assert.equal(status.active,true);
  assert.equal(status.finikUntil,2000000000000);
  await app.getVideoPlaybackUrl(req);
  assert.equal(app.calls.signed.length,1);
  await assert.rejects(app.getPremiumStatus({auth:{uid:"other"},data:{uid:"paid"}}),{code:"unavailable"});
});

test("Finik checks the current Firebase email before creating an order", async () => {
  const email = "buyer@example.org";
  const req = {
    auth: { uid: "owner", token: { email, email_verified: true } },
    data: { expectedUid: "owner", expectedPrice: 10, emailVerified: true },
  };
  for (const account of [
    { email, emailVerified: false },
    { email: "changed@example.org", emailVerified: true },
    { email, emailVerified: true, disabled: true },
    { emailVerified: true },
  ]) {
    const app = handlers({ account, finikUid: "owner" });
    await assert.rejects(app.createFinikPayment(req), {
      code: "failed-precondition", message: "EMAIL_VERIFICATION_REQUIRED",
    });
    assert.equal(app.calls.orders.length, 0);
    assert.equal((await app.getPremiumStatus(req)).active, true);
  }
  const app = handlers({ account: { email, emailVerified: true } });
  assert.equal((await app.createFinikPayment(req)).url, "https://qr.finik.kg/test");
  assert.deepEqual(app.calls.orders, ["owner"]);
});

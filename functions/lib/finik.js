"use strict";
const crypto = require("node:crypto");
// Only explicit standard mode enables public pricing. Test mode excludes all other users.
function quote(uid, env) {
  if (!uid) return null;

  // Стандартная цена
  if (env.FINIK_MODE === "standard") {
    return 499;
  }

  // Временная цена для проверки перед релизом
  if (env.FINIK_MODE === "preview") {
    return 10;
  }

  // Индивидуальное тестирование
  if (env.FINIK_MODE !== "test" ||
      uid !== env.FINIK_TEST_UID) {
    return null;
  }

  if (!env.FINIK_TEST_PRICE ||
      env.FINIK_TEST_PRICE === "10") {
    return 10;
  }

  return env.FINIK_TEST_PRICE === "20" ? 20 : null;
}
const PERIOD = 30 * 86400000;
const HOST = "us-central1-kyrgyztest-app.cloudfunctions.net";
const URL_BASE = "https://" + HOST;
const API = "api.acquiring.averspay.kg";
const publicKey = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuF/PUmhMPPidcMxhZBPb
BSGJoSphmCI+h6ru8fG8guAlcPMVlhs+ThTjw2LHABvciwtpj51ebJ4EqhlySPyT
hqSfXI6Jp5dPGJNDguxfocohaz98wvT+WAF86DEglZ8dEsfoumojFUy5sTOBdHEu
g94B4BbrJvjmBa1YIx9Azse4HFlWhzZoYPgyQpArhokeHOHIN2QFzJqeriANO+wV
aUMta2AhRVZHbfyJ36XPhGO6A5FYQWgjzkI65cxZs5LaNFmRx6pjnhjIeVKKgF99
4OoYCzhuR9QmWkPl7tL4Kd68qa/xHLz0Psnuhm0CStWOYUu3J7ZpzRK8GoEXRcr8
tQIDAQAB
-----END PUBLIC KEY-----`;
const hash = s => crypto.createHash("sha256").update(s).digest("hex");
const ref = (db, type, id) => db.collection("ktBilling").doc(type + "_" + hash(id));

function canonical(host, path, headers, body) {
  const extra = Object.keys(headers).filter(k => k.startsWith("x-api-")).sort()
    .map(k => k + ":" + headers[k]);
  const sorted = Object.fromEntries(Object.entries(body).sort(([a],[b]) => a.localeCompare(b)));
  return Buffer.from(["post", path, ["host:" + host, ...extra].join("&"), JSON.stringify(sorted)].join("\n"));
}

function authentic(headers, body, now, host = HOST, path = "/finikWebhook") {
  const ts = headers["x-api-timestamp"];
  if (!/^\d{13}$/.test(ts) || Math.abs(now - Number(ts)) > 300000 ||
      typeof headers.signature !== "string" || !body || typeof body !== "object" || Array.isArray(body)) return false;
  return crypto.verify("RSA-SHA256", canonical(host,path,headers,body),publicKey,
    Buffer.from(headers.signature, "base64"));
}

async function active(db, uid) {
  return (await activeUntil(db, uid)) !== null;
}

async function activeUntil(db, uid) {
  const d = (await ref(db,"access",uid).get()).data();
  return d?.uid === uid && Number.isSafeInteger(d.until) && d.until > Date.now() ? d.until : null;
}

async function create(db, uid, env, send = fetch, language) {
  const lang = language === "ru" ? "ru" : "ky";
  const price = quote(uid, env);
  if (!price) throw Error("Checkout disabled");
  const order = crypto.randomUUID();
  const now = Date.now();
  const account = env.FINIK_ACCOUNT_ID.trim();
  const lock = ref(db,"lock",uid);
  const record = ref(db,"order",order);
  const existing = await db.runTransaction(async t => {
    const prev = (await t.get(lock)).data();
    if (prev && prev.until > now) return prev.price === price ? (prev.url || "busy") : "busy";
    t.set(lock, {order, price, until: now + 60000});
    t.create(record, {uid, order, account, price, state:"pending", created:now});
    return null;
  });
  if (existing) return existing;
  const body = {Amount:price, CardType:"FINIK_QR", PaymentId:order, Currency:"KGS",
    RedirectUrl:URL_BASE + (lang === "ru" ? "/finikReturnRu" : "/finikReturn"), Lang:lang,
    Data:{accountId:account, name_en:"KyrgyzTest Premium", webhookUrl:URL_BASE + "/finikWebhook",
      description:"KyrgyzTest Premium - 30 days", endDate:now+900000}};
  const headers = {"content-type":"application/json","x-api-key":env.FINIK_API_KEY.trim(),
    "x-api-timestamp":String(Date.now())};
  headers.signature = crypto.sign("RSA-SHA256",canonical(API,"/v1/payment",headers,body),
    env.FINIK_PRIVATE_KEY).toString("base64");
  const res = await send("https://"+API+"/v1/payment", {method:"POST", redirect:"manual",
    signal:AbortSignal.timeout(12000),headers,body:JSON.stringify(body)});
  if(res.status !== 302) throw Error("Payment creation rejected");
  const url = new URL(res.headers.get("location"));
  if(url.protocol !== "https:" || url.username || url.password || url.port ||
     !/(^|\.)(finik|averspay)\.kg$/.test(url.hostname)) throw Error("Unexpected payment domain");
  await db.runTransaction(async t => {
    const current = (await t.get(lock)).data();
    if(current?.order === order) t.update(lock,{url:url.href,until:now+900000});
  });
  return url.href;
}

async function settle(db, body, now) {
  const order = body.fields?.paymentId;
  const tx = body.transactionId;
  if(typeof order !== "string" || !/^[0-9a-f-]{36}$/.test(order) ||
     typeof tx !== "string" || !tx.trim() || typeof body.status !== "string" ||
     body.status.toLowerCase() !== "succeeded" || ![10,20,499].includes(body.amount) ||
     (body.fields.amount != null && Number(body.fields.amount)!==body.amount) ||
     (body.currency != null && body.currency !== "KGS")) return false;
  const record = ref(db,"order",order), receipt = ref(db,"tx",tx);
  return db.runTransaction(async t => {
    const d = (await t.get(record)).data();
    if (!d || d.order !== order || d.price !== body.amount ||
        d.account !== body.data?.accountId) return false;
    const seen = (await t.get(receipt)).data();
    if (seen) return seen.order === order && d.tx === tx && d.state === "paid";
    if(d.state !== "pending") return false;
    const access = ref(db,"access",d.uid), lock = ref(db,"lock",d.uid);
    const prev = (await t.get(access)).data();
    const current = (await t.get(lock)).data();
    const until = Math.max(now,prev?.until || 0) + PERIOD;
    t.set(access,{uid:d.uid,until});
    t.create(receipt,{order,paidAt:now});
    t.update(record,{state:"paid",tx,paidAt:now,until});
    if(current?.order === order) t.delete(lock);
    return true;
  });
}
module.exports = {quote,activeUntil,active,create,authentic,settle,canonical};

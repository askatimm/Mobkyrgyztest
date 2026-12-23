const { setGlobalOptions } = require("firebase-functions/v2");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineJsonSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { hasRevenueCatEntitlement, RevenueCatUnavailableError } = require("./lib/video_access");

initializeApp();

const db = getFirestore();
const MAX_AI_CHECKS_PER_TOPIC = 4;
const MAX_AI_CHECKS_PER_LEVEL = 20;
const VIDEO_URL_TTL_SECONDS = 15 * 60;
const VIDEO_LEVELS = new Set(["A1", "A2", "B1", "B2", "C1"]);
const VIDEO_SPHERES = new Set([
  "personal",
  "professional",
  "social_cultural",
  "educational",
]);
const VIDEO_ACCESS_CONFIG = defineJsonSecret("VIDEO_ACCESS_CONFIG");

setGlobalOptions({ maxInstances: 10 });

function requireAuthenticatedUser(request) {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Authentication is required");
  }
  return uid;
}

function videoConfig() {
  const config = VIDEO_ACCESS_CONFIG.value();
  const minio = config?.minio;
  const revenueCat = config?.revenueCat;

  if (
    !minio?.endPoint ||
    !minio?.accessKey ||
    !minio?.secretKey ||
    !minio?.bucket ||
    !revenueCat?.apiKey ||
    !revenueCat?.entitlementId
  ) {
    logger.error("VIDEO_ACCESS_CONFIG is incomplete");
    throw new HttpsError("internal", "Video access is not configured");
  }

  return { minio, revenueCat };
}

function premiumConfig() {
  const revenueCat = VIDEO_ACCESS_CONFIG.value()?.revenueCat;
  if (!revenueCat?.apiKey || !revenueCat?.entitlementId) {
    logger.error("RevenueCat premium access is not configured");
    throw new HttpsError("internal", "Premium access is not configured");
  }
  return revenueCat;
}

function createMinioClient(config) {
  const useSSL = config.useSSL !== false;
  const port = Number(config.port || (useSSL ? 443 : 80));
  const defaultPort = useSSL ? 443 : 80;
  const authority = port === defaultPort
    ? config.endPoint
    : `${config.endPoint}:${port}`;
  return new S3Client({
    endpoint: `${useSSL ? "https" : "http"}://${authority}`,
    region: config.region || "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKey,
      secretAccessKey: config.secretKey,
    },
  });
}

function requireObjectKey(value, fieldName) {
  const key = typeof value === "string" ? value.trim() : "";
  if (
    !key ||
    key.startsWith("/") ||
    key.includes("..") ||
    key.includes("\\")
  ) {
    logger.error("Invalid video object key", { fieldName });
    throw new HttpsError("failed-precondition", "Invalid video metadata");
  }
  return key;
}

const finik = require("./lib/finik");
async function requirePremium(uid, config) {
  const until = await finik.activeUntil(db, uid);
  if (until !== null) return until;
  try {
    if (!(await hasRevenueCatEntitlement(uid, config))) {
      throw new HttpsError("permission-denied", "PREMIUM_REQUIRED");
    }
  } catch (error) {
    if (error instanceof RevenueCatUnavailableError) {
      logger.warn("RevenueCat premium lookup unavailable", { status: error.status ?? null });
      throw new HttpsError("unavailable", "Premium status is unavailable");
    }
    throw error;
  }
}

async function presignObject(client, bucket, objectKey) {
  return getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: bucket, Key: objectKey }),
    { expiresIn: VIDEO_URL_TTL_SECONDS }
  );
}

exports.getVideoLessons = onCall(
  {
    region: "us-central1",
    invoker: "public",
    secrets: [VIDEO_ACCESS_CONFIG],
  },
  async (request) => {
    const uid = requireAuthenticatedUser(request);
    const level = request.data?.level?.toString().trim().toUpperCase() || "";
    const sphere =
      request.data?.sphere?.toString().trim().toLowerCase() || "";

    if (!VIDEO_LEVELS.has(level) || !VIDEO_SPHERES.has(sphere)) {
      throw new HttpsError("invalid-argument", "Invalid video filters");
    }

    const config = videoConfig();
    await requirePremium(uid, config.revenueCat);

    const availableSnapshot = await db
      .collection("videos")
      .where("isActive", "==", true)
      .select("level")
      .get();
    const publishedLevels = new Set(
      availableSnapshot.docs.map((document) => document.get("level"))
    );
    const availableLevels = [...VIDEO_LEVELS].filter((item) =>
      publishedLevels.has(item)
    );

    const snapshot = await db
      .collection("videos")
      .where("level", "==", level)
      .where("sphere", "==", sphere)
      .where("isActive", "==", true)
      .get();
    const minio = createMinioClient(config.minio);

    const lessons = await Promise.all(
      snapshot.docs.map(async (document) => {
        const data = document.data();
        const thumbnailObjectKey = requireObjectKey(
          data.thumbnailObjectKey,
          "thumbnailObjectKey"
        );

        return {
          id: document.id,
          level: data.level,
          sphere: data.sphere,
          section: data.section,
          title: data.title || "",
          titleKy: data.titleKy || null,
          titleRu: data.titleRu || null,
          description: data.description || "",
          descriptionKy: data.descriptionKy || null,
          descriptionRu: data.descriptionRu || null,
          sectionTitle: data.sectionTitle || null,
          sectionTitleKy: data.sectionTitleKy || null,
          sectionTitleRu: data.sectionTitleRu || null,
          duration: Number(data.duration || 0),
          order: Number(data.order || 0),
          isActive: true,
          thumbnailUrl: await presignObject(
            minio,
            config.minio.bucket,
            thumbnailObjectKey
          ),
        };
      })
    );

    lessons.sort((first, second) => {
      const orderDifference = first.order - second.order;
      if (orderDifference !== 0) return orderDifference;
      return first.title.localeCompare(second.title);
    });

    return { lessons, availableLevels, expiresIn: VIDEO_URL_TTL_SECONDS };
  }
);

exports.getVideoPlaybackUrl = onCall(
  {
    region: "us-central1",
    invoker: "public",
    secrets: [VIDEO_ACCESS_CONFIG],
  },
  async (request) => {
    const uid = requireAuthenticatedUser(request);
    const videoId = request.data?.videoId?.toString().trim() || "";

    if (!/^[A-Za-z0-9_-]{1,128}$/.test(videoId)) {
      throw new HttpsError("invalid-argument", "Invalid video ID");
    }

    const config = videoConfig();
    await requirePremium(uid, config.revenueCat);

    const snapshot = await db.collection("videos").doc(videoId).get();
    if (!snapshot.exists || snapshot.data()?.isActive !== true) {
      throw new HttpsError("not-found", "Video lesson was not found");
    }

    const objectKey = requireObjectKey(
      snapshot.data().videoObjectKey,
      "videoObjectKey"
    );
    const minio = createMinioClient(config.minio);
    const url = await presignObject(minio, config.minio.bucket, objectKey);

    return { url, expiresIn: VIDEO_URL_TTL_SECONDS };
  }
);

async function callGemini(models, body, apiKey) {
  let lastError = null;

  for (const model of models) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        logger.info(`Trying ${model}, attempt ${attempt}`);

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: JSON.stringify(body),
          }
        );

        if (response.ok) {
          logger.info(`Gemini success with model: ${model}`);
          return await response.json();
        }

        const errorText = await response.text();
        lastError = errorText;

        logger.error(`Gemini error from ${model}`, {
          status: response.status,
          attempt,
          error: errorText,
        });

        if (
          response.status !== 503 &&
          response.status !== 429 &&
          response.status !== 404
        ) {
          throw new Error(errorText);
        }

        if (attempt < 3) {
          await new Promise((resolve) =>
            setTimeout(resolve, 2000 * attempt)
          );
        }
      } catch (e) {
        lastError = e.message;

        logger.error(`Gemini exception from ${model}`, {
          attempt,
          error: e.message,
        });

        if (attempt < 3) {
          await new Promise((resolve) =>
            setTimeout(resolve, 2000 * attempt)
          );
        }
      }
    }
  }

  throw new Error(lastError || "All Gemini models failed");
}

async function callOpenAI(prompt, schema, apiKey) {
  const response = await fetch(
    "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        messages: [
          {
            role: "system",
            content: `
You must return only valid JSON.
Do not use markdown.
Do not use code blocks.
Do not explain anything.
Return only a JSON object matching the requested schema.
    `,
          },
          {
            role: "user",
            content: prompt,
          },
        ],
        temperature: 0.1,
      }),
    }
  );

  const responseText = await response.text();

  if (!response.ok) {
    logger.error("OpenAI error", {
      status: response.status,
      error: responseText,
    });

    throw new Error(responseText);
  }

  const parsed = JSON.parse(responseText);

  logger.info("OpenAI full parsed response", {
    parsed,
  });

  const text = parsed.choices?.[0]?.message?.content || "{}";

  let parsedResult;

  try {
    parsedResult = JSON.parse(text);
  } catch (e) {
    logger.error("Failed to parse OpenAI content", {
      text,
      error: e.message,
    });

    throw new Error("OpenAI returned invalid JSON content");
  }

  parsedResult.score ??= 0;
  parsedResult.level ??= "";
  parsedResult.summary ??= "";
  parsedResult.correctedText ??= "";
  parsedResult.topicRelevance ??= "";
  parsedResult.topicScore ??= 0;
  parsedResult.topicComment ??= "";
  parsedResult.mistakes ??= [];

  parsedResult.mistakes = (parsedResult.mistakes || []).map((m) => ({
    original: m.original || m.text || "",
    corrected: m.corrected || m.correct || "",
    category: m.category || "Орфография",
    explanation: m.explanation || "",
  }));

  return {
    candidates: [
      {
        content: {
          parts: [
            {
              text: JSON.stringify(parsedResult),
            },
          ],
        },
      },
    ],
  };
}

exports.checkEssay = onCall(
  {
    region: "us-central1",
    invoker: "public",
    secrets: [VIDEO_ACCESS_CONFIG, "ESSAY_GEMINI_API_KEY", "ESSAY_OPENAI_API_KEY"],
  },
  async (request) => {
    logger.info("checkEssay START", {
  hasData: !!request.data,
  essayLength: request.data?.essay?.length || 0,
  targetLevel: request.data?.targetLevel || null,
  levelId: request.data?.levelId || null,
  taskId: request.data?.taskId || null,
  topic: request.data?.topic || null,
  uiLanguage: request.data?.uiLanguage || null,
});

    try {
      const essay = request.data?.essay?.toString().trim() || "";
      const levelId = request.data?.levelId?.toString() || "";
      const taskId = request.data?.taskId?.toString() || "";
      const requestedTopic = request.data?.topic?.toString() || "";
      const uiLanguage = request.data?.uiLanguage?.toString() || "ru";

      if (!request.auth?.uid) {
        throw new HttpsError(
          "unauthenticated",
          "Authentication is required"
        );
      }

      if (!essay) {
        throw new HttpsError("invalid-argument", "Essay is empty");
      }

      if (
        !taskId ||
        (levelId !== "level_b2" && levelId !== "level_c1")
      ) {
        throw new HttpsError(
          "invalid-argument",
          "Invalid writing topic"
        );
      }

      // Authorize before reading topics, charging usage, or calling an AI model.
      await requirePremium(request.auth.uid, premiumConfig());

      const userId = request.auth.uid;
      const dailyTopicRef = db
        .collection("users")
        .doc(userId)
        .collection("daily_topics")
        .doc(`${levelId}_writing`);
      const taskRef = db
        .collection("levels")
        .doc(levelId)
        .collection("sub_tests")
        .doc("writing")
        .collection("tasks")
        .doc(taskId);

      const [dailyTopicSnapshot, taskSnapshot] = await Promise.all([
        dailyTopicRef.get(),
        taskRef.get(),
      ]);

      const allowedTaskIds = dailyTopicSnapshot.exists
        ? dailyTopicSnapshot.data()?.taskIds || []
        : [];

      if (
        !taskSnapshot.exists ||
        !Array.isArray(allowedTaskIds) ||
        !allowedTaskIds.includes(taskId)
      ) {
        throw new HttpsError(
          "permission-denied",
          "Topic is not available to this user"
        );
      }

      const targetLevel = levelId === "level_c1" ? "C1" : "B2";
      const topic =
        taskSnapshot.data()?.question?.toString() ||
        requestedTopic;

      logger.info("VALIDATED TOPIC:", {
        userId,
        levelId,
        taskId,
        topic,
      });

      const apiKey = process.env.ESSAY_GEMINI_API_KEY;

      if (!apiKey) {
        throw new HttpsError("internal", "Missing ESSAY_GEMINI_API_KEY");
      }

      const usageRef = db
        .collection("ai_usage")
        .doc(`${userId}_${levelId}_writing_${taskId}`);
      const summaryRef = db
        .collection("ai_usage")
        .doc(`${userId}_${levelId}_writing_summary`);

      await db.runTransaction(async (transaction) => {
        const usageSnapshot = await transaction.get(usageRef);
        const summarySnapshot = await transaction.get(summaryRef);

        const usedChecks = Number(
          usageSnapshot.data()?.usedChecks || 0
        );
        const totalChecks = Number(
          summarySnapshot.data()?.totalChecks || 0
        );

        if (usedChecks >= MAX_AI_CHECKS_PER_TOPIC) {
          throw new HttpsError(
            "resource-exhausted",
            "AI_CHECK_LIMIT_REACHED"
          );
        }

        if (totalChecks >= MAX_AI_CHECKS_PER_LEVEL) {
          throw new HttpsError(
            "resource-exhausted",
            "AI_TOTAL_LIMIT_REACHED"
          );
        }

        transaction.set(
          usageRef,
          {
            usedChecks: usedChecks + 1,
            maxChecks: MAX_AI_CHECKS_PER_TOPIC,
            isPremium: false,
            topicId: `${levelId}_writing_${taskId}`,
            userId,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        transaction.set(
          summaryRef,
          {
            totalChecks: totalChecks + 1,
            maxChecks: MAX_AI_CHECKS_PER_LEVEL,
            userId,
            levelId,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      });

      const feedbackLanguage =
        uiLanguage === "ky" ? "Kyrgyz" : "Russian";

      const prompt = `
Сен кыргыз тили боюнча жазуу текшерүүчү адиссиң.
Окуучунун кыргыз тилиндеги эссесин текшерип, ЖАЛАҢ ГАНА туура JSON кайтар.

Деңгээли: ${targetLevel}
Тема: ${topic}

Эссе ар дайым кыргыз тилинде жазылат.
Бардык комментарийлерди жана түшүндүрмөлөрдү ${feedbackLanguage} тилинде жаз.

МААНИЛҮҮ:
- Эссе дайыма кыргыз тилинде жазылат
- correctedText талаасында тексттин оңдолгон кыргызча версиясы болушу керек
- correctedText толугу менен кыргыз тилинде болушу керек
- ЖАЛАҢ ГАНА чыныгы грамматикалык, орфографиялык, пунктуациялык жана маанини бузган сөз колдонуудагы каталарды тап

--------------------------------------------------

КАТА ДЕГЕН ЭМНЕ:

КАТА болушу үчүн төмөнкүлөрдүн бири болушу керек:
- грамматикалык эреже бузулган
- орфографиялык ката бар
- пунктуация туура эмес
- сөз туура эмес колдонулуп, мааниси бузулган

КАТА ЭМЕС:
- сүйлөмдү башкача жазса болот
- жакшыраак вариант бар
- текстти кыскартса болот
- стилистикалык жакшыртуу

ЭГЕР СҮЙЛӨМ ГРАММАТИКАЛЫК ЖАКТАН ТУУРА БОЛСО — АНЫ КАТА ДЕП БЕЛГИЛЕБЕ
ЭГЕР КҮМӨН БОЛСО — КАТА ДЕП БЕЛГИЛЕБЕ

--------------------------------------------------

mistake ТАЛАПТАРЫ:

- Ар бир mistake ЧЫН КАТА болушу керек
- Бир эле катаны кайталаба
- Максимум 5 ката көрсөт
- Болгону тизмени толтуруш үчүн жасалма ката ойлоп таппа
- Эгер чыныгы ката жок болсо, mistakes массиви бош болсун

corrected талаасында:
- ЧЫН КАТА БОЛГОН ЖЕРДИ ГАНА оңдо
- бүт сүйлөмдү кайра жазба
- маанисин өзгөртпө

category төмөнкүлөрдүн бири болушу керек:
- grammar
- spelling
- punctuation
- wrong_word_usage

--------------------------------------------------

ТЕМАГА БАҢА БЕРҮҮ:

- Эгер эссе темага такыр байланышпаса:
  topicRelevance = "OFF_TOPIC"
  topicScore = 0
  topicComment = "Эссе темага жооп бербейт"

- Эгер жарым-жартылай байланышса:
  topicRelevance = "PARTIAL"
  topicScore = 1-5

- Эгер толук жооп берсе:
  topicRelevance = "FULL"
  topicScore = 6-10

ЭЧ КАЧАН негизсиз "темасына туура" деп жазба
Эгер күмөн болсо — төмөн баа бер

--------------------------------------------------

БААЛОО ЭРЕЖЕЛЕРИ:

- level төмөнкүлөрдүн бири болушу керек: A1, A2, B1, B2, C1
- Эгер күмөн болсо — төмөнкү деңгээлди танда

Баа:
- 0–2 → өтө начар
- 3–4 → көп ката
- 5–6 → орточо
- 7–8 → жакшы
- 9–10 → дээрлик катасыз, жогорку деңгээл

--------------------------------------------------

ЖАСАЛУУЧУ ИШТЕР:

1. 0–10 аралыгында баа бер
2. деңгээлин аныкта
3. текстти кыргыз тилинде оңдо (correctedText)
4. кыскача summary жаз
5. каталарды түшүндүр (mistakes)
6. темага ылайыктуулугун баала
7. topicComment жаз

--------------------------------------------------

JSON ФОРМАТ:

ЖАЛАҢ ГАНА ушул структурада жооп кайтар:

{
  "score": number,
  "level": "A1|A2|B1|B2|C1",
  "summary": "string",
  "correctedText": "string",
  "topicRelevance": "FULL|PARTIAL|OFF_TOPIC",
  "topicScore": number,
  "topicComment": "string",
  "mistakes": [
    {
      "original": "string",
      "corrected": "string",
      "category": "grammar|spelling|punctuation|wrong_word_usage",
      "explanation": "string"
    }
  ]
}

Essay:
"""${essay}"""
`;

      const schema = {
        type: "object",
        properties: {
          score: { type: "integer" },
          level: { type: "string" },
          summary: { type: "string" },
          correctedText: { type: "string" },

          topicRelevance: { type: "string" },
          topicScore: { type: "integer" },
          topicComment: { type: "string" },

          mistakes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                original: { type: "string" },
                corrected: { type: "string" },
                category: { type: "string" },
                explanation: { type: "string" },
              },
              required: [
                "original",
                "corrected",
                "category",
                "explanation",
              ],
            },
          },
        },
        required: [
          "score",
          "level",
          "summary",
          "correctedText",
          "topicRelevance",
          "topicScore",
          "topicComment",
          "mistakes",
        ],
      };

      const requestBody = {
        systemInstruction: {
          parts: [
            {
              text: "Return only JSON. No markdown. No explanation outside JSON.",
            },
          ],
        },
        contents: [
          {
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: schema,
          temperature: 0.1,
        },
      };

      let data;

      try {
        data = await callGemini(
          [
            "gemini-2.5-flash",
            "gemini-2.0-flash",
          ],
          requestBody,
          apiKey
        );
      } catch (geminiError) {
        logger.error("Gemini failed, fallback to OpenAI", geminiError);

        const openAiKey = process.env.ESSAY_OPENAI_API_KEY;

        if (!openAiKey) {
          throw new HttpsError(
            "unavailable",
            "Missing ESSAY_OPENAI_API_KEY"
          );
        }

        data = await callOpenAI(
          prompt,
          schema,
          openAiKey
        );
      }

      let text = data?.candidates?.[0]?.content?.parts?.[0]?.text;

      if (!text && data?.choices?.[0]?.message?.content) {
        text = data.choices[0].message.content;
      }

      logger.info("AI raw response", { text });

      if (!text) {
        throw new HttpsError("internal", "Empty AI response");
      }

      try {
        return JSON.parse(text);
      } catch (parseError) {
        logger.error("JSON parse failed", {
          text,
          error: parseError.message,
        });

        throw new HttpsError(
          "internal",
          "AI returned invalid JSON"
        );
      }
    } catch (e) {
      logger.error("checkEssay failed", e);

      if (e instanceof HttpsError) {
        throw e;
      }

      throw new HttpsError(
        "internal",
        e.message || "Unknown error"
      );
    }
  }
);

const { onRequest } = require("firebase-functions/v2/https");
exports.getPremiumStatus = onCall({secrets:[VIDEO_ACCESS_CONFIG]}, async request => {
  const uid = requireAuthenticatedUser(request);
  try {
    const until = await requirePremium(uid,premiumConfig());
    return {active:true, finikUntil:until ?? null};
  } catch(e) {
    if(e.code === "permission-denied") return {active:false};
    throw e;
  }
});

exports.getFinikQuote = onCall({}, request => {
  const uid = requireAuthenticatedUser(request);
  const price = process.env.FINIK_ENABLED === "true" ? finik.quote(uid,process.env) : null;
  return {price,uid};
});

exports.createFinikPayment = onCall({
  secrets:["FINIK_ACCOUNT_ID","FINIK_PRIVATE_KEY","FINIK_API_KEY"],
  maxInstances:3
}, async request => {
  const uid = requireAuthenticatedUser(request);
  if (request.auth.token?.firebase?.sign_in_provider === "anonymous")
    throw new HttpsError("permission-denied","Sign in first");
  const price = finik.quote(uid,process.env);
  if(process.env.FINIK_ENABLED !== "true" || !price ||
      request.data?.expectedPrice !== price || request.data?.expectedUid !== uid)
    throw new HttpsError("failed-precondition","Checkout disabled");
  // Read the current address: the ID token may predate a verification or email change.
  const account = await getAuth().getUser(uid);
  if (account.disabled || !account.email || account.emailVerified !== true ||
      account.email !== request.auth.token?.email) {
    throw new HttpsError("failed-precondition", "EMAIL_VERIFICATION_REQUIRED");
  }
  try {
    const url = await finik.create(db,uid,process.env,fetch,request.data?.lang);
    if(url !== "busy") return {url};
  } catch {
    logger.error("Finik checkout failed");
  }
  throw new HttpsError("unavailable","Retry later");
});

exports.finikWebhook = onRequest({maxInstances:3}, async (req,res) => {
  if(req.method !== "POST" || !req.is("application/json") ||
     Object.keys(req.query).length || req.rawBody.length > 65536) return res.sendStatus(400);
  try {
    if(!finik.authentic(req.headers,req.body,Date.now())) return res.sendStatus(403);
    if(!await finik.settle(db,req.body,Date.now())) {
      logger.warn("Finik: signed event did not match order");
      return res.sendStatus(409);
    }
    return res.sendStatus(200);
  } catch {
    logger.error("Finik settlement failed");
    return res.sendStatus(503);
  }
});

exports.finikCheckout = onRequest({}, (req,res) => {
  res.set("Cache-Control","no-store");
  res.set("Referrer-Policy","no-referrer");
  res.set("X-Frame-Options","DENY");
  return res.sendFile(__dirname + "/checkout.html");
});

function returnPage(lang){
 const ky=lang==='ky';
 const title=ky?'Колдонмого кайтыңыз':'Вернитесь в приложение';
 return '<!doctype html><html lang="'+lang+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>KyrgyzTest Premium</title>'+
 '<style>*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;background:#eff4fc;color:#142a58;font:16px/1.5 system-ui,sans-serif;padding:18px}main{max-width:420px;padding:30px 22px;text-align:center;background:white;border-radius:24px;box-shadow:0 10px 36px #142a5812}header{font-size:20px;font-weight:750;color:#2654c9}h1{font-size:24px;line-height:1.25}section{padding:16px;border-radius:16px;background:#eaf7ef;color:#14633e}p{color:#455676}svg{margin-top:26px}</style>'+
 '<main><header>KyrgyzTest Premium</header><svg aria-hidden="true" width="46" height="58" viewBox="0 0 46 58" fill="none" stroke="#2654c9" stroke-width="3" stroke-linecap="round"><rect x="7" y="2" width="32" height="54" rx="7"/><path d="M20 49h6M17 26h13m-7-7-7 7 7 7"/></svg><h1>'+title+'</h1><section>'+
 (ky?'Finik төлөмдү ырастагандан кийин Premium 30 күнгө автоматтык түрдө иштетилет.':'После подтверждения оплаты в Finik Premium активируется автоматически на 30 дней.')+
 '</section><p>'+(ky?'Бул өтмөктү жаап, KyrgyzTest колдонмосуна кайтыңыз. Кайра кирүүнүн кереги жок.':'Закройте эту вкладку и вернитесь в KyrgyzTest. Повторно входить в аккаунт не нужно.')+'</p></main></html>';
}
function makeReturn(lang) {
  return onRequest({}, (req,res) => {
    res.set("Cache-Control","no-store");
    res.set("Referrer-Policy","no-referrer");
    res.set("X-Frame-Options","DENY");
    return res.status(200).type("html").send(returnPage(lang));
  });
}
exports.finikReturn = makeReturn("ky");
exports.finikReturnRu = makeReturn("ru");

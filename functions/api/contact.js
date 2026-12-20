// Cloudflare Pages Function: POST /api/contact -> Cloudflare Email Service
// Primary path: native `[[send_email]]` binding (`env.EMAIL`) configured in wrangler.toml.
// Fallback path: Cloudflare Email Service REST API using `CF_EMAIL_API_TOKEN` + `CF_ACCOUNT_ID`.

const DEFAULT_ACCOUNT_ID = "6b4c3a2c1e2e9efec84588045de443ba";
const DEFAULT_FROM = "contact@81.studio";
const DEFAULT_TO = "contact@81.studio";

const ALLOWED_ORIGINS = new Set([
  "https://81.studio",
  "https://www.81.studio",
  "https://studio81-landing.pages.dev",
]);

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.studio81-landing\.pages\.dev$/i.test(origin)) return true;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function jsonResponse(body, status, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };
  if (origin && isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export async function onRequestOptions(context) {
  const origin = context.request.headers.get("Origin") || "";
  if (!isAllowedOrigin(origin)) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin || "https://81.studio",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    },
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const origin = request.headers.get("Origin") || "";
  if (!isAllowedOrigin(origin)) {
    return jsonResponse({ ok: false, error: "Origin not permitted." }, 403, origin);
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, origin);
  }

  // Silent honeypot drop for automated bots
  if (payload && typeof payload.company === "string" && payload.company.trim() !== "") {
    return jsonResponse({ ok: true, id: "accepted" }, 200, origin);
  }

  const name = typeof payload?.name === "string" ? payload.name.trim().slice(0, 120) : "";
  const email = typeof payload?.email === "string" ? payload.email.trim().slice(0, 254) : "";
  const topic = typeof payload?.topic === "string" && payload.topic.trim()
    ? payload.topic.trim().slice(0, 120)
    : "Studio81 Inquiry";
  const message = typeof payload?.message === "string" ? payload.message.trim().slice(0, 5000) : "";

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ ok: false, error: "Please enter a valid email address." }, 400, origin);
  }
  if (!message || message.length < 8) {
    return jsonResponse({ ok: false, error: "Please include a short note (at least 8 characters)." }, 400, origin);
  }

  const fromAddr = (env && typeof env.CONTACT_FROM === "string" && env.CONTACT_FROM.trim()) || DEFAULT_FROM;
  const toAddr = (env && typeof env.CONTACT_TO === "string" && env.CONTACT_TO.trim()) || DEFAULT_TO;
  const subject = `[Studio81] ${topic}${name ? ` (${name})` : ""}`;
  const text = [
    `Topic: ${topic}`,
    `From: ${name ? `${name} <${email}>` : email}`,
    `Origin: ${origin || "81.studio"}`,
    `Timestamp: ${new Date().toISOString()}`,
    "",
    message,
  ].join("\n");

  // 1. Primary path: Cloudflare Email Service native `send_email` binding
  if (env && env.EMAIL && typeof env.EMAIL.send === "function") {
    try {
      const result = await env.EMAIL.send({
        from: fromAddr,
        to: toAddr,
        replyTo: email,
        subject,
        text,
      });
      return jsonResponse(
        { ok: true, id: (result && (result.messageId || result.id)) || "sent", via: "cloudflare-email-binding" },
        200,
        origin,
      );
    } catch (err) {
      const detail = err && err.message ? String(err.message).slice(0, 200) : "binding send error";
      return jsonResponse(
        {
          ok: false,
          fallback: true,
          error: "Could not deliver via Cloudflare Email Service. Use contact@81.studio or Open in mail client below.",
          detail,
        },
        503,
        origin,
      );
    }
  }

  // 2. Fallback path: Cloudflare Email Service REST API
  const cfToken = env && typeof env.CF_EMAIL_API_TOKEN === "string" ? env.CF_EMAIL_API_TOKEN.trim() : "";
  if (cfToken) {
    const accountId = (env.CF_ACCOUNT_ID && env.CF_ACCOUNT_ID.trim()) || DEFAULT_ACCOUNT_ID;
    try {
      const resp = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/email/sending/send`,
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${cfToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: fromAddr,
            to: [toAddr],
            reply_to: email,
            subject,
            text,
          }),
        },
      );

      if (!resp.ok) {
        const detail = await resp.text().catch(() => "");
        return jsonResponse(
          {
            ok: false,
            fallback: true,
            error: `Cloudflare Email Service returned HTTP ${resp.status}. Please use contact@81.studio directly.`,
            detail: detail.slice(0, 200),
          },
          503,
          origin,
        );
      }

      const data = await resp.json().catch(() => ({}));
      return jsonResponse(
        { ok: true, id: (data && data.result && data.result.message_id) || "sent", via: "cloudflare-email-api" },
        200,
        origin,
      );
    } catch {
      return jsonResponse(
        {
          ok: false,
          fallback: true,
          error: "Unable to reach Cloudflare Email Service right now. Please use contact@81.studio directly.",
        },
        503,
        origin,
      );
    }
  }

  return jsonResponse(
    {
      ok: false,
      fallback: true,
      error: "Cloudflare Email Service binding is not active yet. Use contact@81.studio or Open in mail client below.",
    },
    503,
    origin,
  );
}

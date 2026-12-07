// @ts-nocheck -- Supabase Edge Runtime provides Deno globals and JSR imports.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const sha256Hex = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") {
    return json({ status: "error", code: "METHOD_NOT_ALLOWED" }, 405);
  }

  const token = request.headers.get("x-validation-token") || "";
  if (token.length !== 64 || !/^[0-9a-f]{64}$/.test(token)) {
    return json({ status: "error", code: "VALIDATION_AUTH_REQUIRED" }, 401);
  }

  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > 512) {
    return json({ status: "error", code: "REQUEST_TOO_LARGE" }, 413);
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 512) {
    return json({ status: "error", code: "REQUEST_TOO_LARGE" }, 413);
  }

  let body: { action?: string };
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ status: "error", code: "INVALID_JSON" }, 400);
  }
  if (body?.action !== "run_suite") {
    return json({ status: "error", code: "VALIDATION_ACTION_INVALID" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ status: "error", code: "VALIDATION_BACKEND_NOT_CONFIGURED" }, 503);
  }

  try {
    const tokenHash = await sha256Hex(token);
    const upstream = await fetch(new URL("/rest/v1/rpc/billion_validation_run", supabaseUrl), {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        authorization: "Bearer " + serviceRoleKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({ p_token_hash: tokenHash }),
    });
    const result = await upstream.json().catch(() => null);
    if (!upstream.ok || result?.status !== "passed") {
      return json({ status: "failed", code: "SYNTHETIC_VALIDATION_FAILED" }, 502);
    }
    return json(result, 200);
  } catch {
    return json({ status: "error", code: "VALIDATION_BACKEND_UNAVAILABLE" }, 502);
  }
});

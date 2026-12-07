import { createHash, scryptSync, timingSafeEqual } from "node:crypto";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const sameSecret = (provided, expected) => {
  const providedHash = createHash("sha256").update(String(provided || "")).digest();
  const expectedHash = createHash("sha256").update(String(expected || "")).digest();
  return timingSafeEqual(providedHash, expectedHash);
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ status: "ok", service: "billion-validation-worker" });
    }

    if (url.pathname !== "/validate") {
      return json({ status: "error", code: "NOT_FOUND" }, 404);
    }
    if (request.method !== "POST") {
      return json({ status: "error", code: "METHOD_NOT_ALLOWED" }, 405);
    }

    const expectedToken = String(env.BILLION_VALIDATION_TOKEN || "");
    const providedToken = String(request.headers.get("x-validation-token") || "");
    if (expectedToken.length < 32 || !sameSecret(providedToken, expectedToken)) {
      return json({ status: "error", code: "VALIDATION_AUTH_REQUIRED" }, 401);
    }

    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 512) {
      return json({ status: "error", code: "REQUEST_TOO_LARGE" }, 413);
    }

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ status: "error", code: "INVALID_JSON" }, 400);
    }

    if (body?.action === "scrypt_probe") {
      try {
        const started = performance.now();
        const digest = scryptSync(
          "billion-synthetic-runtime-probe",
          "00112233445566778899aabbccddeeff",
          32,
        );
        const derivationMs = Number((performance.now() - started).toFixed(2));
        if (digest.length !== 32) {
          return json({ status: "failed", code: "SCRYPT_OUTPUT_INVALID" }, 500);
        }
        return json({ status: "passed", digest_bytes: digest.length, derivation_ms: derivationMs });
      } catch {
        return json({ status: "failed", code: "SCRYPT_RUNTIME_FAILED" }, 503);
      }
    }

    if (body?.action !== "run_suite") {
      return json({ status: "error", code: "VALIDATION_ACTION_INVALID" }, 400);
    }

    const upstreamUrl = String(env.SUPABASE_VALIDATION_FUNCTION_URL || "");
    if (!upstreamUrl) {
      return json({ status: "error", code: "VALIDATION_BACKEND_NOT_CONFIGURED" }, 503);
    }

    try {
      const upstream = await fetch(upstreamUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-validation-token": expectedToken,
        },
        body: JSON.stringify({ action: "run_suite" }),
      });
      const result = await upstream.json().catch(() => null);
      if (!upstream.ok || result?.status !== "passed") {
        return json({ status: "failed", code: "SYNTHETIC_VALIDATION_FAILED" }, 502);
      }
      return json(result, 200);
    } catch {
      return json({ status: "error", code: "VALIDATION_BACKEND_UNAVAILABLE" }, 502);
    }
  },
};

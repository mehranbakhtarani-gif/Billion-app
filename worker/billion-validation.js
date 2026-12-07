import { scryptSync } from "node:crypto";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const SCRYPT_REFERENCE_HEX = "e615bbfa26e9791946df60132b4ffb23715e55270d0419da1dba83987eea14ef";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ status: "ok", service: "billion-validation-worker" });
    }

    const pathname = url.pathname.replace(/\\/+$/, "") || "/";
    if (pathname !== "/validate") {
      return json({ status: "error", code: "NOT_FOUND", path: pathname }, 404);
    }

    if (request.method === "POST") {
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
      if (body?.action !== "run_suite") {
        return json({ status: "error", code: "VALIDATION_ACTION_INVALID" }, 400);
      }
    } else if (request.method !== "GET") {
      return json({ status: "error", code: "METHOD_NOT_ALLOWED" }, 405);
    }

    const expectedToken = String(env.BILLION_VALIDATION_TOKEN || "");
    const upstreamUrl = String(env.SUPABASE_VALIDATION_FUNCTION_URL || "");
    if (expectedToken.length !== 64 || !upstreamUrl) {
      return json({ status: "error", code: "VALIDATION_BACKEND_NOT_CONFIGURED" }, 503);
    }

    try {
      const started = performance.now();
      const wallStarted = Date.now();
      let digest;
      for (let i = 0; i < 1; i += 1) {
        digest = scryptSync(
          "billion-synthetic-runtime-probe",
          "00112233445566778899aabbccddeeff",
          32,
        );
      }
      const derivationMs = Number((performance.now() - started).toFixed(2));
      const wallMs = Date.now() - wallStarted;
      const referenceMatch = digest?.toString("hex") === SCRYPT_REFERENCE_HEX;
      if (digest?.length !== 32 || !referenceMatch) {
        return json({ status: "failed", code: "SCRYPT_RUNTIME_FAILED" }, 503);
      }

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

      return json({
        ...result,
        scrypt: {
          digest_bytes: digest.length,
          reference_match: referenceMatch,
          iterations: 1,
          derivation_ms: derivationMs,
          wall_ms: wallMs,
        },
      });
    } catch {
      return json({ status: "error", code: "VALIDATION_BACKEND_UNAVAILABLE" }, 502);
    }
  },
};

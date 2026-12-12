import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signs a webhook payload using timestamp + raw body (`v1=<hmac_sha256>`).
 */
export function signPayload(secret, timestampSec, rawBody) {
  const signedContent = `${timestampSec}.${rawBody}`;
  const digest = createHmac("sha256", secret)
    .update(signedContent)
    .digest("hex");
  return `t=${timestampSec},v1=${digest}`;
}

/**
 * Verifies a `X-Relay-Signature` header in constant time and checks replay window.
 */
export function verifySignature(
  secret,
  signatureHeader,
  rawBody,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = 300
) {
  if (!signatureHeader || typeof signatureHeader !== "string") {
    return { valid: false, reason: "missing_header" };
  }

  const parts = Object.fromEntries(
    signatureHeader.split(",").map((kv) => {
      const idx = kv.indexOf("=");
      return idx === -1 ? [kv, ""] : [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()];
    })
  );

  const timestamp = Number(parts.t);
  const sigHex = parts.v1;
  if (!Number.isFinite(timestamp) || !sigHex) {
    return { valid: false, reason: "malformed_header" };
  }

  if (Math.abs(nowSec - timestamp) > toleranceSec) {
    return { valid: false, reason: "timestamp_expired" };
  }

  const expectedHex = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const a = Buffer.from(sigHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, reason: "signature_mismatch" };
  }

  return { valid: true, timestamp };
}

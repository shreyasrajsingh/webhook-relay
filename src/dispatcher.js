import { signPayload } from "./crypto.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function deliverWithRetry({
  store,
  endpoint,
  deliveryId,
  eventType,
  rawBody,
  maxAttempts = 3,
  baseBackoffMs = 50,
  timeoutMs = 3000,
}) {
  let lastStatusCode = null;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timestampSec = Math.floor(Date.now() / 1000);
    const signature = signPayload(endpoint.secret, timestampSec, rawBody);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-relay-event": eventType,
          "x-relay-delivery": deliveryId,
          "x-relay-signature": signature,
        },
        body: rawBody,
        signal: controller.signal,
      });

      lastStatusCode = response.status;
      if (response.ok) {
        store.updateDelivery(deliveryId, {
          status: "delivered",
          attempts: attempt,
          lastStatusCode,
          lastError: null,
        });
        return { deliveryId, status: "delivered", attempts: attempt, statusCode: lastStatusCode };
      }

      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }

    const isFinal = attempt === maxAttempts;
    store.updateDelivery(deliveryId, {
      status: isFinal ? "dead_letter" : "retrying",
      attempts: attempt,
      lastStatusCode,
      lastError,
    });

    if (!isFinal) {
      await sleep(baseBackoffMs * 2 ** (attempt - 1));
    }
  }

  return {
    deliveryId,
    status: "dead_letter",
    attempts: maxAttempts,
    statusCode: lastStatusCode,
    error: lastError,
  };
}

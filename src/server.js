import http from "node:http";
import { verifySignature } from "./crypto.js";
import { deliverWithRetry } from "./dispatcher.js";
import { TokenBucketLimiter } from "./rate_limiter.js";
import { RelayStore } from "./store.js";

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

async function readBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error("payload_too_large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createRelayApp({
  dbPath = process.env.RELAY_DB_PATH || ":memory:",
  rateCapacity = 60,
  rateRefillPerSec = 5,
  maxAttempts = 3,
  baseBackoffMs = 50,
} = {}) {
  const store = new RelayStore(dbPath);
  const limiter = new TokenBucketLimiter({
    capacity: rateCapacity,
    refillPerSec: rateRefillPerSec,
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    const clientKey = req.headers["x-api-key"] || req.socket.remoteAddress || "anon";

    if (url.pathname === "/health" && req.method === "GET") {
      return sendJson(res, 200, { status: "ok", service: "webhook-relay" });
    }

    const rate = limiter.consume(String(clientKey));
    if (!rate.allowed) {
      return sendJson(
        res,
        429,
        { error: "rate_limit_exceeded", retryAfterSec: rate.retryAfterSec },
        { "retry-after": String(rate.retryAfterSec) }
      );
    }

    try {
      if (url.pathname === "/v1/endpoints" && req.method === "GET") {
        return sendJson(res, 200, { endpoints: store.listEndpoints() });
      }

      if (url.pathname === "/v1/endpoints" && req.method === "POST") {
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}");
        if (!body.url || !body.secret || !Array.isArray(body.eventTypes)) {
          return sendJson(res, 400, {
            error: "url, secret, and eventTypes[] are required",
          });
        }
        const endpoint = store.createEndpoint({
          url: body.url,
          secret: body.secret,
          eventTypes: body.eventTypes,
        });
        return sendJson(res, 201, { endpoint });
      }

      if (url.pathname === "/v1/events" && req.method === "POST") {
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}");
        if (!body.eventType || body.data === undefined) {
          return sendJson(res, 400, { error: "eventType and data are required" });
        }

        const endpoints = store.findSubscribedEndpoints(body.eventType);
        const eventPayload = JSON.stringify({
          eventType: body.eventType,
          data: body.data,
          emittedAt: new Date().toISOString(),
        });

        const deliveries = await Promise.all(
          endpoints.map(async (ep) => {
            const deliveryId = store.createDelivery({
              endpointId: ep.id,
              eventType: body.eventType,
              payload: eventPayload,
            });
            return deliverWithRetry({
              store,
              endpoint: ep,
              deliveryId,
              eventType: body.eventType,
              rawBody: eventPayload,
              maxAttempts,
              baseBackoffMs,
            });
          })
        );

        return sendJson(res, 202, {
          matchedEndpoints: endpoints.length,
          deliveries,
        });
      }

      if (url.pathname === "/v1/deliveries" && req.method === "GET") {
        const limit = Number(url.searchParams.get("limit") || 50);
        return sendJson(res, 200, {
          deliveries: store.listDeliveries(Math.min(Math.max(limit, 1), 200)),
        });
      }

      if (url.pathname === "/v1/verify" && req.method === "POST") {
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}");
        const result = verifySignature(
          body.secret,
          body.signatureHeader,
          body.rawBody
        );
        return sendJson(res, result.valid ? 200 : 401, result);
      }

      return sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "internal_error";
      const code = msg === "payload_too_large" ? 413 : 400;
      return sendJson(res, code, { error: msg });
    }
  });

  return {
    server,
    store,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          store.close();
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8080);
  const app = createRelayApp({ dbPath: process.env.RELAY_DB_PATH || "relay.db" });
  app.server.listen(port, () => {
    console.log(`webhook-relay listening on :${port}`);
  });
}

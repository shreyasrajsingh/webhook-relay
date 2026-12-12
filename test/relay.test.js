import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { signPayload, verifySignature } from "../src/crypto.js";
import { createRelayApp } from "../src/server.js";

let app;
let relayUrl;
let receiver;
let receiverUrl;
let receiverBehavior = { failTimes: 0, calls: 0, lastSig: "", lastBody: "" };

before(async () => {
  receiver = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");
    receiverBehavior.calls++;
    receiverBehavior.lastSig = String(req.headers["x-relay-signature"] || "");
    receiverBehavior.lastBody = body;

    if (receiverBehavior.calls <= receiverBehavior.failTimes) {
      res.writeHead(500);
      res.end("temporary error");
      return;
    }
    res.writeHead(200);
    res.end("ok");
  });

  await new Promise((resolve) => {
    receiver.listen(0, "127.0.0.1", () => {
      const addr = receiver.address();
      receiverUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  app = createRelayApp({
    dbPath: ":memory:",
    rateCapacity: 10,
    rateRefillPerSec: 0.1,
    maxAttempts: 3,
    baseBackoffMs: 10,
  });

  await new Promise((resolve) => {
    app.server.listen(0, "127.0.0.1", () => {
      const addr = app.server.address();
      relayUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await app.close();
  await new Promise((resolve) => receiver.close(resolve));
});

describe("HMAC signing & verification", () => {
  it("accepts valid signatures and rejects tampered or expired ones", () => {
    const now = 1_700_000_000;
    const body = '{"hello":"world"}';
    const sig = signPayload("top-secret", now, body);

    assert.equal(verifySignature("top-secret", sig, body, now + 5).valid, true);
    assert.equal(
      verifySignature("top-secret", sig, '{"hello":"tampered"}', now + 5).reason,
      "signature_mismatch"
    );
    assert.equal(
      verifySignature("top-secret", sig, body, now + 600).reason,
      "timestamp_expired"
    );
  });
});

describe("Webhook delivery, retries & rate limiting", () => {
  it("registers an endpoint, retries transient 500s, and verifies delivered HMAC", async () => {
    receiverBehavior = { failTimes: 1, calls: 0, lastSig: "", lastBody: "" };

    const regRes = await fetch(`${relayUrl}/v1/endpoints`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "test-client" },
      body: JSON.stringify({
        url: `${receiverUrl}/hook`,
        secret: "whsec_12345",
        eventTypes: ["invoice.paid"],
      }),
    });
    assert.equal(regRes.status, 201);

    const emitRes = await fetch(`${relayUrl}/v1/events`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "test-client" },
      body: JSON.stringify({
        eventType: "invoice.paid",
        data: { invoiceId: "inv_99", amountCents: 4900 },
      }),
    });
    assert.equal(emitRes.status, 202);
    const emitJson = await emitRes.json();
    assert.equal(emitJson.matchedEndpoints, 1);
    assert.equal(emitJson.deliveries[0].status, "delivered");
    assert.equal(emitJson.deliveries[0].attempts, 2);

    const check = verifySignature(
      "whsec_12345",
      receiverBehavior.lastSig,
      receiverBehavior.lastBody
    );
    assert.equal(check.valid, true);

    const logsRes = await fetch(`${relayUrl}/v1/deliveries`, {
      headers: { "x-api-key": "test-client" },
    });
    const logs = await logsRes.json();
    assert.equal(logs.deliveries[0].status, "delivered");
  });

  it("enforces token-bucket rate limit with 429 and Retry-After", async () => {
    let saw429 = false;
    for (let i = 0; i < 15; i++) {
      const r = await fetch(`${relayUrl}/v1/endpoints`, {
        headers: { "x-api-key": "burst-client" },
      });
      if (r.status === 429) {
        saw429 = true;
        assert.ok(Number(r.headers.get("retry-after")) >= 1);
        break;
      }
    }
    assert.equal(saw429, true);
  });
});

# webhook-relay

A lightweight, self-hostable webhook delivery gateway built with **Node.js 24+ (`node:http`, `node:sqlite`, `node:crypto`)** and **Docker**. Supports subscriber registration, HMAC-SHA256 payload signing with replay-window protection, per-client token-bucket rate limiting, and exponential-backoff delivery retries.

## Features

- **SQLite Persistence (`node:sqlite`):** WAL-mode SQLite storage for registered endpoints and delivery attempt logs without external database servers.
- **HMAC-SHA256 Signing & Replay Protection:** Signs outbound webhooks with `X-Relay-Signature: t=<unix>,v1=<hex>` and verifies signatures in constant time (`crypto.timingSafeEqual`) within a 300s window.
- **Token-Bucket Rate Limiter:** Protects ingestion endpoints per API key/IP and emits standard `429 Too Many Requests` + `Retry-After` headers.
- **Exponential Backoff & Dead-Letter State:** Retries transient `5xx`/network failures before marking deliveries `dead_letter`.
- **OpenAPI 3.1 & Docker Ready:** Includes `openapi.yaml` and a lean `node:24-alpine` `Dockerfile` with `HEALTHCHECK`.

## Quickstart

```bash
git clone https://github.com/shreyasrajsingh/webhook-relay.git
cd webhook-relay

# Run integration tests
npm test

# Start the server locally
npm start
```

### Docker

```bash
docker build -t webhook-relay .
docker run -p 8080:8080 -v relay_data:/data webhook-relay
```

## API Overview

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Service health check |
| `POST` | `/v1/endpoints` | Register a subscriber URL, secret, and event types |
| `GET` | `/v1/endpoints` | List registered endpoints |
| `POST` | `/v1/events` | Dispatch signed webhooks to matching subscribers |
| `GET` | `/v1/deliveries` | Inspect delivery status (`delivered`, `retrying`, `dead_letter`) |
| `POST` | `/v1/verify` | Verify an `X-Relay-Signature` header |

## License

[MIT](LICENSE)

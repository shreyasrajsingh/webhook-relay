import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export class RelayStore {
  constructor(dbPath = ":memory:") {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS endpoints (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        secret TEXT NOT NULL,
        event_types TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY,
        endpoint_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_status_code INTEGER,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (endpoint_id) REFERENCES endpoints(id) ON DELETE CASCADE
      );
    `);
  }

  createEndpoint({ url, secret, eventTypes }) {
    const id = `ep_${randomUUID().slice(0, 12)}`;
    const createdAt = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO endpoints (id, url, secret, event_types, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    );
    stmt.run(id, url, secret, JSON.stringify(eventTypes), createdAt);
    return { id, url, eventTypes, active: true, createdAt };
  }

  listEndpoints() {
    const rows = this.db
      .prepare(
        `SELECT id, url, event_types, active, created_at FROM endpoints ORDER BY created_at DESC`
      )
      .all();
    return rows.map((r) => ({
      id: r.id,
      url: r.url,
      eventTypes: JSON.parse(r.event_types),
      active: Boolean(r.active),
      createdAt: r.created_at,
    }));
  }

  findSubscribedEndpoints(eventType) {
    const rows = this.db
      .prepare(
        `SELECT id, url, secret, event_types FROM endpoints WHERE active = 1`
      )
      .all();
    return rows
      .map((r) => ({
        id: r.id,
        url: r.url,
        secret: r.secret,
        eventTypes: JSON.parse(r.event_types),
      }))
      .filter(
        (ep) =>
          ep.eventTypes.includes("*") || ep.eventTypes.includes(eventType)
      );
  }

  createDelivery({ endpointId, eventType, payload }) {
    const id = `dlv_${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO deliveries (id, endpoint_id, event_type, payload, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`
      )
      .run(id, endpointId, eventType, payload, now, now);
    return id;
  }

  updateDelivery(id, { status, attempts, lastStatusCode = null, lastError = null }) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE deliveries
         SET status = ?, attempts = ?, last_status_code = ?, last_error = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(status, attempts, lastStatusCode, lastError, now, id);
  }

  listDeliveries(limit = 50) {
    return this.db
      .prepare(
        `SELECT id, endpoint_id, event_type, status, attempts, last_status_code, last_error, created_at, updated_at
         FROM deliveries
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(limit);
  }

  close() {
    this.db.close();
  }
}

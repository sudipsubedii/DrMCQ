import { DurableObject } from "cloudflare:workers";

const MAX_DEVICES = 2;
const MAX_LABEL_LENGTH = 80;
const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;
const UID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function cleanLabel(value) {
  if (typeof value !== "string") return "Unknown device";
  const label = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_LABEL_LENGTH);
  return label || "Unknown device";
}

async function hashCredential(credential) {
  const bytes = new TextEncoder().encode(credential);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function publicDevice(row, currentCredentialHash, activeCredentialHash = null) {
  return {
    id: row.device_id,
    label: row.label,
    createdAt: new Date(Number(row.created_at)).toISOString(),
    lastSeenAt: new Date(Number(row.last_seen_at)).toISOString(),
    isCurrent: row.credential_hash === currentCredentialHash,
    isActive: row.credential_hash === activeCredentialHash
  };
}

export class UserDeviceRegistry extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS registry_owner (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        uid TEXT NOT NULL
      );
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS registered_devices (
        device_id TEXT PRIMARY KEY,
        credential_hash TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
    `);
    this.ctx.storage.sql.exec(
      "CREATE INDEX IF NOT EXISTS registered_devices_created_idx ON registered_devices(created_at);"
    );
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS revoked_credentials (
        credential_hash TEXT PRIMARY KEY,
        revoked_at INTEGER NOT NULL
      );
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS active_sessions (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        credential_hash TEXT NOT NULL,
        activated_at INTEGER NOT NULL
      );
    `);
  }

  async fetch(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/operate") {
      return json({ error: "NOT_FOUND" }, 404);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "INVALID_JSON" }, 400);
    }

    const uid = body?.uid;
    const action = body?.action;
    const credential = body?.credential;
    if (typeof uid !== "string" || !UID_PATTERN.test(uid)) {
      return json({ error: "INVALID_USER" }, 400);
    }
    if (typeof credential !== "string" || !CREDENTIAL_PATTERN.test(credential)) {
      return json({ error: "INVALID_DEVICE_CREDENTIAL" }, 400);
    }
    if (!["register", "list", "remove", "activate-session", "bootstrap-session", "check-session", "release-session"].includes(action)) {
      return json({ error: "INVALID_ACTION" }, 400);
    }

    const credentialHash = await hashCredential(credential);
    const ownerMatches = this.ctx.storage.transactionSync(() => {
      const owner = this.ctx.storage.sql.exec(
        "SELECT uid FROM registry_owner WHERE singleton = 1"
      ).toArray()[0];
      if (!owner) {
        this.ctx.storage.sql.exec(
          "INSERT INTO registry_owner (singleton, uid) VALUES (1, ?)", uid
        );
        return true;
      }
      return owner.uid === uid;
    });
    if (!ownerMatches) return json({ error: "REGISTRY_OWNER_MISMATCH" }, 409);

    if (action === "register") return this.registerDevice(credentialHash, cleanLabel(body.label));
    if (action === "list") return this.listDevices(credentialHash);
    if (action === "activate-session") return this.activateSession(credentialHash);
    if (action === "bootstrap-session") return this.bootstrapSession(credentialHash);
    if (action === "check-session") return this.checkSession(credentialHash);
    if (action === "release-session") return this.releaseSession(credentialHash);
    return this.removeDevice(credentialHash, body.deviceId);
  }

  registerDevice(credentialHash, label) {
    const deviceId = crypto.randomUUID();
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const revoked = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM revoked_credentials WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (revoked) return { error: "DEVICE_REVOKED" };

      const existing = this.ctx.storage.sql.exec(
        "SELECT device_id FROM registered_devices WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];

      if (existing) {
        this.ctx.storage.sql.exec(
          "UPDATE registered_devices SET label = ?, last_seen_at = ? WHERE device_id = ?",
          label, now, existing.device_id
        );
        return { deviceId: existing.device_id, alreadyRegistered: true };
      }

      const count = Number(this.ctx.storage.sql.exec(
        "SELECT COUNT(*) AS count FROM registered_devices"
      ).one().count);
      if (count >= MAX_DEVICES) return { error: "DEVICE_LIMIT_REACHED" };

      this.ctx.storage.sql.exec(
        "INSERT INTO registered_devices (device_id, credential_hash, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
        deviceId, credentialHash, label, now, now
      );
      return { deviceId, alreadyRegistered: false };
    });

    if (result.error === "DEVICE_REVOKED") {
      return json({ error: result.error, message: "This browser credential was revoked when the device was removed. Use a fresh browser installation or another trusted device." }, 403);
    }
    if (result.error) {
      return json({ error: result.error, maximumDevices: MAX_DEVICES, message: "This account already has two registered devices. Remove a device from a trusted device before registering another." }, 409);
    }

    return json({ ok: true, ...result, maximumDevices: MAX_DEVICES });
  }

  listDevices(credentialHash) {
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const revoked = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM revoked_credentials WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (revoked) return { error: "DEVICE_REVOKED" };

      const current = this.ctx.storage.sql.exec(
        "SELECT device_id FROM registered_devices WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (!current) return { error: "DEVICE_NOT_REGISTERED" };

      this.ctx.storage.sql.exec(
        "UPDATE registered_devices SET last_seen_at = ? WHERE device_id = ?",
        now, current.device_id
      );
      const rows = this.ctx.storage.sql.exec(
        "SELECT device_id, credential_hash, label, created_at, last_seen_at FROM registered_devices ORDER BY created_at ASC, device_id ASC"
      ).toArray();
      const active = this.ctx.storage.sql.exec(
        "SELECT a.credential_hash, d.device_id, d.label FROM active_sessions a LEFT JOIN registered_devices d ON d.credential_hash = a.credential_hash WHERE a.singleton = 1"
      ).toArray()[0];
      const sessionReleased = Boolean(active?.credential_hash?.startsWith("released:"));
      return {
        devices: rows.map(row => publicDevice(row, credentialHash, active?.credential_hash || null)),
        sessionActive: Boolean(active && active.credential_hash === credentialHash),
        sessionUnclaimed: !active,
        sessionInUse: Boolean(active && !sessionReleased && active.credential_hash !== credentialHash),
        activeDeviceId: active?.device_id || null,
        activeDeviceLabel: active?.label || null
      };
    });

    if (result.error === "DEVICE_REVOKED") {
      return json({ error: result.error, message: "This browser was removed from the account and no longer has access." }, 403);
    }
    if (result.error) {
      return json({ error: result.error, message: "This browser is not registered for this account." }, 403);
    }
    return json({ ok: true, maximumDevices: MAX_DEVICES, devices: result.devices, sessionActive: result.sessionActive, sessionUnclaimed: result.sessionUnclaimed, sessionInUse: result.sessionInUse, activeDeviceId: result.activeDeviceId, activeDeviceLabel: result.activeDeviceLabel });
  }


  activateSession(credentialHash) {
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const revoked = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM revoked_credentials WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (revoked) return { error: "DEVICE_REVOKED" };
      const device = this.ctx.storage.sql.exec(
        "SELECT device_id FROM registered_devices WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (!device) return { error: "DEVICE_NOT_REGISTERED" };
      this.ctx.storage.sql.exec(
        "INSERT INTO active_sessions (singleton, credential_hash, activated_at) VALUES (1, ?, ?) ON CONFLICT(singleton) DO UPDATE SET credential_hash = excluded.credential_hash, activated_at = excluded.activated_at",
        credentialHash, now
      );
      this.ctx.storage.sql.exec(
        "UPDATE registered_devices SET last_seen_at = ? WHERE device_id = ?",
        now, device.device_id
      );
      return { ok: true, activatedAt: now };
    });
    if (result.error === "DEVICE_REVOKED") return json({ error: result.error, message: "This browser was removed from the account and can no longer start a session." }, 403);
    if (result.error) return json({ error: result.error, message: "This browser is not registered for this account." }, 403);
    return json({ ...result, sessionActive: true });
  }

  bootstrapSession(credentialHash) {
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const revoked = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM revoked_credentials WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (revoked) return { error: "DEVICE_REVOKED" };
      const device = this.ctx.storage.sql.exec(
        "SELECT device_id FROM registered_devices WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (!device) return { error: "DEVICE_NOT_REGISTERED" };
      const active = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM active_sessions WHERE singleton = 1"
      ).toArray()[0];
      if (!active) {
        this.ctx.storage.sql.exec(
          "INSERT INTO active_sessions (singleton, credential_hash, activated_at) VALUES (1, ?, ?)",
          credentialHash, now
        );
      } else if (active.credential_hash !== credentialHash) {
        return {
          error: active.credential_hash.startsWith("released:") ? "SESSION_NOT_ACTIVE" : "SESSION_REPLACED"
        };
      }
      this.ctx.storage.sql.exec(
        "UPDATE registered_devices SET last_seen_at = ? WHERE device_id = ?",
        now, device.device_id
      );
      return { ok: true, sessionActive: true, bootstrapped: !active };
    });
    if (result.error === "DEVICE_REVOKED") return json({ error: result.error, message: "This browser was removed from the account." }, 403);
    if (result.error === "DEVICE_NOT_REGISTERED") return json({ error: result.error, message: "This browser is not registered for this account." }, 403);
    if (result.error === "SESSION_NOT_ACTIVE") return json({ error: result.error, message: "The previous session ended. Sign in again or choose Take over session on this device." }, 409);
    if (result.error === "SESSION_REPLACED") return json({ error: result.error, message: "This account is active on another device. Choose Take over session to move it here." }, 409);
    return json(result);
  }

  checkSession(credentialHash) {
    const result = this.ctx.storage.transactionSync(() => {
      const revoked = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM revoked_credentials WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (revoked) return { error: "DEVICE_REVOKED" };
      const device = this.ctx.storage.sql.exec(
        "SELECT device_id FROM registered_devices WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (!device) return { error: "DEVICE_NOT_REGISTERED" };
      const active = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM active_sessions WHERE singleton = 1"
      ).toArray()[0];
      if (!active) return { error: "SESSION_NOT_ACTIVE" };
      if (active.credential_hash.startsWith("released:")) return { error: "SESSION_NOT_ACTIVE" };
      if (active.credential_hash !== credentialHash) return { error: "SESSION_REPLACED" };
      return { sessionActive: true };
    });
    if (result.error === "DEVICE_REVOKED") return json({ error: result.error, message: "This browser was removed from the account." }, 403);
    if (result.error === "DEVICE_NOT_REGISTERED") return json({ error: result.error, message: "This browser is not registered for this account." }, 403);
    if (result.error === "SESSION_NOT_ACTIVE") return json({ error: result.error, message: "There is no active session. Sign in again or choose Take over session on this device." }, 409);
    if (result.error === "SESSION_REPLACED") return json({ error: result.error, message: "This account became active on another device. Choose Take over session to move it here." }, 409);
    return json({ ok: true, sessionActive: true });
  }

  releaseSession(credentialHash) {
    const result = this.ctx.storage.transactionSync(() => {
      const revoked = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM revoked_credentials WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (revoked) return { error: "DEVICE_REVOKED" };
      const device = this.ctx.storage.sql.exec(
        "SELECT device_id FROM registered_devices WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (!device) return { error: "DEVICE_NOT_REGISTERED" };
      const active = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM active_sessions WHERE singleton = 1"
      ).toArray()[0];
      if (active && active.credential_hash === credentialHash) {
        // Retain a release marker so a different still-signed-in browser cannot
        // silently claim the session after logout. A fresh login must activate it.
        this.ctx.storage.sql.exec(
          "UPDATE active_sessions SET credential_hash = ?, activated_at = ? WHERE singleton = 1",
          "released:" + credentialHash, Date.now()
        );
      }
      return { ok: true, sessionReleased: Boolean(active && active.credential_hash === credentialHash) };
    });
    if (result.error === "DEVICE_REVOKED") return json({ error: result.error }, 403);
    if (result.error) return json({ error: result.error }, 403);
    return json(result);
  }

  removeDevice(credentialHash, targetDeviceId) {
    if (typeof targetDeviceId !== "string" || targetDeviceId.length < 10 || targetDeviceId.length > 100) {
      return json({ error: "INVALID_DEVICE_ID" }, 400);
    }
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const current = this.ctx.storage.sql.exec(
        "SELECT device_id FROM registered_devices WHERE credential_hash = ?",
        credentialHash
      ).toArray()[0];
      if (!current) return { error: "DEVICE_NOT_REGISTERED" };
      const active = this.ctx.storage.sql.exec(
        "SELECT credential_hash FROM active_sessions WHERE singleton = 1"
      ).toArray()[0];
      if (!active || active.credential_hash.startsWith("released:")) return { error: "SESSION_NOT_ACTIVE" };
      if (active.credential_hash !== credentialHash) return { error: "SESSION_REPLACED" };
      if (current.device_id === targetDeviceId) return { error: "CANNOT_REMOVE_CURRENT_DEVICE" };

      const target = this.ctx.storage.sql.exec(
        "SELECT device_id, credential_hash FROM registered_devices WHERE device_id = ?",
        targetDeviceId
      ).toArray()[0];
      if (!target) return { error: "DEVICE_NOT_FOUND" };

      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO revoked_credentials (credential_hash, revoked_at) VALUES (?, ?)",
        target.credential_hash, now
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM registered_devices WHERE device_id = ?",
        targetDeviceId
      );
      this.ctx.storage.sql.exec(
        "UPDATE registered_devices SET last_seen_at = ? WHERE device_id = ?",
        now, current.device_id
      );
      const rows = this.ctx.storage.sql.exec(
        "SELECT device_id, credential_hash, label, created_at, last_seen_at FROM registered_devices ORDER BY created_at ASC, device_id ASC"
      ).toArray();
      return { devices: rows.map(row => publicDevice(row, credentialHash)) };
    });

    if (result.error === "DEVICE_NOT_REGISTERED") {
      return json({ error: result.error, message: "Only a registered device can manage registered devices." }, 403);
    }
    if (result.error === "SESSION_NOT_ACTIVE") return json({ error: result.error, message: "Sign in again to activate this device before managing registered devices." }, 409);
    if (result.error === "SESSION_REPLACED") return json({ error: result.error, message: "This account is active on another device. Take over the session before managing registered devices." }, 409);
    if (result.error === "CANNOT_REMOVE_CURRENT_DEVICE") {
      return json({ error: result.error, message: "Use another registered device to remove this device." }, 400);
    }
    if (result.error === "DEVICE_NOT_FOUND") {
      return json({ error: result.error }, 404);
    }
    if (result.error) return json({ error: result.error }, 400);
    return json({ ok: true, maximumDevices: MAX_DEVICES, devices: result.devices });
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "drmcq-device-registry" });
    }
    // The public Worker intentionally exposes no device-management route.
    // Pages Functions use the Durable Object binding to reach the class.
    return json({ error: "NOT_FOUND" }, 404);
  }
};
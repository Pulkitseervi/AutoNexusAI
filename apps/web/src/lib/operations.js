const volatileOperations = new Map();
const cacheLimit = 8;

async function fingerprint(payload) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Secure request retry support is unavailable in this browser.");
  }
  const serialized = JSON.stringify(payload);
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(serialized),
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readLedger(storageKey) {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Session storage may be unavailable; use the in-memory retry cache below.
  }
  return volatileOperations.get(storageKey) ?? [];
}

function writeLedger(storageKey, ledger) {
  volatileOperations.set(storageKey, ledger);
  try {
    if (ledger.length) sessionStorage.setItem(storageKey, JSON.stringify(ledger));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The in-memory cache still preserves keys while this page remains open.
  }
}

export async function operationKeyFor(scope, payload) {
  const storageKey = `autonexus:operation:${scope}`;
  const payloadHash = await fingerprint(payload);
  const ledger = readLedger(storageKey);
  const existing = ledger.find((entry) => entry.payloadHash === payloadHash);
  if (existing) return existing.operationKey;

  if (!globalThis.crypto?.randomUUID) {
    throw new Error("Secure request IDs are unavailable in this browser.");
  }

  const operationKey = globalThis.crypto.randomUUID();
  writeLedger(storageKey, [...ledger, { payloadHash, operationKey }].slice(-cacheLimit));
  return operationKey;
}

export function completeOperation(scope, operationKey) {
  const storageKey = `autonexus:operation:${scope}`;
  writeLedger(
    storageKey,
    readLedger(storageKey).filter((entry) => entry.operationKey !== operationKey),
  );
}

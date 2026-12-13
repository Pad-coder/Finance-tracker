import { createHash, randomBytes } from "node:crypto";
import argon2 from "argon2";

const ARGON2_OPTIONS: argon2.Options & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 19_456, // 19 MiB (OWASP minimum recommended, safe for 512MB containers)
  timeCost: 2,
  parallelism: 1,
};

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const prop = record[key];
      if (prop !== undefined) {
        sorted[key] = sortJsonKeys(prop);
      }
    }
    return sorted;
  }
  if (typeof value === "bigint") {
    return value.toString(10);
  }
  return value;
}

export function canonicalRequestHash(method: string, path: string, body: unknown): string {
  const canonical = JSON.stringify({
    method: method.toUpperCase(),
    path,
    body: sortJsonKeys(body),
  });
  return sha256Hex(canonical);
}

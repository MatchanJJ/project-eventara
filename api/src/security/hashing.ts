import bcrypt from "bcryptjs";

// server/app/core/security/hashing.py: bcrypt for passwords, SHA-256 for tokens kept server-side.

/** bcrypt.gensalt()'s default cost in the Python API. */
export const BCRYPT_COST = 12;

/**
 * Python's bcrypt 5 raises ValueError for input over 72 bytes, which the API answers with a
 * 500. bcryptjs would hash only the first 72 bytes instead, so refuse here the same way.
 */
export class PasswordTooLongError extends Error {
  constructor() {
    super("password cannot be longer than 72 bytes");
  }
}

function checkLength(value: string) {
  if (new TextEncoder().encode(value).length > 72) throw new PasswordTooLongError();
}

export async function hashString(value: string): Promise<string> {
  checkLength(value);
  return bcrypt.hash(value, BCRYPT_COST);
}

/** bcryptjs reads the $2b$ hashes Python's bcrypt writes. */
export async function verifyHash(plain: string, hashed: string): Promise<boolean> {
  checkLength(plain);
  return bcrypt.compare(plain, hashed);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** hmac.compare_digest for two hex digests. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A six-digit code from a CSPRNG, as secrets.choice("0123456789") six times. */
export function generateOtp(length = 6): string {
  const digits: string[] = [];
  const bytes = new Uint8Array(1);
  while (digits.length < length) {
    crypto.getRandomValues(bytes);
    if (bytes[0]! < 250) digits.push(String(bytes[0]! % 10)); // 250 = 25 * 10: no modulo bias
  }
  return digits.join("");
}

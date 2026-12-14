import bcrypt from "bcryptjs";

/** Port of server/app/core/security/hashing.py: bcrypt, cost 12 by default (bcrypt.gensalt()). */
export const DEFAULT_COST = 12;

export class PasswordTooLongError extends Error {
  constructor() {
    super("password cannot be longer than 72 bytes");
  }
}

/** bcrypt 5 (Python) refuses input over 72 bytes; bcryptjs would silently truncate, so refuse here too. */
function checkLength(value: string) {
  if (new TextEncoder().encode(value).length > 72) throw new PasswordTooLongError();
}

export async function hashString(value: string, cost = DEFAULT_COST): Promise<string> {
  checkLength(value);
  return bcrypt.hash(value, cost);
}

export async function verifyHash(plain: string, hashed: string): Promise<boolean> {
  checkLength(plain);
  return bcrypt.compare(plain, hashed);
}

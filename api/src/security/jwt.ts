// HS256 JSON Web Tokens with PyJWT's rules (jwt.encode / jwt.decode in token_service.py), on
// WebCrypto. Only what the API uses: HS256, exp and iat checks with no leeway.

export class JwtError extends Error {}
/** PyJWT's ExpiredSignatureError: the signature is good but exp has passed. */
export class JwtExpiredError extends JwtError {}

export type Claims = Record<string, unknown>;

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new JwtError("Invalid crypto padding");
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "="));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

const keys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keys.set(secret, key);
  }
  return key;
}

/** Signs `claims` as PyJWT does: header keys sorted, compact JSON, claims in insertion order. */
export async function encodeJwt(claims: Claims, secret: string): Promise<string> {
  const header = base64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = base64url(encoder.encode(JSON.stringify(claims)));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(`${header}.${payload}`));
  return `${header}.${payload}.${base64url(new Uint8Array(signature))}`;
}

const isInteger = (value: unknown) => typeof value === "number" && Number.isInteger(value);

/**
 * Verifies an HS256 token and returns its claims. Like PyJWT: the signature is checked first,
 * then exp (expired when exp <= now) and iat (refused when it is in the future).
 */
export async function decodeJwt(token: string, secret: string, now = Date.now()): Promise<Claims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new JwtError("Not enough segments");
  const [header, payload, signature] = parts as [string, string, string];
  let headerJson: Claims;
  let claims: unknown;
  try {
    headerJson = JSON.parse(new TextDecoder().decode(fromBase64url(header)));
    claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
  } catch {
    throw new JwtError("Invalid header or payload");
  }
  if (headerJson?.alg !== "HS256") throw new JwtError("The specified alg value is not allowed");
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromBase64url(signature), encoder.encode(`${header}.${payload}`));
  if (!valid) throw new JwtError("Signature verification failed");
  if (claims === null || typeof claims !== "object" || Array.isArray(claims)) throw new JwtError("Invalid payload string: must be a json object");

  const { exp, iat } = claims as Claims;
  const seconds = Math.floor(now / 1000);
  if (exp !== undefined) {
    if (!isInteger(exp)) throw new JwtError("Expiration Time claim (exp) must be an integer.");
    if ((exp as number) <= seconds) throw new JwtExpiredError("Signature has expired");
  }
  if (iat !== undefined) {
    if (!isInteger(iat)) throw new JwtError("Issued At claim (iat) must be an integer.");
    if ((iat as number) > seconds) throw new JwtError("The token is not yet valid (iat)");
  }
  return claims as Claims;
}

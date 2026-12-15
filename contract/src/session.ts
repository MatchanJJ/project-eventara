import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { inject } from "vitest";
import { PASSWORD, USERS, type UserName } from "./fixtures.ts";
import { call } from "./http.ts";
import { mailbox, otpOf } from "./mail.ts";
import { sessionCachePath } from "./session-cache.ts";

export type Session = { access: string; refresh: string };

/**
 * Signs in the way a person does: password, then the code from the login mail.
 * Returns the tokens from /auth/login/verify.
 */
export async function signInWith(email: string, password = PASSWORD): Promise<Session> {
  const started = Date.now() - 1_000;
  const login = await call("POST", "/auth/login", { json: { email, password } });
  if (login.status !== 200) throw new Error(`Login as ${email} answered ${login.status}: ${JSON.stringify(login.body)}`);
  const { verification_token } = login.body as { verification_token: string };

  const code = otpOf(await mailbox.latest(email, { subject: /login code/i, after: started }));
  const verify = await call("POST", "/auth/login/verify", { json: { token: verification_token, code } });
  if (verify.status !== 200) throw new Error(`Login code for ${email} answered ${verify.status}: ${JSON.stringify(verify.body)}`);
  const { access_token, refresh_token } = verify.body as { access_token: string; refresh_token: string };
  return { access: access_token, refresh: refresh_token };
}

/**
 * A fixture user's session, signed in once per run and shared by every file. Login allows
 * 10 attempts per account a minute, so signing in again in each file would run into it.
 * Access tokens are stateless and fixture ids never change, so a token stays valid across
 * database resets; refresh tokens are stored in the database, so tests that use one as a
 * refresh token sign in with signInWith() instead.
 */
export async function sessionOf(user: UserName): Promise<Session> {
  const path = sessionCachePath(inject("runId"));
  const cache: Partial<Record<UserName, Session>> = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const cached = cache[user];
  if (cached) return cached;
  const session = await signInWith(USERS[user].email);
  writeFileSync(path, JSON.stringify({ ...cache, [user]: session }));
  return session;
}

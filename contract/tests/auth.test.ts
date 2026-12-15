import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { expectContract, useDatabase } from "../src/contract.ts";
import { PASSWORD, USERS } from "../src/fixtures.ts";
import { call, type Reply } from "../src/http.ts";
import { expired, forged, SECRETS } from "../src/jwt.ts";
import { linkTokenOf, mailbox, mailContract, otpOf, type Mail } from "../src/mail.ts";
import { runs } from "../src/ported.ts";
import { signInWith } from "../src/session.ts";

// The /auth routes, from the scenarios in server/tests/functional/test_auth_usecase.py,
// sent over HTTP. Each case records the reply, and the mail it sends where there is one.

const post = (path: string, json: unknown) => call("POST", path, { json });

/**
 * Runs a request and returns its reply with the first mail it sends to `to`. Mail that was
 * there before is skipped by id rather than by time, so a mail from the request just before
 * (the login mail before a resend, say) is never taken for this one's.
 */
async function withMail(to: string, subject: RegExp, request: () => Promise<Reply>): Promise<[Reply, Mail]> {
  const seen = await mailbox.ids(to);
  const reply = await request();
  return [reply, await mailbox.latest(to, { subject, skip: seen })];
}

const NEW_EMAIL = "new-person@example.com";

useDatabase();

describe.runIf(runs("auth"))("auth", () => {
  describe("POST /auth/register", () => {
    let verificationToken: string;

    it("registers a new account and mails a verification link", async () => {
      const [reply, mail] = await withMail(NEW_EMAIL, /verify/i, () =>
        post("/auth/register", { email: NEW_EMAIL, password: PASSWORD, accepted_terms_and_privacy_policy: true }),
      );
      await expectContract("auth", "register", reply);
      await expectContract("auth", "register-mail", mailContract(mail));
      verificationToken = linkTokenOf(mail, "/verify/");
    });

    it("refuses an email that is taken", async () => {
      await expectContract("auth", "register-taken", await post("/auth/register", { email: USERS.participant.email, password: PASSWORD, accepted_terms_and_privacy_policy: true }));
    });

    it("validates the body", async () => {
      await expectContract("auth", "register-invalid", {
        empty: await post("/auth/register", {}),
        reservedDomain: await post("/auth/register", { email: "someone@example.test", password: PASSWORD, accepted_terms_and_privacy_policy: true }),
        shortPassword: await post("/auth/register", { email: "short@example.com", password: "short", accepted_terms_and_privacy_policy: true }),
        termsNotAccepted: await post("/auth/register", { email: "terms@example.com", password: PASSWORD, accepted_terms_and_privacy_policy: false }),
        notJson: await call("POST", "/auth/register", { headers: { "content-type": "application/json" }, json: undefined }),
      });
    });

    describe("GET /auth/verify/{token}", () => {
      it("verifies the email, signs the user in and mails a confirmation", async () => {
        const [reply, mail] = await withMail(NEW_EMAIL, /verified/i, () => call("GET", `/auth/verify/${verificationToken}`));
        await expectContract("auth", "verify", reply);
        await expectContract("auth", "verify-mail", mailContract(mail));
      });

      it("refuses a token that was already used", async () => {
        await expectContract("auth", "verify-again", await call("GET", `/auth/verify/${verificationToken}`));
      });

      it("refuses an expired token", async () => {
        await expectContract("auth", "verify-expired", await call("GET", `/auth/verify/${expired(verificationToken, SECRETS.verification)}`));
      });

      it("refuses a token with a bad signature, or no token at all", async () => {
        await expectContract("auth", "verify-invalid", {
          forged: await call("GET", `/auth/verify/${forged(verificationToken)}`),
          garbage: await call("GET", "/auth/verify/not-a-token"),
        });
      });
    });
  });

  describe("POST /auth/resend-verification", () => {
    it("mails an unverified account a new link", async () => {
      const [reply, mail] = await withMail(USERS.unverified.email, /verify/i, () => post("/auth/resend-verification", { email: USERS.unverified.email }));
      await expectContract("auth", "resend-verification", reply);
      await expectContract("auth", "resend-verification-mail", mailContract(mail));
    });

    it("answers the same for unknown and verified addresses", async () => {
      await expectContract("auth", "resend-verification-silent", {
        unknown: await post("/auth/resend-verification", { email: "nobody@example.com" }),
        verified: await post("/auth/resend-verification", { email: USERS.participant.email }),
        inactive: await post("/auth/resend-verification", { email: USERS.inactive.email }),
      });
    });
  });

  describe("POST /auth/login and /auth/login/verify", () => {
    let otpToken: string;
    let code: string;

    it("accepts the password and mails a login code", async () => {
      const [reply, mail] = await withMail(USERS.participant.email, /login code/i, () => post("/auth/login", { email: USERS.participant.email, password: PASSWORD }));
      await expectContract("auth", "login", reply);
      await expectContract("auth", "login-mail", mailContract(mail));
      otpToken = (reply.body as { verification_token: string }).verification_token;
      code = otpOf(mail);
    });

    it("accepts the code once, returns tokens and sets the auth cookies", async () => {
      await expectContract("auth", "login-verify", await post("/auth/login/verify", { token: otpToken, code }));
      await expectContract("auth", "login-verify-used-code", await post("/auth/login/verify", { token: otpToken, code }));
    });

    it("burns the code on a wrong guess, so the right code then fails too", async () => {
      const started = Date.now() - 1_000;
      const login = await post("/auth/login", { email: USERS.leader.email, password: PASSWORD });
      const token = (login.body as { verification_token: string }).verification_token;
      const right = otpOf(await mailbox.latest(USERS.leader.email, { subject: /login code/i, after: started }));
      const wrong = right === "000000" ? "111111" : "000000";
      await expectContract("auth", "login-verify-wrong-code", {
        wrong: await post("/auth/login/verify", { token, code: wrong }),
        rightAfterWrong: await post("/auth/login/verify", { token, code: right }),
      });
    });

    it("refuses an expired or forged login token, and a malformed code", async () => {
      await expectContract("auth", "login-verify-invalid", {
        expired: await post("/auth/login/verify", { token: expired(otpToken, SECRETS.verification), code }),
        forged: await post("/auth/login/verify", { token: forged(otpToken), code }),
        shortCode: await post("/auth/login/verify", { token: otpToken, code: "12345" }),
      });
    });

    it("refuses wrong passwords and accounts that may not sign in", async () => {
      const login = (email: string, password = PASSWORD) => post("/auth/login", { email, password });
      await expectContract("auth", "login-refused", {
        wrongPassword: await login(USERS.participant.email, "Wrong-password-1"),
        unknownEmail: await login("nobody@example.com"),
        unverified: await login(USERS.unverified.email),
        inactive: await login(USERS.inactive.email),
        deleted: await login(USERS.deleted.email),
        locked: await login(USERS.locked.email),
        deletionGraceExpired: await login(USERS.graceExpired.email),
        missingPassword: await post("/auth/login", { email: USERS.participant.email }),
      });
    });

    it("locks an account after five wrong passwords", async () => {
      const attempts: Reply[] = [];
      for (let i = 0; i < 5; i++) attempts.push(await post("/auth/login", { email: USERS.lockout.email, password: "Wrong-password-1" }));
      const afterwards = await post("/auth/login", { email: USERS.lockout.email, password: PASSWORD });
      await expectContract("auth", "login-lockout", { attempts, afterwards });
    });

    it("allows 10 attempts per account a minute", async () => {
      // A fresh unknown address each run: the counter lives outside the database.
      const email = `rate-${randomUUID()}@example.com`;
      const replies: Reply[] = [];
      for (let i = 0; i < 11; i++) replies.push(await call("POST", "/auth/login", { json: { email, password: PASSWORD }, capture: ["retry-after"] }));
      expect(replies.slice(0, 10).map((r) => r.status)).toEqual(Array(10).fill(401));
      const limited = replies[10]!;
      const message = (limited.body as { message: string }).message;
      const seconds = Number(/in (\d+) second/.exec(message)?.[1]);
      expect(seconds).toBeGreaterThan(0);
      expect(seconds).toBeLessThanOrEqual(60);
      // Retry-After and the message carry the same remaining seconds. Both become <seconds>
      // when they agree; a Retry-After that is missing or differs stays as it is and fails.
      const retryAfter = limited.headers["retry-after"];
      await expectContract("auth", "login-rate-limited", {
        status: limited.status,
        retryAfter: retryAfter === String(seconds) ? "<seconds>" : (retryAfter ?? null),
        body: { ...(limited.body as object), message: message.replace(String(seconds), "<seconds>") },
      });
    });
  });

  describe("POST /auth/login/resend-otp", () => {
    it("mails a new code with a new token", async () => {
      // Wait for the login mail first, so that it is skipped as mail that was there before.
      const [login] = await withMail(USERS.volunteer.email, /login code/i, () => post("/auth/login", { email: USERS.volunteer.email, password: PASSWORD }));
      const token = (login.body as { verification_token: string }).verification_token;
      const [reply, mail] = await withMail(USERS.volunteer.email, /login code/i, () => post("/auth/login/resend-otp", { token }));
      await expectContract("auth", "resend-otp", reply);
      await expectContract("auth", "resend-otp-mail", mailContract(mail));
      await expectContract("auth", "resend-otp-invalid", {
        expired: await post("/auth/login/resend-otp", { token: expired(token, SECRETS.verification) }),
        forged: await post("/auth/login/resend-otp", { token: forged(token) }),
        empty: await post("/auth/login/resend-otp", { token: "" }),
      });
    });
  });

  describe("POST /auth/refresh and /auth/logout", () => {
    let refresh: string;
    let access: string;

    beforeAll(async () => {
      ({ refresh, access } = await signInWith(USERS.organizer.email));
    });

    it("exchanges a refresh token for new tokens", async () => {
      const reply = await post("/auth/refresh", { refresh_token: refresh });
      await expectContract("auth", "refresh", reply);
      await expectContract("auth", "refresh-reused", await post("/auth/refresh", { refresh_token: refresh }));
      refresh = (reply.body as { refresh_token: string }).refresh_token;
    });

    it("refuses expired, forged and access tokens", async () => {
      await expectContract("auth", "refresh-invalid", {
        expired: await post("/auth/refresh", { refresh_token: expired(refresh, SECRETS.refresh) }),
        forged: await post("/auth/refresh", { refresh_token: forged(refresh) }),
        accessToken: await post("/auth/refresh", { refresh_token: access }),
        empty: await post("/auth/refresh", { refresh_token: "" }),
      });
    });

    it("logs out, and logging out again or with an expired token still succeeds", async () => {
      await expectContract("auth", "logout", {
        first: await post("/auth/logout", { refresh_token: refresh }),
        again: await post("/auth/logout", { refresh_token: refresh }),
        expired: await post("/auth/logout", { refresh_token: expired(refresh, SECRETS.refresh) }),
      });
      await expectContract("auth", "refresh-after-logout", await post("/auth/refresh", { refresh_token: refresh }));
    });

    it("refuses a forged token or an access token", async () => {
      await expectContract("auth", "logout-invalid", {
        forged: await post("/auth/logout", { refresh_token: forged(refresh) }),
        accessToken: await post("/auth/logout", { refresh_token: access }),
      });
    });
  });

  describe("POST /auth/forgot-password and /auth/reset-password/{token}", () => {
    let resetToken: string;

    it("mails a reset link to a verified account", async () => {
      const [reply, mail] = await withMail(USERS.resetter.email, /reset/i, () => post("/auth/forgot-password", { email: USERS.resetter.email }));
      await expectContract("auth", "forgot-password", reply);
      await expectContract("auth", "forgot-password-mail", mailContract(mail));
      resetToken = linkTokenOf(mail, "reset");
    });

    it("answers the same for addresses it will not mail", async () => {
      await expectContract("auth", "forgot-password-silent", {
        unknown: await post("/auth/forgot-password", { email: "nobody@example.com" }),
        unverified: await post("/auth/forgot-password", { email: USERS.unverified.email }),
        inactive: await post("/auth/forgot-password", { email: USERS.inactive.email }),
      });
    });

    it("validates the new password, then resets it once", async () => {
      const NEW_PASSWORD = "New-password-123";
      await expectContract("auth", "reset-password-invalid", {
        short: await post(`/auth/reset-password/${resetToken}`, { new_password: "short" }),
        expired: await post(`/auth/reset-password/${expired(resetToken, SECRETS.verification)}`, { new_password: NEW_PASSWORD }),
        forged: await post(`/auth/reset-password/${forged(resetToken)}`, { new_password: NEW_PASSWORD }),
      });
      await expectContract("auth", "reset-password", await post(`/auth/reset-password/${resetToken}`, { new_password: NEW_PASSWORD }));
      await expectContract("auth", "reset-password-reused", await post(`/auth/reset-password/${resetToken}`, { new_password: NEW_PASSWORD }));
      await expectContract("auth", "login-after-reset", {
        oldPassword: await post("/auth/login", { email: USERS.resetter.email, password: PASSWORD }),
        newPassword: (await post("/auth/login", { email: USERS.resetter.email, password: NEW_PASSWORD })).status,
      });
    });
  });

  describe("access tokens", () => {
    it("are accepted from the access_token cookie as well as the Authorization header", async () => {
      const { access } = await signInWith(USERS.newcomer.email);
      await expectContract("auth", "access-token-carriers", {
        header: await call("GET", "/user/me/permissions", { token: access }),
        cookie: await call("GET", "/user/me/permissions", { headers: { cookie: `access_token=${access}` } }),
        expired: await call("GET", "/user/me/permissions", { token: expired(access, SECRETS.access) }),
        forged: await call("GET", "/user/me/permissions", { token: forged(access) }),
      });
    });
  });
});

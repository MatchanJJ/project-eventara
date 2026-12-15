import { beforeAll, describe, it } from "vitest";
import { expectContract, useDatabase } from "../src/contract.ts";
import { sql } from "../src/db.ts";
import { MISSING_ID, PASSWORD, USERS } from "../src/fixtures.ts";
import { call, type Reply } from "../src/http.ts";
import { expired, forged, resign, SECRETS } from "../src/jwt.ts";
import { mailbox, otpOf } from "../src/mail.ts";
import { runs } from "../src/ported.ts";
import { sessionOf, signInWith } from "../src/session.ts";

// The account settings routes under /user (the "Account Settings" tag of the Python API):
// profile, the events a user signed up for or attended, login history, password change and
// self-service account deletion. PATCH /user/profile/avatar hands out an R2 upload URL and
// is recorded with the storage port.

const EVENT_ID = "00000000-0000-4000-8000-00000000e001";
const SESSION_ID = "00000000-0000-4000-8000-00000000e002";
const OTHER_SESSION_ID = "00000000-0000-4000-8000-00000000e003";
const VENUE_ID = "00000000-0000-4000-8000-00000000e004";

/**
 * One event with two sessions: the participant is registered for one and attended the
 * other; the volunteer only registered. Fixed ids and dates keep the replies stable.
 */
async function insertEvents() {
  const at = (iso: string) => new Date(iso);
  await sql`
    INSERT INTO venues (id, creator_id, name, address_line, city, province, postal_code, region, country, capacity,
                        venue_type, popularity_count, usage_count, is_partner, created_at, updated_at)
    VALUES (${VENUE_ID}, ${USERS.organizer.id}, 'Town Hall', '1 Main St', 'Cebu City', 'Cebu', '6000', 'Central Visayas',
            'Philippines', 100, 'INDOOR', 0, 0, false, ${at("2025-01-01T00:00:00Z")}, ${at("2025-01-01T00:00:00Z")})`;
  await sql`
    INSERT INTO events (id, title, description, start_date, end_date, status, created_by, banner_url, created_at, updated_at)
    VALUES (${EVENT_ID}, 'Coastal Cleanup', 'Clean the shore.', ${at("2025-03-01T01:00:00Z")}, ${at("2025-03-02T09:00:00Z")},
            'ENDED', ${USERS.organizer.id}, 'events/banner.png', ${at("2025-01-01T00:00:00Z")}, ${at("2025-01-01T00:00:00Z")})`;
  for (const [id, title, start, end] of [
    [SESSION_ID, "Morning shift", "2025-03-01T01:00:00Z", "2025-03-01T05:00:00Z"],
    [OTHER_SESSION_ID, "Afternoon shift", "2025-03-02T05:00:00Z", "2025-03-02T09:00:00Z"],
  ] as const) {
    await sql`
      INSERT INTO event_sessions (id, event_id, venue_id, title, start_datetime, end_datetime, status, max_slots, created_at, updated_at)
      VALUES (${id}, ${EVENT_ID}, ${VENUE_ID}, ${title}, ${at(start)}, ${at(end)}, 'ENDED', 50,
              ${at("2025-01-01T00:00:00Z")}, ${at("2025-01-01T00:00:00Z")})`;
  }
  const participants = [
    ["00000000-0000-4000-8000-00000000e011", USERS.participant.id, SESSION_ID, "ATTENDED", "2025-03-01T05:00:00Z"],
    ["00000000-0000-4000-8000-00000000e012", USERS.participant.id, OTHER_SESSION_ID, "REGISTERED", "2025-02-01T00:00:00Z"],
    ["00000000-0000-4000-8000-00000000e013", USERS.volunteer.id, OTHER_SESSION_ID, "REGISTERED", "2025-02-02T00:00:00Z"],
    ["00000000-0000-4000-8000-00000000e014", USERS.volunteer.id, SESSION_ID, "CANCELLED", "2025-02-03T00:00:00Z"],
  ] as const;
  for (const [id, userId, sessionId, status, updated] of participants) {
    await sql`
      INSERT INTO event_participants (id, user_id, event_session_id, status, is_checked_in, created_at, updated_at)
      VALUES (${id}, ${userId}, ${sessionId}, ${status}, false, ${at("2025-01-15T00:00:00Z")}, ${at(updated)})`;
  }
}

/**
 * A scheduled deletion as its golden records it: deletion_scheduled_for is 30 days out, past
 * the normalizer's window, so it becomes <requested + 30 days> when it is exactly that.
 */
function deletion(reply: Reply): Reply {
  const body = reply.body as { deletion_requested_at?: string; deletion_scheduled_for?: string } | null;
  if (!body?.deletion_requested_at || !body.deletion_scheduled_for) return reply;
  const naive = (text: string) => Date.parse(/[Z+]|-\d\d:\d\d$/.test(text) ? text : `${text}Z`);
  const days = (naive(body.deletion_scheduled_for) - naive(body.deletion_requested_at)) / 86_400_000;
  return { ...reply, body: { ...body, deletion_scheduled_for: days === 30 ? "<requested + 30 days>" : body.deletion_scheduled_for } };
}

useDatabase();

describe.runIf(runs("account-settings"))("account settings", () => {
  beforeAll(insertEvents);

  describe("GET /user/profile", () => {
    it("returns the profile, active role and attended events", async () => {
      const { access } = await sessionOf("volunteer");
      await expectContract("account-settings", "profile", {
        volunteer: await call("GET", "/user/profile", { token: access }),
        limitZero: await call("GET", "/user/profile?attended_events_limit=0", { token: access }),
      });
    });

    it("answers 404 for an account without a profile", async () => {
      const { access } = await sessionOf("newcomer");
      await expectContract("account-settings", "profile-missing", await call("GET", "/user/profile", { token: access }));
    });

    it("validates the limit", async () => {
      const { access } = await sessionOf("volunteer");
      await expectContract("account-settings", "profile-invalid", {
        tooLarge: await call("GET", "/user/profile?attended_events_limit=51", { token: access }),
        negative: await call("GET", "/user/profile?attended_events_limit=-1", { token: access }),
        notANumber: await call("GET", "/user/profile?attended_events_limit=ten", { token: access }),
      });
    });
  });

  describe("GET /user/profile/events-attended and /user/profile/my-events", () => {
    it("lists registered and attended events, newest first", async () => {
      const { access } = await sessionOf("participant");
      await expectContract("account-settings", "my-events", {
        all: await call("GET", "/user/profile/my-events", { token: access }),
        limited: await call("GET", "/user/profile/my-events?limit=1", { token: access }),
        none: await call("GET", "/user/profile/my-events?limit=0", { token: access }),
      });
    });

    it("lists events attended, for users who attended none", async () => {
      const { access } = await sessionOf("volunteer");
      await expectContract("account-settings", "events-attended", {
        volunteer: await call("GET", "/user/profile/events-attended", { token: access }),
        newcomer: await call("GET", "/user/profile/events-attended", { token: (await sessionOf("newcomer")).access }),
      });
    });

    it("validates the limits", async () => {
      const { access } = await sessionOf("volunteer");
      await expectContract("account-settings", "events-invalid", {
        attendedTooLarge: await call("GET", "/user/profile/events-attended?limit=51", { token: access }),
        mineTooLarge: await call("GET", "/user/profile/my-events?limit=51", { token: access }),
        mineNotANumber: await call("GET", "/user/profile/my-events?limit=1.5", { token: access }),
      });
    });
  });

  describe("PATCH /user/profile", () => {
    const profile = {
      alias: "Pat_Updated",
      first_name: "Patricia",
      last_name: "Participant",
      age_group: "teen",
      gender: "male",
      education_level: "senior_high_school_graduate",
      occupation: "Engineer",
      bio: "Hello.",
    };

    it("updates the profile and returns a new access token", async () => {
      const { access } = await sessionOf("participant");
      await expectContract("account-settings", "update-profile", await call("PATCH", "/user/profile", { token: access, json: profile }));
      await expectContract("account-settings", "update-profile-read-back", await call("GET", "/user/profile?attended_events_limit=0", { token: access }));
    });

    it("refuses an alias another account has", async () => {
      const { access } = await sessionOf("participant");
      await expectContract("account-settings", "update-profile-alias-taken", await call("PATCH", "/user/profile", { token: access, json: { ...profile, alias: "volunteer" } }));
    });

    it("answers 404 for an account without a profile", async () => {
      const { access } = await sessionOf("newcomer");
      await expectContract("account-settings", "update-profile-missing", await call("PATCH", "/user/profile", { token: access, json: { ...profile, alias: "newcomer" } }));
    });

    it("validates the body", async () => {
      const { access } = await sessionOf("participant");
      const patch = (json: unknown) => call("PATCH", "/user/profile", { token: access, json });
      await expectContract("account-settings", "update-profile-invalid", {
        empty: await patch({}),
        badAlias: await patch({ ...profile, alias: "no spaces!" }),
        shortAlias: await patch({ ...profile, alias: "ab" }),
        unknownEnums: await patch({ ...profile, age_group: "ADULT", gender: "unknown", education_level: 3 }),
        tooLong: await patch({ ...profile, occupation: "o".repeat(151), bio: "b".repeat(501) }),
        wrongTypes: await patch({ ...profile, first_name: 7, last_name: null }),
        notAnObject: await patch(["alias"]),
      });
    });
  });

  describe("GET /user/login-history", () => {
    it("lists the sign-ins, newest first, with the browser read from the user agent", async () => {
      const userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
      const seen = await mailbox.ids(USERS.leader.email);
      const login = await call("POST", "/auth/login", { json: { email: USERS.leader.email, password: PASSWORD } });
      const token = (login.body as { verification_token: string }).verification_token;
      const code = otpOf(await mailbox.latest(USERS.leader.email, { subject: /login code/i, skip: seen }));
      const verify = await call("POST", "/auth/login/verify", { json: { token, code }, headers: { "user-agent": userAgent } });
      const { access_token } = verify.body as { access_token: string };
      await signInWith(USERS.leader.email);

      await expectContract("account-settings", "login-history", {
        all: await call("GET", "/user/login-history", { token: access_token }),
        limited: await call("GET", "/user/login-history?limit=1", { token: access_token }),
        otherUser: await call("GET", "/user/login-history", { token: (await sessionOf("newcomer")).access }),
        invalid: await call("GET", "/user/login-history?limit=0", { token: access_token }),
      });
    });
  });

  describe("POST /user/change-password", () => {
    const NEW_PASSWORD = "New-password-123";

    it("refuses a wrong current password, the same password, and short ones", async () => {
      const { access } = await sessionOf("organizer");
      const change = (json: unknown) => call("POST", "/user/change-password", { token: access, json });
      await expectContract("account-settings", "change-password-refused", {
        wrongCurrent: await change({ current_password: "Wrong-password-1", new_password: NEW_PASSWORD }),
        samePassword: await change({ current_password: PASSWORD, new_password: PASSWORD }),
        empty: await change({}),
        short: await change({ current_password: "", new_password: "short" }),
      });
    });

    it("changes the password and revokes every refresh token", async () => {
      const { access, refresh } = await signInWith(USERS.organizer.email);
      await expectContract("account-settings", "change-password", {
        changed: await call("POST", "/user/change-password", { token: access, json: { current_password: PASSWORD, new_password: NEW_PASSWORD } }),
        refreshAfter: await call("POST", "/auth/refresh", { json: { refresh_token: refresh } }),
        oldPassword: await call("POST", "/auth/login", { json: { email: USERS.organizer.email, password: PASSWORD } }),
        newPassword: (await call("POST", "/auth/login", { json: { email: USERS.organizer.email, password: NEW_PASSWORD } })).status,
      });
    });
  });

  describe("POST /user/account-deletion", () => {
    it("refuses a wrong password and validates the body", async () => {
      const { access } = await sessionOf("admin");
      const remove = (json: unknown) => call("POST", "/user/account-deletion", { token: access, json });
      await expectContract("account-settings", "account-deletion-refused", {
        wrongPassword: await remove({ current_password: "Wrong-password-1" }),
        empty: await remove({}),
        emptyReason: await remove({ current_password: PASSWORD, reason: "" }),
        longReason: await remove({ current_password: PASSWORD, reason: "r".repeat(501) }),
      });
    });

    it("schedules the deletion once, and a new sign-in cancels it", async () => {
      const { access } = await sessionOf("admin");
      const remove = async () => deletion(await call("POST", "/user/account-deletion", { token: access, json: { current_password: PASSWORD, reason: "Moving away" } }));
      await expectContract("account-settings", "account-deletion", {
        scheduled: await remove(),
        again: await remove(),
      });
      await signInWith(USERS.admin.email);
      const [row] = await sql<{ requested: Date | null; scheduled: Date | null; reason: string | null }[]>`
        SELECT deletion_requested_at AS requested, deletion_scheduled_for AS scheduled, deletion_reason AS reason
        FROM users WHERE id = ${USERS.admin.id}`;
      await expectContract("account-settings", "account-deletion-cancelled", { afterSignIn: row, scheduledAgain: (await remove()).status });
    });

    it("refuses accounts that are inactive or past their deletion grace period", async () => {
      // Access tokens for fixture accounts that cannot sign in, made from another user's by changing sub.
      const { access } = await sessionOf("newcomer");
      const tokenOf = (user: { id: string; email: string }) => resign(access, SECRETS.access, (claims) => ({ ...claims, sub: user.id, email: user.email }));
      const replies = async (token: string) => ({
        deletion: deletion(await call("POST", "/user/account-deletion", { token, json: { current_password: PASSWORD } })),
        changePassword: await call("POST", "/user/change-password", { token, json: { current_password: PASSWORD, new_password: "New-password-123" } }),
        profile: await call("GET", "/user/profile", { token }),
        myEvents: await call("GET", "/user/profile/my-events", { token }),
        loginHistory: await call("GET", "/user/login-history", { token }),
      });
      await expectContract("account-settings", "blocked-accounts", {
        graceExpired: await replies(tokenOf(USERS.graceExpired)),
        inactive: await replies(tokenOf(USERS.inactive)),
        unverified: await replies(tokenOf(USERS.unverified)),
        missing: await replies(tokenOf({ id: MISSING_ID, email: "missing@example.com" })),
      });
    });
  });

  describe("access tokens", () => {
    it("are refused when expired or forged", async () => {
      const { access } = await sessionOf("participant");
      await expectContract("account-settings", "access-token-refused", {
        expired: await call("GET", "/user/login-history", { token: expired(access, SECRETS.access) }),
        forged: await call("POST", "/user/change-password", { token: forged(access), json: {} }),
      });
    });
  });
});

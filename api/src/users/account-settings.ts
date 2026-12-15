import { type Context, Hono } from "hono";
import type { AppEnv } from "../app";
import { audit } from "../audit";
import { currentUserId } from "../auth/current-user";
import { accessTokenFor, revokeAllRefreshTokens } from "../auth/session";
import { isoText, NOW_NAIVE } from "../db";
import { ApiError } from "../http";
import { hashString, verifyHash } from "../security/hashing";
import { body, intQuery, nullable, oneOf, str } from "../validation";
import { activeRoleName, isInactive, PROFILE_COLUMNS, profileOf, securityOf, storageUrl, userById, type ProfileRow } from "./queries";

// The "Account Settings" routes of controller/api/user_route.py, with the use cases in
// profile_usecase.py and account_settings_usecase.py. PATCH /user/profile/avatar hands out
// an upload URL and comes with the storage (R2) port.

export const accountSettingsRoutes = new Hono<AppEnv>();

const MESSAGES = {
  userNotFound: "User not found",
  inactive: "Account is inactive or has been deleted",
  profileNotFound: "Profile not found — onboarding must be completed before updating the profile",
  emailNotVerified: "Email must be verified before completing onboarding",
  invalidCredentials: "Invalid email or password",
  samePassword: "New password must be different from the current password",
  deletionScheduled: "Account deletion is already scheduled",
  graceExpired: "Account deletion grace period has expired and the account is awaiting final deletion",
};

const AGE_GROUPS = ["child", "teen", "adult", "senior"] as const;
const GENDERS = ["male", "female"] as const;
const EDUCATION_LEVELS = [
  "no_formal_education",
  "elementary_level",
  "elementary_graduate",
  "junior_high_school_level",
  "junior_high_school_graduate",
  "senior_high_school_level",
  "senior_high_school_graduate",
  "vocational_trade_certificate",
  "college_level_undergraduate",
  "associate_degree",
  "bachelors_degree",
  "masters_degree",
  "doctorate_degree",
] as const;

/** user_schema._ALIAS_RE, checked after lowercasing. */
const ALIAS_RE = /^[a-z0-9_]+$/;

type AuditTarget = "profile" | "events_attended" | "my_events";

/** _audit_profile_failure, then the error the route answers. */
function refuse(c: Context<AppEnv>, userId: string, action: "READ" | "UPDATE", resource: AuditTarget, status: 403 | 404 | 409, message: string): never {
  audit(c, { userId, action, resourceType: resource, resourceId: userId, status: "FAILURE", context: { reason: message } });
  throw new ApiError(status, message);
}

/** The checks every profile use case starts with: the user exists and is not inactive. */
async function activeUser(c: Context<AppEnv>, userId: string, action: "READ" | "UPDATE", resource: AuditTarget) {
  const user = await userById(c.var.sql, userId);
  if (!user) return refuse(c, userId, action, resource, 404, MESSAGES.userNotFound);
  if (isInactive(user)) refuse(c, userId, action, resource, 403, MESSAGES.inactive);
  return user;
}

type EventRow = {
  participant_id: string;
  event_id: string;
  event_title: string;
  event_start_date: string;
  event_end_date: string;
  event_banner_url: string | null;
  session_id: string;
  session_title: string;
  session_start_datetime: string;
  session_end_datetime: string;
  attended_at: string | null;
  status: string;
};

/**
 * user_repository.list_attended_events_by_user_id / list_my_events_by_user_id: participant
 * records with their session and event, most recently updated first.
 *
 * The Python list of attended events reads row.status, which its query does not select, so
 * it answers 500 for any user with an attended event (see the pull request). Here the status
 * is selected, which is what that code means to return.
 */
async function participations(c: Context<AppEnv>, userId: string, statuses: string[], limit: number) {
  const sql = c.var.sql;
  const rows = await sql<EventRow[]>`
    SELECT ep.id AS participant_id, e.id AS event_id, e.title AS event_title,
           ${sql.unsafe(isoText("e.start_date", true))} AS event_start_date, ${sql.unsafe(isoText("e.end_date", true))} AS event_end_date,
           e.banner_url AS event_banner_url, es.id AS session_id, es.title AS session_title,
           ${sql.unsafe(isoText("es.start_datetime", true))} AS session_start_datetime,
           ${sql.unsafe(isoText("es.end_datetime", true))} AS session_end_datetime,
           ${sql.unsafe(isoText("ep.updated_at", true))} AS attended_at, lower(ep.status) AS status
    FROM event_participants ep
    JOIN event_sessions es ON es.id = ep.event_session_id
    JOIN events e ON e.id = es.event_id
    WHERE ep.user_id = ${userId} AND ep.status IN ${sql(statuses)}
    ORDER BY ep.updated_at DESC, es.start_datetime DESC
    LIMIT ${limit}`;
  return rows.map((row) => ({ ...row, event_banner_url: storageUrl(c.env, row.event_banner_url) }));
}

accountSettingsRoutes.get("/profile", async (c) => {
  const userId = await currentUserId(c);
  const limit = intQuery(c, "attended_events_limit", { fallback: 10, ge: 0, le: 50 });
  const sql = c.var.sql;
  const user = await activeUser(c, userId, "READ", "profile");
  const profile = await profileOf(sql, userId);
  if (!profile) return refuse(c, userId, "READ", "profile", 404, MESSAGES.profileNotFound);
  const role = await activeRoleName(sql, userId);
  const events = await participations(c, userId, ["ATTENDED"], limit);
  audit(c, { userId, action: "READ", resourceType: "profile", resourceId: userId, status: "SUCCESS", newValues: { events_attended_count: events.length } });
  return c.json({
    success: true,
    message: "User details retrieved successfully.",
    data: {
      user_id: profile.user_id,
      email: user.email,
      alias: profile.alias,
      first_name: profile.first_name,
      last_name: profile.last_name,
      image: storageUrl(c.env, profile.image_file_id),
      age_group: profile.age_group,
      gender: profile.gender,
      education_level: profile.education_level,
      occupation: profile.occupation,
      bio: profile.bio,
      role,
      events_attended: events,
    },
  });
});

accountSettingsRoutes.get("/profile/events-attended", async (c) => {
  const userId = await currentUserId(c);
  const limit = intQuery(c, "limit", { fallback: 10, ge: 0, le: 50 });
  await activeUser(c, userId, "READ", "events_attended");
  const events = await participations(c, userId, ["ATTENDED"], limit);
  audit(c, { userId, action: "READ", resourceType: "events_attended", resourceId: userId, status: "SUCCESS", newValues: { events_attended_count: events.length } });
  return c.json({ success: true, message: "Events attended retrieved successfully.", data: events });
});

accountSettingsRoutes.get("/profile/my-events", async (c) => {
  const userId = await currentUserId(c);
  const limit = intQuery(c, "limit", { fallback: 50, ge: 0, le: 50 });
  await activeUser(c, userId, "READ", "my_events");
  const events = await participations(c, userId, ["REGISTERED", "ATTENDED"], limit);
  audit(c, { userId, action: "READ", resourceType: "my_events", resourceId: userId, status: "SUCCESS", newValues: { my_events_count: events.length } });
  return c.json({ success: true, message: "Events retrieved successfully.", data: events });
});

/** audit_helpers.serialize_profile. */
const serializeProfile = (p: ProfileRow) => ({
  user_id: p.user_id,
  alias: p.alias,
  first_name: p.first_name,
  last_name: p.last_name,
  age_group: p.age_group,
  gender: p.gender,
  education_level: p.education_level,
  occupation: p.occupation,
  bio: p.bio,
  image_file_id: p.image_file_id,
});

accountSettingsRoutes.patch("/profile", async (c) => {
  const userId = await currentUserId(c);
  const data = await body(c, {
    alias: str({
      min: 3,
      max: 100,
      validate: (value) => {
        const lowered = value.toLowerCase();
        if (!ALIAS_RE.test(lowered)) throw new Error("Alias may only contain lowercase letters, numbers, and underscores");
        return lowered;
      },
    }),
    first_name: str({ min: 1, max: 100 }),
    last_name: str({ min: 1, max: 100 }),
    age_group: oneOf(AGE_GROUPS),
    gender: oneOf(GENDERS),
    education_level: oneOf(EDUCATION_LEVELS),
    occupation: nullable(str({ max: 150 })),
    bio: nullable(str({ max: 500 })),
  });
  const sql = c.var.sql;
  const user = await activeUser(c, userId, "UPDATE", "profile");

  type Outcome = { error: [404 | 409, string] } | { previous: ProfileRow; updated: ProfileRow };
  const result = await sql.begin(async (tx): Promise<Outcome> => {
    // FOR UPDATE: concurrent updates of one profile take turns, so the alias check holds.
    const previous = await profileOf(tx as unknown as typeof sql, userId, { forUpdate: true });
    if (!previous) return { error: [404, MESSAGES.profileNotFound] };
    if (data.alias !== previous.alias) {
      const [taken] = await tx`SELECT 1 FROM user_profiles WHERE alias = ${data.alias}`;
      if (taken) return { error: [409, `Alias '${data.alias}' is already taken`] };
    }
    try {
      const [updated] = await tx<ProfileRow[]>`
        UPDATE user_profiles SET alias = ${data.alias}, first_name = ${data.first_name}, last_name = ${data.last_name},
          age_group = ${data.age_group.toUpperCase()}, gender = ${data.gender.toUpperCase()},
          education_level = ${data.education_level.toUpperCase()}, occupation = ${data.occupation}, bio = ${data.bio}, updated_at = now()
        WHERE user_id = ${userId}
        RETURNING ${tx.unsafe(PROFILE_COLUMNS)}`;
      if (!updated) return { error: [404, MESSAGES.profileNotFound] };
      return { previous, updated };
    } catch (err) {
      if ((err as { code?: string }).code === "23505") return { error: [409, `Alias '${data.alias}' is already taken`] };
      throw err;
    }
  });
  if ("error" in result) {
    const [status, message] = result.error;
    return refuse(c, userId, "UPDATE", "profile", status, message);
  }

  const p = result.updated;
  const token = await accessTokenFor(c.env, sql, { id: userId, email: user.email, onboarding_completed: true }, p);
  audit(c, { userId, action: "UPDATE", resourceType: "profile", resourceId: userId, status: "SUCCESS", oldValues: serializeProfile(result.previous), newValues: serializeProfile(p) });
  return c.json({
    success: true,
    user_id: p.user_id,
    alias: p.alias,
    first_name: p.first_name,
    last_name: p.last_name,
    age_group: p.age_group,
    gender: p.gender,
    education_level: p.education_level,
    occupation: p.occupation,
    bio: p.bio,
    message: "Profile updated successfully.",
    access_token: token,
  });
});

accountSettingsRoutes.get("/login-history", async (c) => {
  const userId = await currentUserId(c);
  const limit = intQuery(c, "limit", { fallback: 10, ge: 1, le: 50 });
  const sql = c.var.sql;
  const rows = await sql`
    SELECT id, ip_address, user_agent, browser, os, device_type, city, region, country, successful,
           ${sql.unsafe(isoText("created_at", true))} AS created_at
    FROM login_history WHERE user_id = ${userId} ORDER BY login_history.created_at DESC LIMIT ${limit}`;
  return c.json({ success: true, data: rows });
});

accountSettingsRoutes.post("/change-password", async (c) => {
  const userId = await currentUserId(c);
  const data = await body(c, { current_password: str({ min: 1 }), new_password: str({ min: 8 }) });
  const sql = c.var.sql;
  const user = await userById(sql, userId);
  if (!user) throw new ApiError(404, MESSAGES.userNotFound);
  if (isInactive(user)) throw new ApiError(403, MESSAGES.inactive);
  const security = await securityOf(sql, userId);
  if (!security?.email_verified) throw new ApiError(403, MESSAGES.emailNotVerified);
  if (!(await verifyHash(data.current_password, user.password))) throw new ApiError(401, MESSAGES.invalidCredentials);
  if (await verifyHash(data.new_password, user.password)) throw new ApiError(400, MESSAGES.samePassword);
  const passwordHash = await hashString(data.new_password);
  const updated = await sql.begin(async (tx) => {
    const rows = await tx`UPDATE users SET password = ${passwordHash}, updated_at = now() WHERE id = ${userId} RETURNING id`;
    if (rows.length === 0) return false;
    await tx`UPDATE user_security SET password_change_at = ${tx.unsafe(NOW_NAIVE)}, updated_at = now() WHERE user_id = ${userId}`;
    return true;
  });
  if (!updated) throw new ApiError(404, MESSAGES.userNotFound);
  // Every session ends: refresh tokens are revoked, access tokens run out on their own.
  await revokeAllRefreshTokens(sql, userId);
  return c.json({ success: true, message: "Password changed successfully. All active sessions have been invalidated." });
});

accountSettingsRoutes.post("/account-deletion", async (c) => {
  const userId = await currentUserId(c);
  const data = await body(c, { current_password: str({ min: 1 }), reason: nullable(str({ min: 1, max: 500 })) });
  const sql = c.var.sql;
  const user = await userById(sql, userId);
  if (!user) throw new ApiError(404, MESSAGES.userNotFound);
  if (isInactive(user)) throw new ApiError(403, MESSAGES.inactive);
  if (user.deletion_scheduled) throw new ApiError(user.deletion_grace_expired ? 403 : 409, user.deletion_grace_expired ? MESSAGES.graceExpired : MESSAGES.deletionScheduled);
  if (!data.current_password || !(await verifyHash(data.current_password, user.password))) throw new ApiError(401, MESSAGES.invalidCredentials);

  // Only an active account with no request pending is scheduled; a concurrent request loses.
  const [row] = await sql<{ id: string; requested_at: string; scheduled_for: string; requested_by: string }[]>`
    WITH now_utc AS (SELECT ${sql.unsafe(NOW_NAIVE)} AS at)
    UPDATE users SET deletion_requested_at = now_utc.at, deletion_scheduled_for = now_utc.at + interval '30 days',
                     deletion_requested_by = ${userId}, deletion_reason = ${data.reason}, updated_at = now()
    FROM now_utc
    WHERE users.id = ${userId} AND users.deletion_requested_at IS NULL AND users.status = 'ACTIVE'
    RETURNING users.id, ${sql.unsafe(isoText("users.deletion_requested_at", false))} AS requested_at,
              ${sql.unsafe(isoText("users.deletion_scheduled_for", false))} AS scheduled_for, users.deletion_requested_by AS requested_by`;
  if (!row) {
    const latest = await userById(sql, userId);
    if (!latest) throw new ApiError(404, MESSAGES.userNotFound);
    if (isInactive(latest)) throw new ApiError(403, MESSAGES.inactive);
    if (latest.deletion_grace_expired) throw new ApiError(403, MESSAGES.graceExpired);
    throw new ApiError(409, MESSAGES.deletionScheduled);
  }
  return c.json(
    {
      success: true,
      user_id: row.id,
      deletion_requested_at: row.requested_at,
      deletion_scheduled_for: row.scheduled_for,
      requested_by: row.requested_by,
      grace_period_days: 30,
      message: "Account deletion scheduled. The account will be permanently deleted after the 30-day grace period unless the user logs in before then.",
    },
    202,
  );
});

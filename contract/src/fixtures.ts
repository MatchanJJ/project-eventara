import type { TransactionSql } from "postgres";

// The people every contract file starts with: one verified account per role, with fixed ids
// so responses that mention them stay the same from run to run. All share one password.

export const PASSWORD = "Password123!";
// bcrypt of PASSWORD at cost 4: verifying does not depend on the cost, and a low one keeps
// the reset fast. Both bcrypt (Python) and bcryptjs (Workers) read $2b$ hashes.
const PASSWORD_HASH = "$2b$04$frYeomo9EG8dkqZGWocDPuGbyb0JmkhgA72mfRxi7fmCXNgWlN5Ea";

/** Long enough ago that the normalizer keeps it as is. */
const CREATED = "2025-01-01T00:00:00Z";

export type FixtureUser = {
  id: string;
  email: string;
  role: string;
  /** Onboarded users have a profile; newcomer has neither. */
  profile?: { alias: string; first: string; last: string };
  /** Account states for the auth contracts. Unset means active and verified. */
  status?: "INACTIVE" | "DELETED";
  unverified?: true;
  lockedUntil?: string;
  deletionScheduledFor?: string;
};

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export const USERS = {
  admin: { id: id(1), email: "admin@example.com", role: "system_administrator", profile: { alias: "admin", first: "Ada", last: "Admin" } },
  organizer: { id: id(2), email: "organizer@example.com", role: "event_organizer", profile: { alias: "organizer", first: "Olive", last: "Organizer" } },
  leader: { id: id(3), email: "leader@example.com", role: "community_leader", profile: { alias: "leader", first: "Lee", last: "Leader" } },
  volunteer: { id: id(4), email: "volunteer@example.com", role: "volunteer", profile: { alias: "volunteer", first: "Val", last: "Volunteer" } },
  participant: { id: id(5), email: "participant@example.com", role: "participant", profile: { alias: "participant", first: "Pat", last: "Participant" } },
  newcomer: { id: id(6), email: "newcomer@example.com", role: "participant" },
  // Accounts in the states the auth contracts need.
  unverified: { id: id(0x11), email: "unverified@example.com", role: "participant", unverified: true },
  inactive: { id: id(0x12), email: "inactive@example.com", role: "participant", status: "INACTIVE" },
  deleted: { id: id(0x13), email: "deleted@example.com", role: "participant", status: "DELETED" },
  locked: { id: id(0x14), email: "locked@example.com", role: "participant", lockedUntil: "2099-01-01T00:00:00" },
  graceExpired: { id: id(0x15), email: "grace-expired@example.com", role: "participant", deletionScheduledFor: "2025-06-01T00:00:00" },
  lockout: { id: id(0x16), email: "lockout@example.com", role: "participant" },
  resetter: { id: id(0x17), email: "resetter@example.com", role: "participant" },
} satisfies Record<string, FixtureUser>;

export type UserName = keyof typeof USERS;

/** An id that no fixture uses, for "not found" cases. */
export const MISSING_ID = id(0xfff);

/** Fixture id → name, for the normalizer. */
export const FIXTURE_NAMES = new Map<string, string>([
  ...Object.entries(USERS).map(([name, user]) => [user.id, `user:${name}`] as const),
  [MISSING_ID, "missing"],
]);

export async function insertFixtures(tx: TransactionSql) {
  for (const user of Object.values(USERS) as FixtureUser[]) {
    const onboarded = user.profile !== undefined;
    await tx`
      INSERT INTO users (id, email, password, onboarding_completed, onboarding_completed_at,
                         accepted_terms, accepted_terms_at, accepted_privacy_policy, accepted_privacy_policy_at,
                         status, created_at, updated_at)
      VALUES (${user.id}, ${user.email}, ${PASSWORD_HASH}, ${onboarded}, ${onboarded ? CREATED : null},
              true, ${CREATED}, true, ${CREATED}, ${user.status ?? "ACTIVE"}, ${CREATED}, ${CREATED})`;
    if (user.deletionScheduledFor) {
      await tx`
        UPDATE users SET deletion_requested_at = ${CREATED}, deletion_scheduled_for = ${user.deletionScheduledFor}
        WHERE id = ${user.id}`;
    }
    await tx`
      INSERT INTO user_security (id, user_id, email_verified, email_verified_at, failed_login_attempts, locked_until, created_at, updated_at)
      VALUES (gen_random_uuid(), ${user.id}, ${!user.unverified}, ${user.unverified ? null : CREATED}, 0,
              ${user.lockedUntil ?? null}, ${CREATED}, ${CREATED})`;
    await tx`
      INSERT INTO user_activity (id, user_id, login_count, created_at, updated_at)
      VALUES (gen_random_uuid(), ${user.id}, 0, ${CREATED}, ${CREATED})`;
    await tx`
      INSERT INTO user_roles (id, user_id, role_id, assigned_at, created_at, updated_at)
      SELECT gen_random_uuid(), ${user.id}, r.id, ${CREATED}, ${CREATED}, ${CREATED} FROM roles r WHERE r.name = ${user.role}`;
    if (user.profile) {
      await tx`
        INSERT INTO user_profiles (id, user_id, alias, first_name, last_name, age_group, gender, education_level, created_at, updated_at)
        VALUES (gen_random_uuid(), ${user.id}, ${user.profile.alias}, ${user.profile.first}, ${user.profile.last},
                'ADULT', 'FEMALE', 'BACHELORS_DEGREE', ${CREATED}, ${CREATED})`;
    }
  }
}

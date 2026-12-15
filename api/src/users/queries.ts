import type { Sql } from "../db";
import { isoText } from "../db";

// The reads of infrastructure/database/repositories/user_repository.py that auth and the
// account settings share. Enums are stored by member name (ADULT); the API speaks values (adult).

export type UserStatus = "ACTIVE" | "INACTIVE" | "DELETED";

export type UserRow = {
  id: string;
  email: string;
  password: string;
  status: UserStatus;
  onboarding_completed: boolean;
  /** deletion_scheduled_for has passed: the account awaits final deletion. */
  deletion_grace_expired: boolean;
  deletion_scheduled: boolean;
};

export type ProfileRow = {
  user_id: string;
  alias: string;
  first_name: string;
  last_name: string;
  image_file_id: string | null;
  age_group: string;
  gender: string;
  education_level: string;
  occupation: string | null;
  bio: string | null;
};

const USER_COLUMNS = (sql: Sql) => sql`
  id, email, password, status, onboarding_completed,
  coalesce(deletion_scheduled_for <= (now() AT TIME ZONE 'UTC'), false) AS deletion_grace_expired,
  deletion_scheduled_for IS NOT NULL AS deletion_scheduled`;

export async function userById(sql: Sql, id: string): Promise<UserRow | undefined> {
  const [row] = await sql<UserRow[]>`SELECT ${USER_COLUMNS(sql)} FROM users WHERE id = ${id}`;
  return row;
}

export async function userByEmail(sql: Sql, email: string): Promise<UserRow | undefined> {
  const [row] = await sql<UserRow[]>`SELECT ${USER_COLUMNS(sql)} FROM users WHERE email = ${email}`;
  return row;
}

export async function securityOf(sql: Sql, userId: string): Promise<{ email_verified: boolean; locked: boolean } | undefined> {
  const [row] = await sql<{ email_verified: boolean; locked: boolean }[]>`
    SELECT email_verified, coalesce(locked_until > (now() AT TIME ZONE 'UTC'), false) AS locked
    FROM user_security WHERE user_id = ${userId}`;
  return row;
}

export const isInactive = (user: UserRow) => user.status === "INACTIVE" || user.status === "DELETED";

/** The role assigned most recently that has not expired. */
export async function activeRoleName(sql: Sql, userId: string): Promise<string | null> {
  const [row] = await sql<{ name: string }[]>`
    SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id
    WHERE ur.user_id = ${userId} AND (ur.expires_at IS NULL OR ur.expires_at > (now() AT TIME ZONE 'UTC'))
    ORDER BY ur.assigned_at DESC LIMIT 1`;
  return row?.name ?? null;
}

export const PROFILE_COLUMNS = `user_id, alias, first_name, last_name, image_file_id, lower(age_group::text) AS age_group,
  lower(gender::text) AS gender, lower(education_level::text) AS education_level, occupation, bio`;

export async function profileOf(sql: Sql, userId: string, options: { forUpdate?: boolean } = {}): Promise<ProfileRow | undefined> {
  const [row] = await sql<ProfileRow[]>`
    SELECT ${sql.unsafe(PROFILE_COLUMNS)} FROM user_profiles WHERE user_id = ${userId} ${options.forUpdate ? sql`FOR UPDATE` : sql``}`;
  return row;
}

/** StorageService.public_url_for_object_key / token_service._public_image_url. */
export function publicUrl(env: Env, key: string | null): string | null {
  if (!key) return null;
  if (key.startsWith("http://") || key.startsWith("https://")) return key;
  const base = String(env.STORAGE_PUBLIC_URL ?? "").replace(/\/+$/, "");
  if (!base) return key;
  return `${base}/${key.replace(/^\/+/, "")}`;
}

export { isoText };

/** StorageService.public_url_for_object_key: like publicUrl, but the key is appended as it is. */
export function storageUrl(env: Env, key: string | null): string | null {
  if (!key) return null;
  if (key.startsWith("http://") || key.startsWith("https://")) return key;
  return `${String(env.STORAGE_PUBLIC_URL).replace(/\/+$/, "")}/${key}`;
}

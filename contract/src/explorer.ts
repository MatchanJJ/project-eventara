import { BASE_URL } from "./config.ts";
import { assertResettable, localRefusal } from "./guard.ts";

// The local explorer API of `wrangler dev` (Miniflare): the mail the Worker sent and its
// Durable Objects. It exists only in local development, which is all the suite talks to.

const EXPLORER = `${BASE_URL}/cdn-cgi/local/explorer/api`;

export type ExplorerPage<T> = { result: T; result_info?: { has_more?: boolean; cursor?: string } };

export async function explorer<T>(path: string, init?: { method: string; body: unknown }): Promise<ExplorerPage<T>> {
  const res = await fetch(`${EXPLORER}${path}`, init && { method: init.method, headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) });
  const reply = (await res.json().catch(() => null)) as (ExplorerPage<T> & { success: boolean; errors?: unknown[] }) | null;
  if (!res.ok || !reply?.success) throw new Error(`wrangler dev's explorer at ${EXPLORER}${path} answered ${res.status}: ${JSON.stringify(reply?.errors ?? reply)}`);
  return reply;
}

type Namespace = { id: string; class: string; use_sqlite: boolean };
type DurableObject = { id: string };
type QueryResult = { rows: unknown[][] };

/**
 * Empties every table of every Durable Object the Worker has created: the login rate limits
 * and the login codes and reset tokens, as FLUSHDB does for the Python API's Redis.
 */
export async function resetDurableObjects() {
  assertResettable("Durable Objects", localRefusal(BASE_URL));
  const { result: namespaces } = await explorer<Namespace[]>("/workers/durable_objects/namespaces");
  for (const namespace of namespaces) {
    if (!namespace.use_sqlite) throw new Error(`Durable Object ${namespace.class} does not use SQLite storage, so the suite cannot reset it`);
    const base = `/workers/durable_objects/namespaces/${encodeURIComponent(namespace.id)}`;
    const objects: DurableObject[] = [];
    let cursor = "";
    for (;;) {
      const page = await explorer<DurableObject[]>(`${base}/objects?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      objects.push(...page.result);
      cursor = page.result_info?.cursor ?? "";
      if (!cursor) break;
    }
    for (const object of objects) {
      const query = (sql: string[]) =>
        explorer<QueryResult[]>(`${base}/query`, { method: "POST", body: { durable_object_id: object.id, queries: sql.map((s) => ({ sql: s })) } });
      const { result } = await query(["SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_\\_miniflare%' ESCAPE '\\'"]);
      const tables = result[0]!.rows.map((row) => String(row[0]));
      if (tables.length) await query(tables.map((table) => `DELETE FROM "${table.replaceAll('"', '""')}"`));
    }
  }
}

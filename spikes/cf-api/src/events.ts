import { Hono } from "hono";
import { createSql, pydanticUtc, type Sql } from "./db";
import { QueryValidationError, readIntQuery, type ValidationErrorItem } from "./validation";

/**
 * Port of GET /events/public (server/app/controller/api/event_route.py,
 * EventQueryUseCase.get_public_events, EventRepository.get_public_events,
 * count_public_events and get_sessions_for_events).
 *
 * Behaviour kept on purpose, even where it is odd:
 * - Statuses are stored as enum *names* ('POSTED'), returned as values ("posted").
 * - `q` goes into ILIKE unescaped, so `%` and `_` in a search act as wildcards.
 * - An empty `q` means no filter (Python's `if q:`).
 * - `registered_count` is always 0 here: the repository never fills it on this route.
 */
export const events = new Hono<{ Bindings: Env }>();

type EventRow = {
  id: string;
  title: string;
  description: string;
  start_date: string;
  end_date: string;
  status: string;
  banner_url: string | null;
};

type SessionRow = {
  id: string;
  event_id: string;
  venue_id: string;
  venue_name: string | null;
  venue_location: string | null;
  title: string;
  description: string | null;
  start_datetime: string;
  end_datetime: string;
  status: string;
  max_slots: number | null;
  created_at: string | null;
  updated_at: string | null;
};

events.get("/events/public", async (c) => {
  const query = new URL(c.req.url).searchParams;
  const errors: ValidationErrorItem[] = [];
  const q = query.get("q");
  const page = readIntQuery(query, "page", { default: 1, ge: 1 }, errors);
  const pageSize = Math.min(readIntQuery(query, "page_size", { default: 9, ge: 1, le: 50 }, errors), 50);
  if (errors.length) throw new QueryValidationError(errors);

  const sql = createSql(c.env);
  try {
    const search = q ? q : null;
    let eventsType: "upcoming" | "past" = "upcoming";
    let total = await countPublic(sql, "POSTED", search);
    if (total === 0) {
      total = await countPublic(sql, "ENDED", search);
      eventsType = "past";
    }
    const status = eventsType === "upcoming" ? "POSTED" : "ENDED";
    const rows = await sql<EventRow[]>`
      select id, title, description,
             to_json(start_date at time zone 'UTC') #>> '{}' as start_date,
             to_json(end_date at time zone 'UTC') #>> '{}' as end_date,
             status, banner_url
      from events
      where status = ${status}
        and (${search}::text is null or title ilike '%' || ${search}::text || '%')
      order by start_date asc
      limit ${pageSize} offset ${(page - 1) * pageSize}`;

    const sessions = await sessionsFor(
      sql,
      rows.map((r) => r.id),
    );

    return c.json({
      success: true,
      message: "Events retrieved successfully.",
      data: {
        events: rows.map((e) => ({
          id: e.id,
          title: e.title,
          description: e.description,
          start_date: pydanticUtc(e.start_date),
          end_date: pydanticUtc(e.end_date),
          status: e.status.toLowerCase(),
          banner_url: publicUrl(c.env, e.banner_url),
          sessions: (sessions.get(e.id) ?? []).map(sessionResponse),
        })),
        total,
        page,
        page_size: pageSize,
        total_pages: Math.max(1, Math.ceil(total / pageSize)),
        events_type: eventsType,
      },
    });
  } finally {
    c.executionCtx.waitUntil(sql.end());
  }
});

async function countPublic(sql: Sql, status: string, search: string | null): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    select count(*)::int as n from events
    where status = ${status}
      and (${search}::text is null or title ilike '%' || ${search}::text || '%')`;
  return row?.n ?? 0;
}

async function sessionsFor(sql: Sql, eventIds: string[]): Promise<Map<string, SessionRow[]>> {
  const byEvent = new Map<string, SessionRow[]>();
  if (eventIds.length === 0) return byEvent;
  const rows = await sql<SessionRow[]>`
    select s.id, s.event_id, s.venue_id, v.name as venue_name, v.city as venue_location,
           s.title, s.description,
           to_json(s.start_datetime at time zone 'UTC') #>> '{}' as start_datetime,
           to_json(s.end_datetime at time zone 'UTC') #>> '{}' as end_datetime,
           s.status, s.max_slots,
           to_json(s.created_at at time zone 'UTC') #>> '{}' as created_at,
           to_json(s.updated_at at time zone 'UTC') #>> '{}' as updated_at
    from event_sessions s
    left join venues v on s.venue_id = v.id
    where s.event_id = any(${eventIds}::uuid[])
    order by s.start_datetime`;
  for (const row of rows) {
    const list = byEvent.get(row.event_id) ?? [];
    list.push(row);
    byEvent.set(row.event_id, list);
  }
  return byEvent;
}

function sessionResponse(s: SessionRow) {
  return {
    id: s.id,
    event_id: s.event_id,
    venue_id: s.venue_id,
    venue_name: s.venue_name,
    venue_location: s.venue_location,
    title: s.title,
    description: s.description,
    start_datetime: pydanticUtc(s.start_datetime),
    end_datetime: pydanticUtc(s.end_datetime),
    status: s.status.toLowerCase(),
    max_slots: s.max_slots,
    registered_count: 0,
    created_at: s.created_at === null ? null : pydanticUtc(s.created_at),
    updated_at: s.updated_at === null ? null : pydanticUtc(s.updated_at),
  };
}

/** StorageService.public_url_for_object_key: keys become CDN URLs, absolute URLs pass through. */
function publicUrl(env: Env, key: string | null): string | null {
  if (!key) return null;
  if (key.startsWith("http://") || key.startsWith("https://")) return key;
  return `${env.STORAGE_PUBLIC_URL.replace(/\/+$/, "")}/${key}`;
}

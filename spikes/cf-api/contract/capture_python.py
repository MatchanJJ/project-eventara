"""Seed a local Postgres through the real SQLAlchemy models, then record what
the real FastAPI route returns, so the Hono port can be compared with it.

Run from server/ with the server's environment loaded (see spikes/cf-api/README.md):

    uv run python ../spikes/cf-api/contract/capture_python.py

Writes:
    contract/schema.sql  - the tables the route reads, as SQLAlchemy creates them
    contract/seed.sql    - the seeded rows, as the ORM stored them
    contract/golden/*.json - the Python API's response for each case in CASES
"""

import asyncio
import json
import os
import subprocess
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

import app.infrastructure.database.models  # noqa: F401  (registers every table)
from app.domain.entities.event_entity import EventSessionStatus, EventStatus
from app.domain.entities.venue_entities import VenueType
from app.infrastructure.database.base import Base
from app.infrastructure.database.models.event_models import Event, EventSession
from app.infrastructure.database.models.user_models import User
from app.infrastructure.database.models.venue_models import Venue
from app.infrastructure.database.session import AsyncSessionLocal
from main import app

HERE = Path(__file__).parent
TABLES = ["users", "venues", "events", "event_sessions"]

# Each case is one request to GET /events/public; the file name is the key.
CASES = {
    "default": {},
    "page2": {"page": 2, "page_size": 2},
    "search": {"q": "summit"},
    "search_case": {"q": "DEFI"},
    "search_like_chars": {"q": "100%"},
    "past_fallback": {"q": "meetup"},
    "no_match": {"q": "zzz-nothing"},
    "big_page": {"page_size": 50},
    "page_past_end": {"page": 9},
    "empty_q": {"q": ""},
    "bad_page_size": {"page_size": 0},
    "bad_page": {"page": "abc"},
}

T0 = datetime(2027, 3, 1, 9, 0, tzinfo=UTC)


def uid(n: int) -> uuid.UUID:
    return uuid.UUID(int=n)


async def seed() -> None:
    engine = create_async_engine(os.environ["DATABASE_URL"])
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    await engine.dispose()

    async with AsyncSessionLocal() as s:
        owner = User(id=uid(1), email="owner@example.test", password="x", created_at=T0, updated_at=T0)
        s.add(owner)
        await s.flush()
        venues = [
            Venue(
                id=uid(100 + i),
                creator_id=owner.id,
                name=name,
                address_line="1 Main St",
                city=city,
                province="Davao del Sur",
                postal_code="8000",
                region="XI",
                country="PH",
                capacity=100,
                venue_type=VenueType.INDOOR,
                is_partner=True,
                created_at=T0,
                updated_at=T0,
            )
            for i, (name, city) in enumerate([("SMX Davao", "Davao City"), ("Hub Café", "Tagum")])
        ]
        s.add_all(venues)
        await s.flush()

        events = [
            # (title, status, start offset in days, banner)
            ("DeFi Summit 2027", EventStatus.POSTED, 10, "event-banner/summit.webp"),
            ("Builders Night", EventStatus.POSTED, 3, None),
            ("Wallet Security 101", EventStatus.POSTED, 5, "https://images.example.test/legacy.png"),
            ("100% On-chain: DeFi Workshop", EventStatus.POSTED, 7, None),
            ("Validator Summit Asia", EventStatus.POSTED, 20, None),
            ("Hidden draft", EventStatus.DRAFT, 1, None),
            ("Community Meetup Jan", EventStatus.ENDED, -40, None),
            ("Community Meetup Feb", EventStatus.ENDED, -10, "event-banner/meetup.webp"),
            ("Cancelled meetup", EventStatus.CANCELLED, 2, None),
        ]
        for i, (title, status, days, banner) in enumerate(events):
            start = T0 + timedelta(days=days)
            s.add(
                Event(
                    id=uid(1000 + i),
                    title=title,
                    description=f"<p>About {title}</p>",
                    start_date=start,
                    end_date=start + timedelta(hours=8),
                    status=status,
                    created_by=owner.id,
                    banner_url=banner,
                    created_at=T0,
                    updated_at=T0,
                )
            )
        await s.flush()

        # Two sessions on the summit (out of order, to check ordering), one on two others.
        sessions = [
            (1000, 101, "Afternoon track", 10, 13, None, 50),
            (1000, 100, "Keynote", 10, 9, "Opening talk", None),
            (1001, 100, "Lightning talks", 3, 18, None, 30),
            (1007, 101, "Feb meetup", -10, 17, None, None),
        ]
        for j, (event_n, venue_n, title, days, hour, desc, slots) in enumerate(sessions):
            start = (T0 + timedelta(days=days)).replace(hour=hour)
            s.add(
                EventSession(
                    id=uid(5000 + j),
                    event_id=uid(event_n),
                    venue_id=uid(venue_n),
                    title=title,
                    description=desc,
                    start_datetime=start,
                    end_datetime=start + timedelta(hours=2),
                    status=EventSessionStatus.POSTED,
                    max_slots=slots,
                    # Microseconds on one row: JS Dates only keep milliseconds.
                    created_at=T0 + timedelta(microseconds=123456 if j == 3 else 0),
                    updated_at=T0 + timedelta(minutes=j, microseconds=1500 if j == 3 else 0),
                )
            )
        await s.commit()

        # Show how the ORM stored the enum columns (names or values?).
        rows = (await s.execute(text("select distinct status from events order by 1"))).scalars().all()
        print("events.status as stored:", rows)


def dump(args: list[str], out: Path) -> None:
    url = os.environ["DATABASE_URL"].replace("+asyncpg", "")
    cmd = ["pg_dump", url, "--no-owner", "--no-privileges", *args, *[f"--table={t}" for t in TABLES]]
    sql = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    # Drop psql-only meta-commands and settings so any client can replay the file.
    keep = [ln for ln in sql.splitlines() if not ln.startswith(("\\", "SET ", "SELECT pg_catalog.set_config"))]
    if "--schema-only" in args:
        # pg_dump --table leaves out the enum types those tables use.
        q = (
            "select format('CREATE TYPE public.%I AS ENUM (%s);', t.typname, string_agg(quote_literal(e.enumlabel), ', ' order by e.enumsortorder))"
            " from pg_type t join pg_enum e on e.enumtypid = t.oid group by t.typname order by t.typname"
        )
        types = subprocess.run(["psql", url, "-Atc", q], check=True, capture_output=True, text=True).stdout.splitlines()
        keep = types + keep
    out.write_text("\n".join(keep) + "\n")


async def capture() -> None:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        for name, params in CASES.items():
            r = await client.get("/events/public", params=params)
            body = {"request": {"params": params}, "status": r.status_code, "body": r.json()}
            (HERE / "golden" / f"{name}.json").write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n")
            print(f"{name}: {r.status_code}")


async def main() -> None:
    await seed()
    dump(["--schema-only"], HERE / "schema.sql")
    dump(["--data-only", "--inserts"], HERE / "seed.sql")
    await capture()


if __name__ == "__main__":
    asyncio.run(main())

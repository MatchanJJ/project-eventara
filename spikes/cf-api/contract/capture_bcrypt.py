"""Record bcrypt hashes made by the server's own hashing code, so the Workers
tests can check that bcryptjs verifies them, and time the Python side.

Run from server/:  PYTHONPATH=. uv run python ../spikes/cf-api/contract/capture_bcrypt.py
Writes contract/bcrypt_vectors.json.
"""

import json
import time
from importlib.metadata import version
from pathlib import Path

import bcrypt

from app.core.security.hashing import hash_string, verify_hash

PASSWORDS = ["correct horse battery staple", "Pässwörd-ñ-日本", "123456", "x" * 72]


def main() -> None:
    vectors = []
    for pw in PASSWORDS:
        h = hash_string(pw)  # the server's default cost (bcrypt.gensalt() -> 12)
        assert verify_hash(pw, h)
        vectors.append({"password": pw, "hash": h})

    # bcrypt 5 refuses passwords over 72 bytes instead of truncating them.
    try:
        hash_string("x" * 73)
        over_72 = "truncated"
    except ValueError as exc:
        over_72 = f"ValueError: {exc}"

    timings = {}
    for cost in (10, 11, 12):
        salt = bcrypt.gensalt(rounds=cost)
        runs = []
        for _ in range(5):
            t = time.perf_counter()
            bcrypt.hashpw(b"correct horse battery staple", salt)
            runs.append((time.perf_counter() - t) * 1000)
        timings[str(cost)] = round(sorted(runs)[len(runs) // 2], 1)

    out = {
        "bcrypt_version": version("bcrypt"),
        "default_cost": int(vectors[0]["hash"].split("$")[2]),
        "over_72_bytes": over_72,
        "python_median_ms_by_cost": timings,
        "vectors": vectors,
    }
    (Path(__file__).parent / "bcrypt_vectors.json").write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps({k: v for k, v in out.items() if k != "vectors"}, indent=2))


if __name__ == "__main__":
    main()

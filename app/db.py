"""SQLite storage. One file, no server, safe to back up by copying."""
from __future__ import annotations

import json
import os
import re
import sqlite3
from typing import Any, Iterable

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS recipes (
    id            INTEGER PRIMARY KEY,
    title         TEXT NOT NULL,
    source        TEXT NOT NULL DEFAULT 'manual',
    source_id     TEXT,
    source_url    TEXT,
    image_url     TEXT,
    description   TEXT,
    servings      INTEGER,
    total_minutes INTEGER,
    cuisine       TEXT,
    category      TEXT,
    tags          TEXT NOT NULL DEFAULT '[]',
    ingredients   TEXT NOT NULL DEFAULT '[]',
    steps         TEXT NOT NULL DEFAULT '[]',
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (source, source_id)
);

CREATE TABLE IF NOT EXISTS plan (
    id          INTEGER PRIMARY KEY,
    date        TEXT NOT NULL,
    slot        TEXT NOT NULL,
    recipe_id   INTEGER REFERENCES recipes(id) ON DELETE SET NULL,
    note        TEXT,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (date, slot)
);

CREATE TABLE IF NOT EXISTS ratings (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipe_id   INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    stars       INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment     TEXT,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, recipe_id)
);

CREATE TABLE IF NOT EXISTS recipe_dislikes (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipe_id   INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, recipe_id)
);

CREATE TABLE IF NOT EXISTS ingredient_dislikes (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ingredient  TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (user_id, ingredient)
);

CREATE INDEX IF NOT EXISTS plan_date ON plan(date);
"""

JSON_COLUMNS = ("tags", "ingredients", "steps")


def connect(path: str) -> sqlite3.Connection:
    if path != ":memory:":
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init(conn: sqlite3.Connection, seed_users: Iterable[str] = ()) -> None:
    conn.executescript(SCHEMA)
    for name in seed_users:
        conn.execute("INSERT OR IGNORE INTO users(name) VALUES (?)", (name,))
    conn.commit()


def row_to_recipe(row: sqlite3.Row) -> dict[str, Any]:
    data = dict(row)
    for col in JSON_COLUMNS:
        if col in data and isinstance(data[col], str):
            data[col] = json.loads(data[col] or "[]")
    return data


# --- Ingredient matching -----------------------------------------------------

def _ingredient_pattern(term: str) -> re.Pattern[str]:
    """Match a disliked ingredient as a whole word, allowing simple plurals.

    "mushroom" matches "2 cups sliced mushrooms" but "pea" does not match "peanut".
    """
    base = term.strip().lower()
    # Reduce the term to a rough singular, then allow common plural endings.
    if base.endswith("ies") and len(base) > 4:
        base = base[:-3] + "y"
    elif base.endswith("oes"):
        base = base[:-2]
    elif base.endswith("s") and not base.endswith("ss") and len(base) > 3:
        base = base[:-1]
    if base.endswith("y") and len(base) > 2 and base[-2] not in "aeiou":
        stem = re.escape(base[:-1]) + r"(?:y|ies)"
    else:
        stem = re.escape(base) + r"(?:s|es)?"
    return re.compile(r"\b" + stem + r"\b", re.IGNORECASE)


def find_conflicts(
    recipe: dict[str, Any],
    ingredient_dislikes: dict[int, list[str]],
    recipe_dislikes: dict[int, set[int]],
    user_names: dict[int, str],
) -> list[dict[str, Any]]:
    """Return who would object to this recipe and why."""
    texts = []
    for ing in recipe.get("ingredients") or []:
        if isinstance(ing, dict):
            texts.append(f"{ing.get('text', '')} {ing.get('name', '')}")
        else:
            texts.append(str(ing))
    haystack = "\n".join(texts) + "\n" + (recipe.get("title") or "")

    conflicts = []
    for user_id, name in user_names.items():
        if recipe["id"] in recipe_dislikes.get(user_id, set()):
            conflicts.append({"user_id": user_id, "user": name, "reason": "recipe"})
        hits = [t for t in ingredient_dislikes.get(user_id, []) if _ingredient_pattern(t).search(haystack)]
        if hits:
            conflicts.append({"user_id": user_id, "user": name, "reason": "ingredient", "ingredients": hits})
    return conflicts


def load_preferences(conn: sqlite3.Connection):
    users = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM users")}
    ing: dict[int, list[str]] = {}
    for r in conn.execute("SELECT user_id, ingredient FROM ingredient_dislikes"):
        ing.setdefault(r["user_id"], []).append(r["ingredient"])
    rec: dict[int, set[int]] = {}
    for r in conn.execute("SELECT user_id, recipe_id FROM recipe_dislikes"):
        rec.setdefault(r["user_id"], set()).add(r["recipe_id"])
    return users, ing, rec


def rating_summary(conn: sqlite3.Connection, recipe_ids: list[int] | None = None) -> dict[int, dict[str, Any]]:
    sql = (
        "SELECT r.recipe_id, r.user_id, u.name, r.stars, r.comment FROM ratings r "
        "JOIN users u ON u.id = r.user_id"
    )
    params: list[Any] = []
    if recipe_ids is not None:
        if not recipe_ids:
            return {}
        sql += f" WHERE r.recipe_id IN ({','.join('?' * len(recipe_ids))})"
        params = recipe_ids
    out: dict[int, dict[str, Any]] = {}
    for r in conn.execute(sql, params):
        entry = out.setdefault(r["recipe_id"], {"ratings": [], "average": None})
        entry["ratings"].append({"user_id": r["user_id"], "user": r["name"], "stars": r["stars"], "comment": r["comment"]})
    for entry in out.values():
        stars = [x["stars"] for x in entry["ratings"]]
        entry["average"] = round(sum(stars) / len(stars), 2)
    return out

"""HTTP API and static frontend."""
from __future__ import annotations

import json
import random
import sqlite3
import datetime as dt
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Iterator, Optional

import httpx
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import db
from .config import Settings
from .sources import SEARCHABLE, normalize, themealdb
from .sources import url_import

STATIC = Path(__file__).parent / "static"


# --- Request bodies ----------------------------------------------------------

class UserIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)


class IngredientIn(BaseModel):
    text: str
    name: Optional[str] = None


class RecipeIn(BaseModel):
    title: str = Field(min_length=1)
    source_url: Optional[str] = None
    image_url: Optional[str] = None
    description: Optional[str] = None
    servings: Optional[int] = None
    total_minutes: Optional[int] = None
    cuisine: Optional[str] = None
    category: Optional[str] = None
    tags: list[str] = []
    ingredients: list[IngredientIn | str] = []
    steps: list[str] = []


class ImportIn(BaseModel):
    source: Optional[str] = None
    source_id: Optional[str] = None
    url: Optional[str] = None


class PlanIn(BaseModel):
    date: dt.date
    slot: Optional[str] = None
    recipe_id: Optional[int] = None
    note: Optional[str] = None
    user_id: Optional[int] = None


class SuggestIn(BaseModel):
    date: Optional[dt.date] = None
    exclude_recipe_ids: list[int] = []


class FillIn(BaseModel):
    start: Optional[dt.date] = None
    days: Optional[int] = None
    user_id: Optional[int] = None


class RatingIn(BaseModel):
    user_id: int
    stars: int = Field(ge=1, le=5)
    comment: Optional[str] = None


class IngredientDislikeIn(BaseModel):
    ingredient: str = Field(min_length=1, max_length=60)


# --- App ---------------------------------------------------------------------

def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    app = FastAPI(title=settings.title, docs_url="/api/docs", openapi_url="/api/openapi.json")
    app.state.settings = settings

    init_conn = db.connect(settings.db_path)
    db.init(init_conn, settings.seed_users)
    # Keep an in-memory DB alive across requests (used by tests).
    app.state.shared_conn = init_conn if settings.db_path == ":memory:" else None
    if app.state.shared_conn is None:
        init_conn.close()

    def get_conn(request: Request) -> Iterator[sqlite3.Connection]:
        shared = request.app.state.shared_conn
        if shared is not None:
            yield shared
            return
        conn = db.connect(settings.db_path)
        try:
            yield conn
        finally:
            conn.close()

    Conn = Depends(get_conn)

    # ---- helpers ----

    def recipe_or_404(conn, recipe_id: int) -> dict[str, Any]:
        row = conn.execute("SELECT * FROM recipes WHERE id = ?", (recipe_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Recipe not found")
        return db.row_to_recipe(row)

    def user_or_404(conn, user_id: int) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(404, "User not found")
        return row

    def decorate(conn, recipes: list[dict[str, Any]], full: bool = False) -> list[dict[str, Any]]:
        users, ing, rec = db.load_preferences(conn)
        ratings = db.rating_summary(conn, [r["id"] for r in recipes])
        out = []
        for r in recipes:
            item = dict(r) if full else summary(r)
            item["conflicts"] = db.find_conflicts(r, ing, rec, users)
            item["rating"] = ratings.get(r["id"], {"ratings": [], "average": None})
            out.append(item)
        return out

    def summary(r: dict[str, Any]) -> dict[str, Any]:
        keys = ("id", "title", "source", "source_url", "image_url", "cuisine", "category", "tags", "total_minutes", "servings")
        return {k: r.get(k) for k in keys} | {"ingredient_count": len(r.get("ingredients") or [])}

    def save_recipe(conn, data: dict[str, Any]) -> int:
        data = normalize(data)
        if data["source_id"]:
            existing = conn.execute(
                "SELECT id FROM recipes WHERE source = ? AND source_id = ?", (data["source"], data["source_id"])
            ).fetchone()
            if existing:
                return existing["id"]
        cols = list(data.keys())
        values = [json.dumps(data[c]) if c in db.JSON_COLUMNS else data[c] for c in cols]
        cur = conn.execute(
            f"INSERT INTO recipes ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", values
        )
        conn.commit()
        return cur.lastrowid

    def check_slot(slot: Optional[str]) -> str:
        slot = (slot or settings.meal_slots[-1]).lower()
        if slot not in settings.meal_slots:
            raise HTTPException(400, f"Unknown meal slot '{slot}'. Configured: {', '.join(settings.meal_slots)}")
        return slot

    def pick_suggestion(conn, on: date, exclude: set[int]) -> Optional[dict[str, Any]]:
        rows = [db.row_to_recipe(r) for r in conn.execute("SELECT * FROM recipes")]
        if not rows:
            return None
        users, ing, rec = db.load_preferences(conn)
        ratings = db.rating_summary(conn)
        window_start = (on - timedelta(days=settings.suggest_repeat_days)).isoformat()
        window_end = (on + timedelta(days=settings.suggest_repeat_days)).isoformat()
        recent = {
            r["recipe_id"]
            for r in conn.execute(
                "SELECT recipe_id FROM plan WHERE recipe_id IS NOT NULL AND date BETWEEN ? AND ?",
                (window_start, window_end),
            )
        }
        candidates, weights = [], []
        for r in rows:
            if r["id"] in exclude or r["id"] in recent:
                continue
            if db.find_conflicts(r, ing, rec, users):
                continue
            avg = ratings.get(r["id"], {}).get("average")
            # Unrated recipes get a neutral weight so new things still come up.
            weight = (avg if avg is not None else 3.0) ** 2
            if avg is not None and avg < 2:
                weight = 0.5
            candidates.append(r)
            weights.append(weight)
        if not candidates:
            return None
        return random.choices(candidates, weights=weights, k=1)[0]

    # ---- config & users ----

    @app.get("/healthz")
    def healthz():
        return {"ok": True}

    @app.get("/api/config")
    def get_config():
        return {
            "title": settings.title,
            "meal_slots": settings.meal_slots,
            "days_ahead": settings.days_ahead,
            "sources": [s for s in settings.sources if s in SEARCHABLE or s == "url"],
            "week_starts_monday": settings.week_starts_monday,
        }

    @app.get("/api/users")
    def list_users(conn=Conn):
        return [dict(r) for r in conn.execute("SELECT id, name FROM users ORDER BY name")]

    @app.post("/api/users", status_code=201)
    def create_user(body: UserIn, conn=Conn):
        try:
            cur = conn.execute("INSERT INTO users(name) VALUES (?)", (body.name.strip(),))
            conn.commit()
        except sqlite3.IntegrityError:
            raise HTTPException(409, "A user with that name already exists")
        return {"id": cur.lastrowid, "name": body.name.strip()}

    @app.delete("/api/users/{user_id}", status_code=204)
    def delete_user(user_id: int, conn=Conn):
        user_or_404(conn, user_id)
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        conn.commit()

    # ---- preferences ----

    @app.get("/api/users/{user_id}/preferences")
    def get_preferences(user_id: int, conn=Conn):
        user_or_404(conn, user_id)
        ingredients = [r["ingredient"] for r in conn.execute(
            "SELECT ingredient FROM ingredient_dislikes WHERE user_id = ? ORDER BY ingredient", (user_id,))]
        recipes = [dict(r) for r in conn.execute(
            "SELECT r.id, r.title, r.image_url FROM recipe_dislikes d JOIN recipes r ON r.id = d.recipe_id "
            "WHERE d.user_id = ? ORDER BY r.title", (user_id,))]
        return {"disliked_ingredients": ingredients, "disliked_recipes": recipes}

    @app.post("/api/users/{user_id}/disliked-ingredients", status_code=201)
    def add_ingredient_dislike(user_id: int, body: IngredientDislikeIn, conn=Conn):
        user_or_404(conn, user_id)
        conn.execute("INSERT OR IGNORE INTO ingredient_dislikes(user_id, ingredient) VALUES (?, ?)",
                     (user_id, body.ingredient.strip().lower()))
        conn.commit()
        return {"ok": True}

    @app.delete("/api/users/{user_id}/disliked-ingredients/{ingredient}", status_code=204)
    def remove_ingredient_dislike(user_id: int, ingredient: str, conn=Conn):
        conn.execute("DELETE FROM ingredient_dislikes WHERE user_id = ? AND ingredient = ?", (user_id, ingredient))
        conn.commit()

    @app.put("/api/users/{user_id}/disliked-recipes/{recipe_id}", status_code=204)
    def add_recipe_dislike(user_id: int, recipe_id: int, conn=Conn):
        user_or_404(conn, user_id)
        recipe_or_404(conn, recipe_id)
        conn.execute("INSERT OR IGNORE INTO recipe_dislikes(user_id, recipe_id) VALUES (?, ?)", (user_id, recipe_id))
        conn.commit()

    @app.delete("/api/users/{user_id}/disliked-recipes/{recipe_id}", status_code=204)
    def remove_recipe_dislike(user_id: int, recipe_id: int, conn=Conn):
        conn.execute("DELETE FROM recipe_dislikes WHERE user_id = ? AND recipe_id = ?", (user_id, recipe_id))
        conn.commit()

    # ---- recipes (local library) ----

    @app.get("/api/recipes")
    def list_recipes(
        q: str = "",
        hide_conflicts: bool = False,
        sort: str = Query("title", pattern="^(title|rating|recent)$"),
        conn=Conn,
    ):
        sql, params = "SELECT * FROM recipes", []
        if q.strip():
            like = f"%{q.strip()}%"
            sql += " WHERE title LIKE ? OR ingredients LIKE ? OR tags LIKE ? OR cuisine LIKE ? OR category LIKE ?"
            params = [like] * 5
        recipes = [db.row_to_recipe(r) for r in conn.execute(sql, params)]
        items = decorate(conn, recipes)
        if hide_conflicts:
            items = [i for i in items if not i["conflicts"]]
        if sort == "rating":
            items.sort(key=lambda i: (i["rating"]["average"] is None, -(i["rating"]["average"] or 0), i["title"].lower()))
        elif sort == "recent":
            items.sort(key=lambda i: -i["id"])
        else:
            items.sort(key=lambda i: i["title"].lower())
        return items

    @app.get("/api/recipes/{recipe_id}")
    def get_recipe(recipe_id: int, conn=Conn):
        recipe = recipe_or_404(conn, recipe_id)
        item = decorate(conn, [recipe], full=True)[0]
        item["planned"] = [dict(r) for r in conn.execute(
            "SELECT date, slot FROM plan WHERE recipe_id = ? ORDER BY date DESC LIMIT 10", (recipe_id,))]
        return item

    @app.post("/api/recipes", status_code=201)
    def create_recipe(body: RecipeIn, conn=Conn):
        data = body.model_dump()
        data["source"] = "manual"
        data["source_id"] = None
        return {"id": save_recipe(conn, data)}

    @app.put("/api/recipes/{recipe_id}")
    def update_recipe(recipe_id: int, body: RecipeIn, conn=Conn):
        current = recipe_or_404(conn, recipe_id)
        data = normalize(body.model_dump() | {"source": current["source"], "source_id": current["source_id"]})
        sets = ", ".join(f"{c} = ?" for c in data)
        values = [json.dumps(data[c]) if c in db.JSON_COLUMNS else data[c] for c in data]
        conn.execute(f"UPDATE recipes SET {sets} WHERE id = ?", values + [recipe_id])
        conn.commit()
        return {"id": recipe_id}

    @app.delete("/api/recipes/{recipe_id}", status_code=204)
    def delete_recipe(recipe_id: int, conn=Conn):
        recipe_or_404(conn, recipe_id)
        conn.execute("DELETE FROM recipes WHERE id = ?", (recipe_id,))
        conn.commit()

    @app.put("/api/recipes/{recipe_id}/ratings")
    def rate_recipe(recipe_id: int, body: RatingIn, conn=Conn):
        recipe_or_404(conn, recipe_id)
        user_or_404(conn, body.user_id)
        conn.execute(
            "INSERT INTO ratings(user_id, recipe_id, stars, comment) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(user_id, recipe_id) DO UPDATE SET stars = excluded.stars, comment = excluded.comment, "
            "updated_at = datetime('now')",
            (body.user_id, recipe_id, body.stars, body.comment),
        )
        conn.commit()
        return db.rating_summary(conn, [recipe_id]).get(recipe_id)

    @app.delete("/api/recipes/{recipe_id}/ratings/{user_id}", status_code=204)
    def unrate_recipe(recipe_id: int, user_id: int, conn=Conn):
        conn.execute("DELETE FROM ratings WHERE recipe_id = ? AND user_id = ?", (recipe_id, user_id))
        conn.commit()

    # ---- external sources ----

    def source_error(exc: Exception, label: str):
        if isinstance(exc, httpx.HTTPError):
            raise HTTPException(502, f"Couldn't reach {label}: {exc.__class__.__name__}")
        raise exc

    @app.get("/api/sources/search")
    def search_sources(q: str = Query(min_length=1), source: str = "themealdb", conn=Conn):
        if source not in settings.sources or source not in SEARCHABLE:
            raise HTTPException(400, f"Source '{source}' is not enabled")
        try:
            results = SEARCHABLE[source].search(q, settings)
        except Exception as exc:
            source_error(exc, source)
        known = {
            r["source_id"]: r["id"]
            for r in conn.execute("SELECT id, source_id FROM recipes WHERE source = ?", (source,))
        }
        for r in results:
            r["library_id"] = known.get(r["source_id"])
        return results

    @app.post("/api/sources/random")
    def random_from_source(conn=Conn):
        if "themealdb" not in settings.sources:
            raise HTTPException(400, "TheMealDB is not enabled")
        try:
            data = themealdb.random(settings)
        except Exception as exc:
            source_error(exc, "TheMealDB")
        if not data:
            raise HTTPException(404, "No recipe returned")
        return {"id": save_recipe(conn, data)}

    @app.post("/api/sources/import", status_code=201)
    def import_recipe(body: ImportIn, conn=Conn):
        if body.url:
            if "url" not in settings.sources:
                raise HTTPException(400, "URL import is not enabled")
            existing = conn.execute("SELECT id FROM recipes WHERE source = 'url' AND source_id = ?", (body.url,)).fetchone()
            if existing:
                return {"id": existing["id"], "existing": True}
            try:
                data = url_import.import_url(body.url.strip(), settings)
            except url_import.ImportError_ as exc:
                raise HTTPException(422, str(exc))
            except Exception as exc:
                source_error(exc, "that page")
            return {"id": save_recipe(conn, data)}
        if body.source and body.source_id:
            if body.source not in settings.sources or body.source not in SEARCHABLE:
                raise HTTPException(400, f"Source '{body.source}' is not enabled")
            try:
                data = SEARCHABLE[body.source].fetch(body.source_id, settings)
            except Exception as exc:
                source_error(exc, body.source)
            if not data:
                raise HTTPException(404, "Recipe not found at source")
            return {"id": save_recipe(conn, data)}
        raise HTTPException(400, "Give either a url, or a source and source_id")

    # ---- plan ----

    @app.get("/api/plan")
    def get_plan(start: Optional[date] = None, end: Optional[date] = None, conn=Conn):
        start = start or date.today()
        end = end or start + timedelta(days=settings.days_ahead - 1)
        if (end - start).days > 92:
            raise HTTPException(400, "Range too large (max 93 days)")
        rows = [dict(r) for r in conn.execute(
            "SELECT p.id, p.date, p.slot, p.recipe_id, p.note, u.name AS created_by FROM plan p "
            "LEFT JOIN users u ON u.id = p.created_by WHERE p.date BETWEEN ? AND ? ORDER BY p.date",
            (start.isoformat(), end.isoformat()))]
        ids = sorted({r["recipe_id"] for r in rows if r["recipe_id"]})
        recipes = {}
        if ids:
            fetched = [db.row_to_recipe(r) for r in conn.execute(
                f"SELECT * FROM recipes WHERE id IN ({','.join('?' * len(ids))})", ids)]
            recipes = {r["id"]: r for r in decorate(conn, fetched)}
        for r in rows:
            r["recipe"] = recipes.get(r["recipe_id"])
        return {"start": start.isoformat(), "end": end.isoformat(), "slots": settings.meal_slots, "entries": rows}

    @app.put("/api/plan")
    def set_plan(body: PlanIn, conn=Conn):
        slot = check_slot(body.slot)
        if body.recipe_id is not None:
            recipe_or_404(conn, body.recipe_id)
        if body.recipe_id is None and not (body.note or "").strip():
            conn.execute("DELETE FROM plan WHERE date = ? AND slot = ?", (body.date.isoformat(), slot))
            conn.commit()
            return {"deleted": True}
        conn.execute(
            "INSERT INTO plan(date, slot, recipe_id, note, created_by) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(date, slot) DO UPDATE SET recipe_id = excluded.recipe_id, note = excluded.note, "
            "created_by = excluded.created_by, updated_at = datetime('now')",
            (body.date.isoformat(), slot, body.recipe_id, (body.note or "").strip() or None, body.user_id),
        )
        conn.commit()
        return {"ok": True}

    @app.delete("/api/plan/{entry_id}", status_code=204)
    def delete_plan(entry_id: int, conn=Conn):
        conn.execute("DELETE FROM plan WHERE id = ?", (entry_id,))
        conn.commit()

    @app.post("/api/plan/suggest")
    def suggest(body: SuggestIn, conn=Conn):
        choice = pick_suggestion(conn, body.date or date.today(), set(body.exclude_recipe_ids))
        if not choice:
            raise HTTPException(404, "No suitable recipes. Add more recipes or relax dislikes.")
        return decorate(conn, [choice])[0]

    @app.post("/api/plan/fill")
    def fill_plan(body: FillIn, conn=Conn):
        """Fill every empty slot in the range with a suggestion."""
        start = body.start or date.today()
        days = max(1, min(31, body.days or settings.days_ahead))
        filled = []
        for offset in range(days):
            day = start + timedelta(days=offset)
            for slot in settings.meal_slots:
                taken = conn.execute("SELECT 1 FROM plan WHERE date = ? AND slot = ?", (day.isoformat(), slot)).fetchone()
                if taken:
                    continue
                choice = pick_suggestion(conn, day, set())
                if not choice:
                    return {"filled": filled, "message": "Ran out of suitable recipes"}
                conn.execute("INSERT INTO plan(date, slot, recipe_id, created_by) VALUES (?, ?, ?, ?)",
                             (day.isoformat(), slot, choice["id"], body.user_id))
                conn.commit()
                filled.append({"date": day.isoformat(), "slot": slot, "recipe_id": choice["id"], "title": choice["title"]})
        return {"filled": filled}

    # ---- frontend ----

    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(STATIC / "index.html")

    return app


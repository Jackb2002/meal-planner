"""Runtime configuration, read from environment variables.

Every setting has a sensible default so the app runs with zero config.
See `.env.example` for the full list.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field


def _list(value: str | None, default: list[str]) -> list[str]:
    if value is None or not value.strip():
        return default
    return [part.strip() for part in value.split(",") if part.strip()]


def _int(value: str | None, default: int) -> int:
    try:
        return int(value) if value else default
    except ValueError:
        return default


def _bool(value: str | None, default: bool) -> bool:
    if value is None or value == "":
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass
class Settings:
    title: str = "Meal Planner"
    db_path: str = "./data/mealplanner.db"
    # Users created on first start. More can be added in the UI.
    seed_users: list[str] = field(default_factory=list)
    # Meal slots shown per day, e.g. "dinner" or "breakfast,lunch,dinner".
    meal_slots: list[str] = field(default_factory=lambda: ["dinner"])
    days_ahead: int = 7
    # Enabled external recipe sources: "themealdb" and/or "url".
    sources: list[str] = field(default_factory=lambda: ["themealdb", "url"])
    themealdb_api_key: str = "1"
    themealdb_base_url: str = "https://www.themealdb.com/api/json/v1"
    # Don't suggest a recipe that was planned within this many days.
    suggest_repeat_days: int = 10
    http_timeout: float = 15.0
    # Week starts on Monday (ISO) unless set to false.
    week_starts_monday: bool = True

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ.get
        return cls(
            title=env("MEALPLANNER_TITLE") or cls.title,
            db_path=env("MEALPLANNER_DB_PATH") or cls.db_path,
            seed_users=_list(env("MEALPLANNER_USERS"), []),
            meal_slots=[s.lower() for s in _list(env("MEALPLANNER_MEAL_SLOTS"), ["dinner"])],
            days_ahead=max(1, min(31, _int(env("MEALPLANNER_DAYS_AHEAD"), 7))),
            sources=[s.lower() for s in _list(env("MEALPLANNER_SOURCES"), ["themealdb", "url"])],
            themealdb_api_key=env("THEMEALDB_API_KEY") or "1",
            themealdb_base_url=env("THEMEALDB_BASE_URL") or cls.themealdb_base_url,
            suggest_repeat_days=max(0, _int(env("MEALPLANNER_SUGGEST_REPEAT_DAYS"), 10)),
            http_timeout=float(env("MEALPLANNER_HTTP_TIMEOUT") or 15),
            week_starts_monday=_bool(env("MEALPLANNER_WEEK_STARTS_MONDAY"), True),
        )

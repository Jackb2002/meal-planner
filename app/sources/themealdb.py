"""TheMealDB (https://www.themealdb.com) - free recipe API.

The public test key "1" works for personal use. Set THEMEALDB_API_KEY if you
have a supporter key.
"""
from __future__ import annotations

import re

import httpx

NAME = "TheMealDB"


def _url(settings, endpoint: str) -> str:
    return f"{settings.themealdb_base_url.rstrip('/')}/{settings.themealdb_api_key}/{endpoint}"


def _get(settings, endpoint: str, params: dict) -> dict:
    with httpx.Client(timeout=settings.http_timeout) as client:
        resp = client.get(_url(settings, endpoint), params=params)
        resp.raise_for_status()
        return resp.json() or {}


def search(query: str, settings) -> list[dict]:
    data = _get(settings, "search.php", {"s": query})
    return [
        {
            "source": "themealdb",
            "source_id": m["idMeal"],
            "title": m.get("strMeal"),
            "image_url": m.get("strMealThumb"),
            "cuisine": m.get("strArea"),
            "category": m.get("strCategory"),
        }
        for m in data.get("meals") or []
    ]


def fetch(source_id: str, settings) -> dict | None:
    data = _get(settings, "lookup.php", {"i": source_id})
    meals = data.get("meals") or []
    return to_recipe(meals[0]) if meals else None


def random(settings) -> dict | None:
    data = _get(settings, "random.php", {})
    meals = data.get("meals") or []
    return to_recipe(meals[0]) if meals else None


_STEP_LABEL = re.compile(r"^(step\s*\d+[:.)]?|\d+[.)])\s*", re.IGNORECASE)


def split_steps(text: str) -> list[str]:
    steps = []
    for line in re.split(r"\r?\n+", text or ""):
        line = _STEP_LABEL.sub("", line.strip()).strip()
        if line and not re.fullmatch(r"step\s*\d*", line, re.IGNORECASE):
            steps.append(line)
    return steps


def to_recipe(meal: dict) -> dict:
    ingredients = []
    for i in range(1, 21):
        name = (meal.get(f"strIngredient{i}") or "").strip()
        measure = (meal.get(f"strMeasure{i}") or "").strip()
        if name:
            ingredients.append({"text": f"{measure} {name}".strip(), "name": name})
    tags = [t for t in (meal.get("strTags") or "").split(",") if t.strip()]
    return {
        "title": meal.get("strMeal"),
        "source": "themealdb",
        "source_id": meal.get("idMeal"),
        "source_url": meal.get("strSource") or f"https://www.themealdb.com/meal/{meal.get('idMeal')}",
        "image_url": meal.get("strMealThumb"),
        "description": None,
        "servings": None,
        "total_minutes": None,
        "cuisine": meal.get("strArea"),
        "category": meal.get("strCategory"),
        "tags": tags,
        "ingredients": ingredients,
        "steps": split_steps(meal.get("strInstructions") or ""),
    }

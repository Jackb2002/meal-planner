"""External recipe sources.

Each source turns something external into a *normalized recipe* dict:

    {
        "title": str, "source": str, "source_id": str | None, "source_url": str | None,
        "image_url": str | None, "description": str | None, "servings": int | None,
        "total_minutes": int | None, "cuisine": str | None, "category": str | None,
        "tags": [str], "ingredients": [{"text": str, "name": str | None}], "steps": [str],
    }

To add a source, write a module with `search(query, settings)` returning a list of
lightweight results ({source, source_id, title, image_url, ...}) and
`fetch(source_id, settings)` returning a normalized recipe, then register it in
SEARCHABLE below.
"""
from . import themealdb

SEARCHABLE = {
    "themealdb": themealdb,
}


def normalize(data: dict) -> dict:
    """Fill in defaults and clean a recipe dict from any source or from the UI."""
    ingredients = []
    for ing in data.get("ingredients") or []:
        if isinstance(ing, str):
            ing = {"text": ing, "name": None}
        text = (ing.get("text") or "").strip()
        if text:
            ingredients.append({"text": text, "name": (ing.get("name") or None)})
    steps = [s.strip() for s in (data.get("steps") or []) if s and s.strip()]
    tags = sorted({t.strip() for t in (data.get("tags") or []) if t and t.strip()})
    return {
        "title": (data.get("title") or "Untitled recipe").strip(),
        "source": data.get("source") or "manual",
        "source_id": data.get("source_id"),
        "source_url": data.get("source_url"),
        "image_url": data.get("image_url"),
        "description": data.get("description"),
        "servings": _positive_int(data.get("servings")),
        "total_minutes": _positive_int(data.get("total_minutes")),
        "cuisine": data.get("cuisine") or None,
        "category": data.get("category") or None,
        "tags": tags,
        "ingredients": ingredients,
        "steps": steps,
    }


def _positive_int(value):
    try:
        n = int(float(value))
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None

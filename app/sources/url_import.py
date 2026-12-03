"""Import a recipe from any web page.

Uses recipe-scrapers (supports hundreds of sites, and falls back to the
schema.org Recipe data that most recipe sites embed).
"""
from __future__ import annotations

import json
import re
from urllib.parse import urlparse

import httpx

USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"


class ImportError_(Exception):
    pass


def fetch_html(url: str, settings) -> str:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ImportError_("Please enter a full http(s) URL.")
    with httpx.Client(timeout=settings.http_timeout, follow_redirects=True, headers={"User-Agent": USER_AGENT}) as client:
        resp = client.get(url)
        resp.raise_for_status()
        return resp.text


def import_url(url: str, settings) -> dict:
    html = fetch_html(url, settings)
    return parse_html(html, url)


def parse_html(html: str, url: str) -> dict:
    recipe = _with_recipe_scrapers(html, url)
    if not recipe or not recipe.get("ingredients"):
        recipe = _with_json_ld(html, url) or recipe
    if not recipe or not recipe.get("title"):
        raise ImportError_("Couldn't find a recipe on that page.")
    return recipe


def _safe(fn, default=None):
    try:
        value = fn()
        return value if value not in ("", [], None) else default
    except Exception:  # recipe-scrapers raises many different errors for missing fields
        return default


def _with_recipe_scrapers(html: str, url: str) -> dict | None:
    try:
        from recipe_scrapers import scrape_html
        s = scrape_html(html, org_url=url, supported_only=False)
    except Exception:
        return None
    steps = _safe(s.instructions_list, []) or split_text_steps(_safe(s.instructions, "") or "")
    return {
        "title": _safe(s.title),
        "source": "url",
        "source_id": url,
        "source_url": url,
        "image_url": _safe(s.image),
        "description": _safe(s.description),
        "servings": _parse_servings(_safe(s.yields)),
        "total_minutes": _safe(s.total_time),
        "cuisine": _first(_safe(s.cuisine)),
        "category": _first(_safe(s.category)),
        "tags": _split_keywords(_safe(s.keywords, [])),
        "ingredients": [{"text": t, "name": None} for t in _safe(s.ingredients, [])],
        "steps": steps,
    }


def _with_json_ld(html: str, url: str) -> dict | None:
    for block in re.findall(r'<script[^>]+application/ld\+json[^>]*>(.*?)</script>', html, re.S | re.I):
        try:
            data = json.loads(block.strip())
        except ValueError:
            continue
        node = _find_recipe_node(data)
        if node:
            return _from_schema(node, url)
    return None


def _find_recipe_node(data):
    if isinstance(data, list):
        for item in data:
            found = _find_recipe_node(item)
            if found:
                return found
    elif isinstance(data, dict):
        kind = data.get("@type")
        kinds = kind if isinstance(kind, list) else [kind]
        if "Recipe" in kinds:
            return data
        if "@graph" in data:
            return _find_recipe_node(data["@graph"])
    return None


def _from_schema(node: dict, url: str) -> dict:
    image = node.get("image")
    if isinstance(image, list):
        image = image[0] if image else None
    if isinstance(image, dict):
        image = image.get("url")
    steps: list[str] = []
    for item in _as_list(node.get("recipeInstructions")):
        if isinstance(item, str):
            steps.extend(split_text_steps(item))
        elif isinstance(item, dict):
            if item.get("@type") == "HowToSection":
                steps.extend(s.get("text", "") for s in _as_list(item.get("itemListElement")) if isinstance(s, dict))
            else:
                steps.append(item.get("text") or item.get("name") or "")
    return {
        "title": node.get("name"),
        "source": "url",
        "source_id": url,
        "source_url": url,
        "image_url": image,
        "description": node.get("description"),
        "servings": _parse_servings(node.get("recipeYield")),
        "total_minutes": _iso_minutes(node.get("totalTime")) or _sum_minutes(node.get("prepTime"), node.get("cookTime")),
        "cuisine": _first(node.get("recipeCuisine")),
        "category": _first(node.get("recipeCategory")),
        "tags": _split_keywords(node.get("keywords")),
        "ingredients": [{"text": str(t), "name": None} for t in _as_list(node.get("recipeIngredient"))],
        "steps": [re.sub(r"<[^>]+>", "", s).strip() for s in steps if s],
    }


def split_text_steps(text: str) -> list[str]:
    return [line.strip() for line in re.split(r"\r?\n+", text) if line.strip()]


def _as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def _first(value):
    if isinstance(value, list):
        return value[0] if value else None
    if isinstance(value, str) and "," in value:
        return value.split(",")[0].strip()
    return value


def _split_keywords(value) -> list[str]:
    if isinstance(value, str):
        value = value.split(",")
    return [str(v).strip() for v in (value or []) if str(v).strip()][:15]


def _parse_servings(value):
    if isinstance(value, list):
        value = value[0] if value else None
    match = re.search(r"\d+", str(value or ""))
    return int(match.group()) if match else None


def _iso_minutes(value) -> int | None:
    match = re.fullmatch(r"P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?", str(value or "").strip())
    if not match or not any(match.groups()):
        return None
    return int(match.group(1) or 0) * 60 + int(match.group(2) or 0)


def _sum_minutes(*values) -> int | None:
    total = sum(_iso_minutes(v) or 0 for v in values)
    return total or None

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import _ingredient_pattern
from app.main import create_app
from app.sources import themealdb, url_import

MEAL = {
    "idMeal": "52772",
    "strMeal": "Teriyaki Chicken Casserole",
    "strCategory": "Chicken",
    "strArea": "Japanese",
    "strInstructions": "STEP 1\r\nPreheat oven to 350.\r\n\r\nSTEP 2\r\nBake for 35 minutes.",
    "strMealThumb": "https://example.com/teriyaki.jpg",
    "strTags": "Meat,Casserole",
    "strIngredient1": "soy sauce", "strMeasure1": "3/4 cup",
    "strIngredient2": "Mushrooms", "strMeasure2": "1 cup",
    "strIngredient3": "", "strMeasure3": "",
    "strSource": None,
}

RECIPE_HTML = """
<html><head><script type="application/ld+json">
{"@context": "https://schema.org", "@graph": [
  {"@type": "WebPage", "name": "x"},
  {"@type": "Recipe", "name": "Simple Pancakes", "recipeYield": "4 servings",
   "totalTime": "PT25M", "image": ["https://example.com/p.jpg"],
   "recipeIngredient": ["200g flour", "2 eggs", "300ml milk"],
   "recipeInstructions": [{"@type": "HowToStep", "text": "Whisk everything."},
                          {"@type": "HowToStep", "text": "Fry for 2 minutes each side."}]}
]}
</script></head><body></body></html>
"""


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(themealdb, "_get", lambda settings, endpoint, params: {"meals": [MEAL]})
    monkeypatch.setattr(url_import, "fetch_html", lambda url, settings: RECIPE_HTML)
    settings = Settings(db_path=":memory:", seed_users=["Alex", "Sam"], meal_slots=["lunch", "dinner"])
    return TestClient(create_app(settings))


def users(client):
    return {u["name"]: u["id"] for u in client.get("/api/users").json()}


def test_config_and_seed_users(client):
    cfg = client.get("/api/config").json()
    assert cfg["meal_slots"] == ["lunch", "dinner"]
    assert set(users(client)) == {"Alex", "Sam"}


def test_search_and_import_themealdb(client):
    results = client.get("/api/sources/search", params={"q": "chicken"}).json()
    assert results[0]["title"] == "Teriyaki Chicken Casserole"
    assert results[0]["library_id"] is None

    rid = client.post("/api/sources/import", json={"source": "themealdb", "source_id": "52772"}).json()["id"]
    recipe = client.get(f"/api/recipes/{rid}").json()
    assert recipe["ingredients"][0] == {"text": "3/4 cup soy sauce", "name": "soy sauce"}
    assert recipe["steps"] == ["Preheat oven to 350.", "Bake for 35 minutes."]
    assert recipe["tags"] == ["Casserole", "Meat"]

    # Importing again returns the same recipe, and search shows it's in the library.
    again = client.post("/api/sources/import", json={"source": "themealdb", "source_id": "52772"}).json()["id"]
    assert again == rid
    assert client.get("/api/sources/search", params={"q": "chicken"}).json()[0]["library_id"] == rid


def test_import_from_url(client):
    rid = client.post("/api/sources/import", json={"url": "https://example.com/pancakes"}).json()["id"]
    r = client.get(f"/api/recipes/{rid}").json()
    assert r["title"] == "Simple Pancakes"
    assert r["servings"] == 4
    assert r["total_minutes"] == 25
    assert [i["text"] for i in r["ingredients"]] == ["200g flour", "2 eggs", "300ml milk"]
    assert len(r["steps"]) == 2


def test_url_import_rejects_non_http(client, monkeypatch):
    monkeypatch.undo()
    res = client.post("/api/sources/import", json={"url": "file:///etc/passwd"})
    assert res.status_code == 422


def test_dislikes_flag_and_filter(client):
    u = users(client)
    rid = client.post("/api/sources/import", json={"source": "themealdb", "source_id": "52772"}).json()["id"]
    client.post(f"/api/users/{u['Sam']}/disliked-ingredients", json={"ingredient": "Mushroom"})

    item = client.get("/api/recipes").json()[0]
    assert item["conflicts"] == [{"user_id": u["Sam"], "user": "Sam", "reason": "ingredient", "ingredients": ["mushroom"]}]
    assert client.get("/api/recipes", params={"hide_conflicts": True}).json() == []

    client.delete(f"/api/users/{u['Sam']}/disliked-ingredients/mushroom")
    client.put(f"/api/users/{u['Alex']}/disliked-recipes/{rid}")
    prefs = client.get(f"/api/users/{u['Alex']}/preferences").json()
    assert prefs["disliked_recipes"][0]["id"] == rid
    assert client.get("/api/recipes").json()[0]["conflicts"][0]["reason"] == "recipe"


def test_ratings(client):
    u = users(client)
    rid = client.post("/api/recipes", json={"title": "Toast", "ingredients": ["2 slices bread"]}).json()["id"]
    client.put(f"/api/recipes/{rid}/ratings", json={"user_id": u["Alex"], "stars": 5})
    summary = client.put(f"/api/recipes/{rid}/ratings", json={"user_id": u["Sam"], "stars": 2, "comment": "meh"}).json()
    assert summary["average"] == 3.5
    assert client.put(f"/api/recipes/{rid}/ratings", json={"user_id": u["Sam"], "stars": 9}).status_code == 422


def test_plan_crud_and_suggest(client):
    u = users(client)
    a = client.post("/api/recipes", json={"title": "Pasta", "ingredients": ["200g pasta"]}).json()["id"]
    b = client.post("/api/recipes", json={"title": "Mushroom risotto", "ingredients": ["300g mushrooms"]}).json()["id"]
    client.post(f"/api/users/{u['Sam']}/disliked-ingredients", json={"ingredient": "mushrooms"})

    today = date.today()
    assert client.put("/api/plan", json={"date": today.isoformat(), "recipe_id": a, "user_id": u["Alex"]}).json() == {"ok": True}
    plan = client.get("/api/plan").json()
    assert plan["entries"][0]["slot"] == "dinner"  # default slot is the last configured one
    assert plan["entries"][0]["recipe"]["title"] == "Pasta"

    # Replacing the same slot updates it rather than duplicating.
    client.put("/api/plan", json={"date": today.isoformat(), "note": "Eating out"})
    entries = client.get("/api/plan").json()["entries"]
    assert len(entries) == 1 and entries[0]["recipe"] is None and entries[0]["note"] == "Eating out"

    assert client.put("/api/plan", json={"date": today.isoformat(), "slot": "brunch", "recipe_id": a}).status_code == 400

    # Suggest skips the disliked risotto, so with pasta excluded there is nothing left.
    assert client.post("/api/plan/suggest", json={}).json()["id"] == a
    assert client.post("/api/plan/suggest", json={"exclude_recipe_ids": [a]}).status_code == 404
    assert b  # risotto exists but is never suggested


def test_fill_avoids_repeats(client):
    for name in ["A", "B", "C"]:
        client.post("/api/recipes", json={"title": name})
    start = date.today() + timedelta(days=30)
    res = client.post("/api/plan/fill", json={"start": start.isoformat(), "days": 3}).json()
    # 3 recipes, 6 slots (lunch + dinner): fills 3 then runs out because of the repeat window.
    assert len(res["filled"]) == 3
    assert len({f["recipe_id"] for f in res["filled"]}) == 3
    assert "Ran out" in res["message"]


def test_users_crud(client):
    assert client.post("/api/users", json={"name": "alex"}).status_code == 409
    new = client.post("/api/users", json={"name": "Jo"}).json()
    assert client.delete(f"/api/users/{new['id']}").status_code == 204
    assert "Jo" not in users(client)


def test_frontend_served(client):
    assert "Meal Planner" in client.get("/").text
    assert client.get("/static/app.js").status_code == 200


@pytest.mark.parametrize(
    "term,text,hit",
    [
        ("mushroom", "2 cups sliced mushrooms", True),
        ("mushrooms", "1 mushroom", True),
        ("pea", "peanut butter", False),
        ("pea", "frozen peas", True),
        ("cherry", "cherries", True),
        ("tomatoes", "1 tomato", True),
        ("olive", "olive oil", True),
    ],
)
def test_ingredient_matching(term, text, hit):
    assert bool(_ingredient_pattern(term).search(text)) is hit


def test_suggest_accepts_date(client):
    client.post("/api/recipes", json={"title": "Soup"})
    res = client.post("/api/plan/suggest", json={"date": date.today().isoformat()})
    assert res.status_code == 200 and res.json()["title"] == "Soup"

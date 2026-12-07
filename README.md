# Meal Planner

A small, self-hosted meal planner for a household. Plan what's for dinner, pull in recipes from the web, cook from an interactive recipe view, rate what you ate, and keep track of what each person won't eat.

It runs as one small container with a SQLite file, has no accounts or cloud services, and is designed to sit on a private network such as Tailscale or your LAN.

## Features

- **Upcoming view.** See the next few days at a glance, with "Tonight: …" at the top. Pick a recipe, write a note ("Eating out"), or let it suggest one.
- **Calendar.** Month view of everything planned. Tap a day to change it.
- **Suggestions.** "Suggest" and "Fill empty slots" pick recipes nobody dislikes, favour higher rated ones, and avoid repeating anything planned in the last or next 10 days.
- **Recipe sources.**
  - Search and import from [TheMealDB](https://www.themealdb.com) (free API).
  - Import from almost any recipe website by pasting the link (uses [recipe-scrapers](https://github.com/hhursev/recipe-scrapers) and schema.org data).
  - Add or edit your own.
- **Interactive recipes.** Tick off ingredients and steps (progress is remembered on that device), scale servings with automatic quantity maths, tap ⏱ next to any time in a step to start a timer, and turn on cook mode to keep the screen awake.
- **People, ratings and dislikes.** Each person rates recipes 1 to 5 and keeps a list of disliked ingredients and recipes. Anything that clashes is flagged with who and why, and is never suggested.

## Quick start (Docker Compose)

```sh
git clone <this repo> meal-planner
cd meal-planner
cp .env.example .env    # optional: set names, meal slots, etc.
docker compose up -d --build
```

Open `http://<host>:8080`. On first visit, pick who you are in the top-right corner. If you didn't set `MEALPLANNER_USERS`, add people in **Settings**.

Data lives in the `meal-planner-data` Docker volume (`/data/mealplanner.db` inside the container).

### Running without Docker

Needs Python 3.11 or newer.

```sh
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
MEALPLANNER_USERS="Alex,Sam" uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8080
```

## Configuration

All settings are environment variables and all are optional. See [`.env.example`](.env.example).

| Variable | Default | What it does |
| --- | --- | --- |
| `MEALPLANNER_TITLE` | `Meal Planner` | Name in the header and browser tab |
| `MEALPLANNER_USERS` | none | Comma-separated people to create on start. More can be added in Settings |
| `MEALPLANNER_MEAL_SLOTS` | `dinner` | Meals per day, e.g. `lunch,dinner` |
| `MEALPLANNER_DAYS_AHEAD` | `7` | Days shown on the Upcoming page (1 to 31) |
| `MEALPLANNER_SOURCES` | `themealdb,url` | Which recipe sources are enabled |
| `MEALPLANNER_SUGGEST_REPEAT_DAYS` | `10` | Don't suggest a recipe planned within this many days |
| `MEALPLANNER_WEEK_STARTS_MONDAY` | `true` | Calendar week start |
| `MEALPLANNER_DB_PATH` | `/data/mealplanner.db` in Docker, `./data/mealplanner.db` otherwise | SQLite file location |
| `MEALPLANNER_PORT` | `8080` | Host port used by `docker-compose.yml` |
| `THEMEALDB_API_KEY` | `1` | TheMealDB key. `1` is the free test key |

## Access and security

There are no logins. Choosing a person in the header only decides whose ratings and dislikes you're editing. Anyone who can reach the port can use the app, so **only expose it on a private network**.

To make it reachable only over Tailscale, either:

- bind the port to your machine's Tailscale IP in `docker-compose.yml`, e.g. `"100.101.102.103:8080:8080"`, or
- keep it on localhost (`"127.0.0.1:8080:8080"`) and publish it with `tailscale serve --bg 8080`, which gives you `https://<machine>.<tailnet>.ts.net`.

The URL importer fetches whatever page you give it from the server, so treat the app as trusted-users-only.

## Backups

The whole app state is one SQLite file. To back it up:

```sh
docker compose exec meal-planner python -c "import sqlite3; sqlite3.connect('/data/mealplanner.db').backup(sqlite3.connect('/data/backup.db'))"
docker compose cp meal-planner:/data/backup.db ./mealplanner-backup.db
```

## How it was built

Built with Claude Code. I came up with the idea, set the requirements and design (including the risograph menu-board look), and tested it on my own network. Claude wrote most of the code, the tests and the docs from that.

## Development

```sh
pip install -r requirements-dev.txt
pytest
uvicorn app.main:create_app --factory --reload --port 8080
```

API docs are served at `/api/docs`.

Project layout:

```
app/
  main.py            HTTP API and routes
  db.py              SQLite schema, dislike matching, rating summaries
  config.py          Environment settings
  sources/           Recipe sources (TheMealDB, URL import)
  static/            Frontend: plain HTML, CSS and JS, no build step
tests/               API tests (external sources are mocked)
```

To add a recipe source, add a module under `app/sources/` with `search(query, settings)` and `fetch(source_id, settings)`, and register it in `app/sources/__init__.py`.

// Meal Planner frontend: plain JS, no build step.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = $("#view");

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = { config: null, users: [], userId: null };

// ---------- storage (per-device conveniences only) ----------
const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } },
};

// ---------- API ----------
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    let msg = data?.detail ?? res.statusText;
    if (Array.isArray(msg)) msg = msg.map((d) => d.msg).join(", ");
    throw new Error(msg);
  }
  return data;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2600);
}

async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message || "Something went wrong"); }
}

// ---------- dates ----------
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseISO = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const fmtDay = (d) => d.toLocaleDateString(undefined, { weekday: "short" });
const fmtDate = (d) => d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
function relDay(d) {
  const diff = Math.round((d - today()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return fmtDay(d);
}

// ---------- small renderers ----------
const stars = (avg) => (avg == null ? "" : `<span class="stars" title="${avg} / 5">${"★".repeat(Math.round(avg))}${"☆".repeat(5 - Math.round(avg))}</span>`);
const img = (url, cls = "") => (url ? `<img src="${esc(url)}" alt="" loading="lazy" class="${cls}">` : `<div class="noimg ${cls}">🍽️</div>`);

function conflictChips(conflicts = []) {
  return conflicts.map((c) => {
    const why = c.reason === "recipe" ? "dislikes this" : `no ${c.ingredients.join(", ")}`;
    return `<span class="chip warn" title="${esc(c.user)} ${esc(why)}">⚠ ${esc(c.user)}: ${esc(why)}</span>`;
  }).join("");
}

function recipeCard(r) {
  return `<article class="card recipe-card">
    <a href="#/recipe/${r.id}">${img(r.image_url)}
      <div class="body stack">
        <div class="title">${esc(r.title)}</div>
        <div class="row small muted">${stars(r.rating?.average)} ${[r.cuisine, r.category].filter(Boolean).map(esc).join(" · ")}</div>
        ${r.conflicts?.length ? `<div class="chips">${conflictChips(r.conflicts)}</div>` : ""}
      </div>
    </a></article>`;
}

// ---------- modal ----------
const modal = $("#modal");
function openModal(html) {
  $("#modal-body").innerHTML = html;
  if (!modal.open) modal.showModal();
  return $("#modal-body");
}
function closeModal() { if (modal.open) modal.close(); }
modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });

// Pick a recipe for a date + slot
async function pickRecipe(dateStr, slot, onDone) {
  const body = openModal(`
    <div class="row spread"><h2>${esc(relDay(parseISO(dateStr)))} · ${fmtDate(parseISO(dateStr))} <span class="muted small" style="text-transform:capitalize">${esc(slot)}</span></h2>
      <button class="ghost" data-close aria-label="Close">✕</button></div>
    <div class="row">
      <input type="search" class="grow" placeholder="Search your recipes" id="pick-q" autocomplete="off">
      <button id="pick-suggest" class="primary">🎲 Suggest</button>
    </div>
    <label class="row small muted" style="margin-top:.5rem"><input type="checkbox" id="pick-hide" checked> Hide recipes someone dislikes</label>
    <div class="row" style="margin-top:.5rem"><input class="grow" id="pick-note" placeholder="Or just write a note (e.g. Eating out)"><button id="pick-note-save">Save note</button></div>
    <div class="pick-list" id="pick-list"><div class="muted">Loading…</div></div>`);
  $("[data-close]", body).onclick = closeModal;

  const choose = async (recipeId, note = null) => {
    await guard(async () => {
      await api("/api/plan", { method: "PUT", body: { date: dateStr, slot, recipe_id: recipeId, note, user_id: state.userId } });
      closeModal();
      toast("Planned");
      onDone?.();
    });
  };

  const load = async () => {
    const q = $("#pick-q", body).value;
    const hide = $("#pick-hide", body).checked;
    const items = await api(`/api/recipes?q=${encodeURIComponent(q)}&hide_conflicts=${hide}&sort=rating`).catch(() => []);
    const list = $("#pick-list", body);
    if (!items.length) {
      list.innerHTML = `<div class="empty-state">No recipes yet. <a href="#/find" data-close>Find some new ones</a>.</div>`;
      $$("[data-close]", list).forEach((a) => (a.onclick = closeModal));
      return;
    }
    list.innerHTML = items.map((r) => `
      <button class="pick-item" data-id="${r.id}">${img(r.image_url)}
        <span class="grow"><strong>${esc(r.title)}</strong><br><span class="small muted">${stars(r.rating?.average)} ${esc(r.cuisine || "")}</span>
        ${r.conflicts.length ? `<span class="chips">${conflictChips(r.conflicts)}</span>` : ""}</span>
      </button>`).join("");
    $$(".pick-item", list).forEach((b) => (b.onclick = () => choose(Number(b.dataset.id))));
  };

  let t;
  $("#pick-q", body).oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  $("#pick-hide", body).onchange = load;
  $("#pick-note-save", body).onclick = () => {
    const note = $("#pick-note", body).value.trim();
    if (note) choose(null, note);
  };
  $("#pick-suggest", body).onclick = () => guard(async () => {
    const r = await api("/api/plan/suggest", { method: "POST", body: { date: dateStr } });
    if (confirmInline(body, `How about <strong>${esc(r.title)}</strong>?`, () => choose(r.id))) return;
  });
  load();
}

function confirmInline(container, html, onYes) {
  let box = $(".inline-confirm", container);
  if (!box) {
    box = document.createElement("div");
    box.className = "inline-confirm card";
    box.style.marginTop = ".75rem";
    container.querySelector(".row").after(box);
  }
  box.innerHTML = `<div class="body row spread"><span>${html}</span><span class="row"><button class="primary" data-yes>Plan it</button><button data-no>Another</button></span></div>`;
  $("[data-yes]", box).onclick = onYes;
  $("[data-no]", box).onclick = () => $("#pick-suggest", container).click();
  return true;
}

// ---------- views ----------
function slotHTML(dateStr, slot, entry) {
  const r = entry?.recipe;
  if (!entry) {
    return `<div class="slot empty"><div class="info">
      <span class="slot-name">${esc(slot)}</span>
      <span class="muted grow">Nothing planned</span>
      <button data-pick="${dateStr}|${esc(slot)}">Pick</button></div></div>`;
  }
  if (!r) {
    return `<div class="slot empty"><div class="info">
      <span class="slot-name">${esc(slot)}</span>
      <span class="grow">📝 ${esc(entry.note || "")}</span>
      <button data-pick="${dateStr}|${esc(slot)}">Change</button>
      <button class="ghost" data-clear="${entry.id}" aria-label="Clear">✕</button></div></div>`;
  }
  return `<div class="slot">
    <a href="#/recipe/${r.id}">${img(r.image_url)}</a>
    <div class="info">
      <span class="slot-name">${esc(slot)}</span>
      <a class="title" href="#/recipe/${r.id}">${esc(r.title)}</a>
      <div class="row small muted">${stars(r.rating?.average)} ${r.total_minutes ? `⏱ ${r.total_minutes} min` : ""} ${entry.note ? `· ${esc(entry.note)}` : ""}</div>
      ${r.conflicts?.length ? `<div class="chips">${conflictChips(r.conflicts)}</div>` : ""}
      <div class="row"><button data-pick="${dateStr}|${esc(slot)}">Change</button><button class="ghost" data-clear="${entry.id}">Remove</button></div>
    </div></div>`;
}

function wireSlots(root, refresh) {
  $$("[data-pick]", root).forEach((b) => (b.onclick = () => { const [d, s] = b.dataset.pick.split("|"); pickRecipe(d, s, refresh); }));
  $$("[data-clear]", root).forEach((b) => (b.onclick = () => guard(async () => { await api(`/api/plan/${b.dataset.clear}`, { method: "DELETE" }); refresh(); })));
}

async function viewUpcoming() {
  const start = today();
  const days = state.config.days_ahead;
  const plan = await api(`/api/plan?start=${iso(start)}&end=${iso(addDays(start, days - 1))}`);
  const byKey = Object.fromEntries(plan.entries.map((e) => [`${e.date}|${e.slot}`, e]));
  const tonight = byKey[`${iso(start)}|${plan.slots[plan.slots.length - 1]}`];

  const rows = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(start, i);
    const ds = iso(d);
    rows.push(`<section class="day ${i === 0 ? "today" : ""}">
      <div class="day-label"><div class="dow">${relDay(d)}</div><div class="small muted">${fmtDate(d)}</div></div>
      <div class="slots">${plan.slots.map((s) => slotHTML(ds, s, byKey[`${ds}|${s}`])).join("")}</div>
    </section>`);
  }
  const empty = plan.slots.length * days - plan.entries.length;
  view.innerHTML = `
    <div class="row spread" style="margin-bottom:1rem">
      <div><h1>${tonight?.recipe ? `Tonight: ${esc(tonight.recipe.title)}` : "What's for dinner?"}</h1>
      <div class="muted small">Next ${days} days</div></div>
      ${empty > 0 ? `<button class="primary" id="fill">🎲 Fill ${empty} empty slot${empty === 1 ? "" : "s"}</button>` : ""}
    </div>
    <div class="day-list">${rows.join("")}</div>`;
  wireSlots(view, viewUpcoming);
  const fill = $("#fill");
  if (fill) fill.onclick = () => guard(async () => {
    fill.disabled = true;
    const res = await api("/api/plan/fill", { method: "POST", body: { start: iso(start), days, user_id: state.userId } });
    toast(res.message || `Filled ${res.filled.length} slot${res.filled.length === 1 ? "" : "s"}`);
    viewUpcoming();
  });
}

async function viewCalendar(monthParam) {
  const base = monthParam ? parseISO(`${monthParam}-01`) : new Date(today().getFullYear(), today().getMonth(), 1);
  const mondayFirst = state.config.week_starts_monday;
  const firstDow = (base.getDay() + (mondayFirst ? 6 : 0)) % 7;
  const gridStart = addDays(base, -firstDow);
  const gridEnd = addDays(gridStart, 41);
  const plan = await api(`/api/plan?start=${iso(gridStart)}&end=${iso(gridEnd)}`);
  const byDate = {};
  plan.entries.forEach((e) => (byDate[e.date] ??= []).push(e));
  const names = mondayFirst ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const prev = new Date(base.getFullYear(), base.getMonth() - 1, 1);
  const next = new Date(base.getFullYear(), base.getMonth() + 1, 1);
  const ym = (d) => iso(d).slice(0, 7);
  const t = iso(today());

  let cells = "";
  for (let i = 0; i < 42; i++) {
    const d = addDays(gridStart, i);
    const ds = iso(d);
    const entries = (byDate[ds] || []).sort((a, b) => plan.slots.indexOf(a.slot) - plan.slots.indexOf(b.slot));
    cells += `<div class="cell ${d.getMonth() !== base.getMonth() ? "out" : ""} ${ds === t ? "today" : ""}" data-date="${ds}">
      <span class="num">${d.getDate()}</span>
      ${entries.map((e) => `<span class="meal ${e.recipe?.conflicts?.length ? "warn" : ""}" title="${esc(e.slot)}">${esc(e.recipe?.title || e.note || "")}</span>`).join("")}
    </div>`;
  }
  view.innerHTML = `
    <div class="row spread" style="margin-bottom:.75rem">
      <h1>${base.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h1>
      <div class="row"><a class="btn" href="#/calendar/${ym(prev)}">‹</a><a class="btn" href="#/calendar">Today</a><a class="btn" href="#/calendar/${ym(next)}">›</a></div>
    </div>
    <div class="cal">${names.map((n) => `<div class="head">${n}</div>`).join("")}${cells}</div>
    <div id="day-detail" style="margin-top:1rem"></div>`;

  const showDay = (ds) => {
    const entries = Object.fromEntries((byDate[ds] || []).map((e) => [e.slot, e]));
    const d = parseISO(ds);
    const el = $("#day-detail");
    el.innerHTML = `<h2>${relDay(d)} · ${fmtDate(d)}</h2><div class="slots">${plan.slots.map((s) => slotHTML(ds, s, entries[s])).join("")}</div>`;
    wireSlots(el, () => viewCalendar(monthParam).then(() => showDay(ds)));
  };
  $$(".cal .cell").forEach((c) => (c.onclick = () => showDay(c.dataset.date)));
}

async function viewRecipes() {
  const saved = store.get("recipes-filter", { q: "", sort: "title", hide: false });
  view.innerHTML = `
    <div class="row spread" style="margin-bottom:1rem">
      <h1>Recipes</h1>
      <div class="row"><a class="btn" href="#/find">Find new</a><a class="btn primary" href="#/edit/new">+ Add your own</a></div>
    </div>
    <div class="row" style="margin-bottom:1rem">
      <input type="search" class="grow" id="q" placeholder="Search by name, ingredient, cuisine…" value="${esc(saved.q)}">
      <select id="sort"><option value="title">A–Z</option><option value="rating">Top rated</option><option value="recent">Newest</option></select>
      <label class="row small"><input type="checkbox" id="hide" ${saved.hide ? "checked" : ""}> Hide dislikes</label>
    </div>
    <div class="grid" id="list"></div>`;
  $("#sort").value = saved.sort;
  const load = async () => {
    const f = { q: $("#q").value, sort: $("#sort").value, hide: $("#hide").checked };
    store.set("recipes-filter", f);
    const items = await api(`/api/recipes?q=${encodeURIComponent(f.q)}&sort=${f.sort}&hide_conflicts=${f.hide}`);
    $("#list").innerHTML = items.length
      ? items.map(recipeCard).join("")
      : `<div class="empty-state" style="grid-column:1/-1">No recipes ${f.q ? "match that search" : "yet"}. <a href="#/find">Find some</a> or <a href="#/edit/new">add your own</a>.</div>`;
  };
  let t;
  $("#q").oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  $("#sort").onchange = load;
  $("#hide").onchange = load;
  await load();
}

async function viewFind() {
  const sources = state.config.sources;
  const canSearch = sources.includes("themealdb");
  const canUrl = sources.includes("url");
  view.innerHTML = `
    <h1>Find new recipes</h1>
    ${canUrl ? `<section class="card" style="margin-bottom:1rem"><div class="body stack">
      <h2>Import from a website</h2>
      <p class="muted small" style="margin:0">Paste a link to a recipe from almost any recipe site. Ingredients and steps are pulled in automatically.</p>
      <form class="row" id="url-form"><input type="url" class="grow" id="url" placeholder="https://…" required><button class="primary">Import</button></form>
    </div></section>` : ""}
    ${canSearch ? `<section class="card"><div class="body stack">
      <div class="row spread"><h2>Search TheMealDB</h2><button id="random">🎲 Surprise me</button></div>
      <form class="row" id="search-form"><input type="search" class="grow" id="sq" placeholder="e.g. chicken, pasta, curry" required><button class="primary">Search</button></form>
      <div class="grid" id="results"></div>
    </div></section>` : ""}
    ${!canSearch && !canUrl ? `<div class="empty-state">No sources are enabled. Set MEALPLANNER_SOURCES.</div>` : ""}`;

  if (canUrl) $("#url-form").onsubmit = (e) => {
    e.preventDefault();
    const btn = $("#url-form button");
    btn.disabled = true; btn.textContent = "Importing…";
    guard(async () => {
      const res = await api("/api/sources/import", { method: "POST", body: { url: $("#url").value } });
      toast(res.existing ? "Already in your recipes" : "Imported");
      location.hash = `#/recipe/${res.id}`;
    }).finally(() => { btn.disabled = false; btn.textContent = "Import"; });
  };

  if (canSearch) {
    const results = $("#results");
    const render = (items) => {
      results.innerHTML = items.length ? items.map((r) => `
        <article class="card recipe-card">${img(r.image_url)}<div class="body stack">
          <div class="title">${esc(r.title)}</div>
          <div class="small muted">${[r.cuisine, r.category].filter(Boolean).map(esc).join(" · ")}</div>
          ${r.library_id ? `<a class="btn" href="#/recipe/${r.library_id}">Open ✓</a>` : `<button class="primary" data-add="${esc(r.source_id)}">Add to recipes</button>`}
        </div></article>`).join("") : `<div class="empty-state" style="grid-column:1/-1">No results.</div>`;
      $$("[data-add]", results).forEach((b) => (b.onclick = () => guard(async () => {
        b.disabled = true;
        const res = await api("/api/sources/import", { method: "POST", body: { source: "themealdb", source_id: b.dataset.add } });
        b.outerHTML = `<a class="btn" href="#/recipe/${res.id}">Open ✓</a>`;
        toast("Added to your recipes");
      })));
    };
    $("#search-form").onsubmit = (e) => {
      e.preventDefault();
      results.innerHTML = `<div class="muted">Searching…</div>`;
      guard(async () => render(await api(`/api/sources/search?source=themealdb&q=${encodeURIComponent($("#sq").value)}`)))
        .then((r) => { if (r === undefined && results.textContent.includes("Searching")) results.innerHTML = ""; });
    };
    $("#random").onclick = () => guard(async () => {
      const res = await api("/api/sources/random", { method: "POST" });
      location.hash = `#/recipe/${res.id}`;
    });
  }
}

// ----- interactive recipe -----
const UNICODE_FRACTIONS = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75, "⅕": 0.2, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875 };
const QTY_RE = /^\s*(\d+\s+\d+\/\d+|\d+\/\d+|\d*\.?\d+(?:\s*[½⅓⅔¼¾⅕⅛⅜⅝⅞])?|[½⅓⅔¼¾⅕⅛⅜⅝⅞])(\s*(?:-|–|to)\s*(\d+\/\d+|\d*\.?\d+))?/;

function parseQty(s) {
  s = s.trim();
  let total = 0;
  for (const part of s.split(/\s+/)) {
    if (part.includes("/")) { const [a, b] = part.split("/").map(Number); total += b ? a / b : 0; }
    else {
      const m = part.match(/^(\d*\.?\d*)([½⅓⅔¼¾⅕⅛⅜⅝⅞]?)$/);
      if (m) total += (m[1] ? Number(m[1]) : 0) + (m[2] ? UNICODE_FRACTIONS[m[2]] : 0);
    }
  }
  return total;
}
function fmtQty(n) {
  if (n >= 10) return String(Math.round(n));
  const whole = Math.floor(n);
  const frac = n - whole;
  const nice = [[0, ""], [0.125, "⅛"], [0.25, "¼"], [1 / 3, "⅓"], [0.5, "½"], [2 / 3, "⅔"], [0.75, "¾"], [1, ""]];
  let best = nice[0];
  for (const c of nice) if (Math.abs(c[0] - frac) < Math.abs(best[0] - frac)) best = c;
  if (Math.abs(best[0] - frac) > 0.06) return String(Math.round(n * 100) / 100);
  const w = best[0] === 1 ? whole + 1 : whole;
  return `${w || ""}${best[1]}` || "0";
}
function scaleText(text, factor) {
  if (factor === 1) return esc(text);
  const m = text.match(QTY_RE);
  if (!m) return esc(text);
  const a = parseQty(m[1]);
  if (!a) return esc(text);
  let out = fmtQty(a * factor);
  if (m[3]) out += `–${fmtQty(parseQty(m[3]) * factor)}`;
  return `<strong>${esc(out)}</strong>${esc(text.slice(m[0].length))}`;
}

const TIME_RE = /(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/gi;
function stepWithTimers(text) {
  let html = "";
  let last = 0;
  for (const m of text.matchAll(TIME_RE)) {
    const n = Number(m[2] || m[1]);
    const unit = m[3].toLowerCase();
    const secs = Math.round(unit.startsWith("h") ? n * 3600 : unit.startsWith("s") ? n : n * 60);
    html += esc(text.slice(last, m.index + m[0].length));
    html += `<button class="timer-btn" data-timer="${secs}" data-label="${esc(m[0])}" title="Start timer">⏱</button>`;
    last = m.index + m[0].length;
  }
  return html + esc(text.slice(last));
}

const timers = [];
function startTimer(seconds, label) {
  let box = $(".timers");
  if (!box) { box = document.createElement("div"); box.className = "timers"; document.body.append(box); }
  const el = document.createElement("div");
  el.className = "timer";
  const end = Date.now() + seconds * 1000;
  el.innerHTML = `<span>⏱ <strong></strong></span><span class="small muted">${esc(label)}</span><button class="ghost" aria-label="Stop timer">✕</button>`;
  box.append(el);
  const timer = { el, end, done: false };
  timers.push(timer);
  $("button", el).onclick = () => { el.remove(); timers.splice(timers.indexOf(timer), 1); };
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  tickTimers();
}
function tickTimers() {
  for (const t of timers) {
    const left = Math.max(0, Math.round((t.end - Date.now()) / 1000));
    $("strong", t.el).textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    if (left === 0 && !t.done) {
      t.done = true;
      t.el.classList.add("done");
      beep();
      try { if (Notification.permission === "granted") new Notification("Timer done", { body: $(".small", t.el).textContent }); } catch { /* ignore */ }
    }
  }
}
setInterval(tickTimers, 1000);
function beep() {
  try {
    const ctx = new AudioContext();
    [0, 0.4, 0.8].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination); o.frequency.value = 880;
      g.gain.setValueAtTime(0.2, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.3);
    });
  } catch { /* no audio */ }
}

let wakeLock = null;
async function setWakeLock(on) {
  try {
    if (on && "wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* unsupported */ }
}

async function viewRecipe(id) {
  const r = await api(`/api/recipes/${id}`);
  const progressKey = `progress-${id}`;
  const progress = store.get(progressKey, { ing: [], steps: [], servings: null });
  const baseServings = r.servings || null;
  let servings = progress.servings || baseServings || 1;
  const me = state.users.find((u) => u.id === state.userId);
  const myRating = r.rating.ratings.find((x) => x.user_id === state.userId);
  const myConflict = r.conflicts.filter((c) => c.user_id === state.userId);
  const allDisliked = new Set(r.conflicts.flatMap((c) => c.ingredients || []).map((s) => s.toLowerCase()));
  const prefs = me ? await api(`/api/users/${me.id}/preferences`) : { disliked_recipes: [] };
  const iDislike = prefs.disliked_recipes.some((x) => x.id === r.id);

  const ingMatches = (text) => [...allDisliked].some((term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(text));

  view.innerHTML = `
    <div class="recipe-hero">
      ${r.image_url ? `<img src="${esc(r.image_url)}" alt="">` : `<div class="noimg card" style="aspect-ratio:4/3">🍽️</div>`}
      <div class="stack">
        <h1>${esc(r.title)}</h1>
        <div class="row small muted">
          ${[r.cuisine, r.category].filter(Boolean).map(esc).join(" · ")}
          ${r.total_minutes ? `· ⏱ ${r.total_minutes} min` : ""}
          ${r.source_url ? `· <a href="${esc(r.source_url)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ""}
        </div>
        ${r.description ? `<p class="muted" style="margin:0">${esc(r.description)}</p>` : ""}
        ${r.conflicts.length ? `<div class="chips">${conflictChips(r.conflicts)}</div>` : ""}
        ${r.tags?.length ? `<div class="chips">${r.tags.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}</div>` : ""}

        <div class="card"><div class="body stack">
          <div class="row spread">
            <strong>Ratings</strong>
            ${r.rating.average != null ? `<span>${stars(r.rating.average)} <span class="small muted">${r.rating.average} avg</span></span>` : `<span class="small muted">Not rated yet</span>`}
          </div>
          ${r.rating.ratings.filter((x) => x.user_id !== state.userId).map((x) => `<div class="small">${esc(x.user)}: ${stars(x.stars)} ${x.comment ? `<span class="muted">“${esc(x.comment)}”</span>` : ""}</div>`).join("")}
          ${me ? `<div class="row"><span class="small">${esc(me.name)}:</span>
            <span class="rate" id="rate">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}" class="${myRating && n <= myRating.stars ? "on" : ""}" aria-label="${n} stars">★</button>`).join("")}</span>
            <input class="grow small" id="rate-comment" placeholder="Note (optional)" value="${esc(myRating?.comment || "")}"></div>` : `<div class="small muted">Choose who you are (top right) to rate.</div>`}
        </div></div>

        <div class="row">
          <button class="primary" id="plan-it">📅 Plan it</button>
          <button id="cook">👩‍🍳 Cook mode</button>
          ${me ? `<button id="dislike" class="${iDislike ? "danger" : ""}">${iDislike ? "👎 You dislike this" : "👎 Not for me"}</button>` : ""}
          <a class="btn" href="#/edit/${r.id}">Edit</a>
        </div>
        ${myConflict.length && !iDislike ? `<div class="notice small">Contains something you don't like: ${esc(myConflict.flatMap((c) => c.ingredients || []).join(", "))}</div>` : ""}
      </div>
    </div>

    <div class="cols" id="cols">
      <section class="card"><div class="body">
        <div class="row spread" style="margin-bottom:.5rem">
          <h2 style="margin:0">Ingredients</h2>
          <span class="servings" title="Scale servings">
            <button id="srv-dn" aria-label="Fewer">−</button>
            <span><strong id="srv">${servings}</strong> ${baseServings ? "servings" : "×"}</span>
            <button id="srv-up" aria-label="More">+</button>
          </span>
        </div>
        <ul class="checklist" id="ings"></ul>
      </div></section>
      <section class="card"><div class="body">
        <div class="row spread" style="margin-bottom:.5rem"><h2 style="margin:0">Method</h2><button class="ghost small" id="reset">Reset progress</button></div>
        <ol class="checklist steps" id="steps">
          ${r.steps.map((s, i) => `<li data-i="${i}"><input type="checkbox" aria-label="Step ${i + 1} done"><span class="n">${i + 1}</span><span class="txt">${stepWithTimers(s)}</span></li>`).join("") || `<li class="muted">No steps saved. ${r.source_url ? `See the <a href="${esc(r.source_url)}" target="_blank" rel="noopener">original recipe</a>.` : ""}</li>`}
        </ol>
      </div></section>
    </div>`;

  const renderIngredients = () => {
    const factor = baseServings ? servings / baseServings : servings;
    $("#srv").textContent = servings;
    $("#ings").innerHTML = r.ingredients.map((ing, i) => `
      <li data-i="${i}" class="${progress.ing.includes(i) ? "done" : ""} ${ingMatches(ing.text) ? "conflict" : ""}">
        <input type="checkbox" ${progress.ing.includes(i) ? "checked" : ""} aria-label="Have it">
        <span class="txt">${scaleText(ing.text, factor)}</span></li>`).join("") || `<li class="muted">No ingredients saved.</li>`;
    $$("#ings li[data-i]").forEach((li) => {
      li.onclick = (e) => {
        const i = Number(li.dataset.i);
        const cb = $("input", li);
        if (e.target !== cb) cb.checked = !cb.checked;
        progress.ing = cb.checked ? [...new Set([...progress.ing, i])] : progress.ing.filter((x) => x !== i);
        li.classList.toggle("done", cb.checked);
        store.set(progressKey, progress);
      };
    });
  };
  const renderSteps = () => {
    const firstOpen = r.steps.findIndex((_, i) => !progress.steps.includes(i));
    $$("#steps li[data-i]").forEach((li) => {
      const i = Number(li.dataset.i);
      const done = progress.steps.includes(i);
      $("input", li).checked = done;
      li.classList.toggle("done", done);
      li.classList.toggle("current", i === firstOpen);
    });
  };
  $$("#steps li[data-i]").forEach((li) => {
    li.onclick = (e) => {
      if (e.target.closest("[data-timer]") || e.target.closest("a")) return;
      const i = Number(li.dataset.i);
      progress.steps = progress.steps.includes(i) ? progress.steps.filter((x) => x !== i) : [...progress.steps, i];
      store.set(progressKey, progress);
      renderSteps();
    };
  });
  $$("[data-timer]").forEach((b) => (b.onclick = () => startTimer(Number(b.dataset.timer), `${r.title}: ${b.dataset.label}`)));
  renderIngredients();
  renderSteps();

  $("#srv-up").onclick = () => { servings += 1; progress.servings = servings; store.set(progressKey, progress); renderIngredients(); };
  $("#srv-dn").onclick = () => { if (servings > 1) { servings -= 1; progress.servings = servings; store.set(progressKey, progress); renderIngredients(); } };
  $("#reset").onclick = () => { progress.ing = []; progress.steps = []; progress.servings = null; servings = baseServings || 1; store.set(progressKey, progress); renderIngredients(); renderSteps(); };

  $("#cook").onclick = async () => {
    const on = !document.body.classList.contains("cook-mode");
    document.body.classList.toggle("cook-mode", on);
    $("#cook").textContent = on ? "✓ Cook mode on" : "👩‍🍳 Cook mode";
    await setWakeLock(on);
    if (on) toast("Screen will stay awake while cooking");
  };

  $("#plan-it").onclick = () => planItModal(r);

  if (me) {
    const saveRating = (n) => guard(async () => {
      await api(`/api/recipes/${r.id}/ratings`, { method: "PUT", body: { user_id: me.id, stars: n, comment: $("#rate-comment").value || null } });
      toast("Rating saved");
      viewRecipe(id);
    });
    $$("#rate button").forEach((b) => (b.onclick = () => saveRating(Number(b.dataset.n))));
    $("#rate-comment").onchange = () => { const on = $$("#rate button.on").length; if (on) saveRating(on); };
    $("#dislike").onclick = () => guard(async () => {
      await api(`/api/users/${me.id}/disliked-recipes/${r.id}`, { method: iDislike ? "DELETE" : "PUT" });
      toast(iDislike ? "Removed from your dislikes" : "Got it, it won't be suggested");
      viewRecipe(id);
    });
  }
}

function planItModal(r) {
  const slots = state.config.meal_slots;
  const body = openModal(`
    <div class="row spread"><h2>Plan ${esc(r.title)}</h2><button class="ghost" data-close aria-label="Close">✕</button></div>
    <form class="stack" id="plan-form">
      <label class="stack"><span class="small muted">Date</span><input type="date" id="plan-date" value="${iso(today())}" required></label>
      ${slots.length > 1 ? `<label class="stack"><span class="small muted">Meal</span><select id="plan-slot">${slots.map((s) => `<option ${s === slots[slots.length - 1] ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>` : ""}
      <div class="row"><button class="primary">Plan it</button></div>
    </form>`);
  $("[data-close]", body).onclick = closeModal;
  $("#plan-form", body).onsubmit = (e) => {
    e.preventDefault();
    guard(async () => {
      await api("/api/plan", { method: "PUT", body: { date: $("#plan-date", body).value, slot: $("#plan-slot", body)?.value || slots[slots.length - 1], recipe_id: r.id, user_id: state.userId } });
      closeModal();
      toast("Added to the plan");
    });
  };
}

async function viewEdit(id) {
  const r = id === "new" ? { title: "", ingredients: [], steps: [], tags: [] } : await api(`/api/recipes/${id}`);
  view.innerHTML = `
    <h1>${id === "new" ? "Add a recipe" : `Edit ${esc(r.title)}`}</h1>
    <form class="card" id="edit"><div class="body stack">
      <label class="stack"><span class="small muted">Title</span><input name="title" required value="${esc(r.title)}"></label>
      <div class="row">
        <label class="stack grow"><span class="small muted">Servings</span><input name="servings" type="number" min="1" value="${esc(r.servings ?? "")}"></label>
        <label class="stack grow"><span class="small muted">Total minutes</span><input name="total_minutes" type="number" min="1" value="${esc(r.total_minutes ?? "")}"></label>
      </div>
      <div class="row">
        <label class="stack grow"><span class="small muted">Cuisine</span><input name="cuisine" value="${esc(r.cuisine ?? "")}"></label>
        <label class="stack grow"><span class="small muted">Category</span><input name="category" value="${esc(r.category ?? "")}"></label>
      </div>
      <label class="stack"><span class="small muted">Image URL</span><input name="image_url" type="url" value="${esc(r.image_url ?? "")}"></label>
      <label class="stack"><span class="small muted">Source URL</span><input name="source_url" type="url" value="${esc(r.source_url ?? "")}"></label>
      <label class="stack"><span class="small muted">Tags (comma separated)</span><input name="tags" value="${esc((r.tags || []).join(", "))}"></label>
      <label class="stack"><span class="small muted">Ingredients, one per line (start with the amount so it can be scaled, e.g. "200g rice")</span>
        <textarea name="ingredients" rows="8">${esc(r.ingredients.map((i) => i.text).join("\n"))}</textarea></label>
      <label class="stack"><span class="small muted">Steps, one per line</span>
        <textarea name="steps" rows="10">${esc(r.steps.join("\n"))}</textarea></label>
      <div class="row spread">
        <div class="row"><button class="primary">Save</button><a class="btn" href="${id === "new" ? "#/recipes" : `#/recipe/${id}`}">Cancel</a></div>
        ${id !== "new" ? `<button type="button" class="danger" id="del">Delete recipe</button>` : ""}
      </div>
    </div></form>`;
  $("#edit").onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const lines = (k) => String(f.get(k) || "").split("\n").map((s) => s.trim()).filter(Boolean);
    const payload = {
      title: f.get("title"),
      servings: Number(f.get("servings")) || null,
      total_minutes: Number(f.get("total_minutes")) || null,
      cuisine: f.get("cuisine") || null,
      category: f.get("category") || null,
      image_url: f.get("image_url") || null,
      source_url: f.get("source_url") || null,
      description: r.description || null,
      tags: String(f.get("tags") || "").split(",").map((s) => s.trim()).filter(Boolean),
      ingredients: lines("ingredients").map((text) => ({ text, name: r.ingredients.find((i) => i.text === text)?.name || null })),
      steps: lines("steps"),
    };
    guard(async () => {
      const res = await api(id === "new" ? "/api/recipes" : `/api/recipes/${id}`, { method: id === "new" ? "POST" : "PUT", body: payload });
      toast("Saved");
      location.hash = `#/recipe/${res.id}`;
    });
  };
  const del = $("#del");
  if (del) {
    let armed = false;
    del.onclick = () => {
      if (!armed) { armed = true; del.textContent = "Tap again to delete"; setTimeout(() => { armed = false; del.textContent = "Delete recipe"; }, 3000); return; }
      guard(async () => { await api(`/api/recipes/${id}`, { method: "DELETE" }); toast("Deleted"); location.hash = "#/recipes"; });
    };
  }
}

async function viewSettings() {
  const me = state.users.find((u) => u.id === state.userId);
  const prefs = me ? await api(`/api/users/${me.id}/preferences`) : null;
  view.innerHTML = `
    <h1>Settings</h1>
    <div class="stack">
      ${me ? `<section class="card"><div class="body stack">
        <h2>${esc(me.name)}'s dislikes</h2>
        <p class="small muted" style="margin:0">Recipes containing these are flagged and never suggested.</p>
        <form class="row" id="ing-form"><input class="grow" id="ing" placeholder="e.g. mushroom, coriander, olives" required><button class="primary">Add</button></form>
        <div class="chips" id="ing-list">${prefs.disliked_ingredients.map((i) => `<span class="chip warn">${esc(i)}<button data-rm-ing="${esc(i)}" aria-label="Remove ${esc(i)}">✕</button></span>`).join("") || `<span class="small muted">No disliked ingredients.</span>`}</div>
        <h3 style="margin-top:1rem">Disliked recipes</h3>
        <div class="chips">${prefs.disliked_recipes.map((r) => `<span class="chip"><a href="#/recipe/${r.id}">${esc(r.title)}</a><button data-rm-rec="${r.id}" aria-label="Remove">✕</button></span>`).join("") || `<span class="small muted">None.</span>`}</div>
      </div></section>` : `<div class="notice">Choose who you are in the top right to set your dislikes.</div>`}

      <section class="card"><div class="body stack">
        <h2>People</h2>
        <p class="small muted" style="margin:0">Everyone shares the same meal plan. Each person has their own ratings and dislikes.</p>
        <div class="chips">${state.users.map((u) => `<span class="chip">${esc(u.name)}<button data-rm-user="${u.id}" aria-label="Remove ${esc(u.name)}">✕</button></span>`).join("")}</div>
        <form class="row" id="user-form"><input class="grow" id="uname" placeholder="Name" maxlength="40" required><button>Add person</button></form>
      </div></section>
    </div>`;

  if (me) {
    $("#ing-form").onsubmit = (e) => {
      e.preventDefault();
      const items = $("#ing").value.split(",").map((s) => s.trim()).filter(Boolean);
      guard(async () => {
        for (const ingredient of items) await api(`/api/users/${me.id}/disliked-ingredients`, { method: "POST", body: { ingredient } });
        viewSettings();
      });
    };
    $$("[data-rm-ing]").forEach((b) => (b.onclick = () => guard(async () => { await api(`/api/users/${me.id}/disliked-ingredients/${encodeURIComponent(b.dataset.rmIng)}`, { method: "DELETE" }); viewSettings(); })));
    $$("[data-rm-rec]").forEach((b) => (b.onclick = () => guard(async () => { await api(`/api/users/${me.id}/disliked-recipes/${b.dataset.rmRec}`, { method: "DELETE" }); viewSettings(); })));
  }
  $("#user-form").onsubmit = (e) => {
    e.preventDefault();
    guard(async () => {
      const u = await api("/api/users", { method: "POST", body: { name: $("#uname").value } });
      await loadUsers();
      if (!state.userId) setUser(u.id);
      viewSettings();
    });
  };
  $$("[data-rm-user]").forEach((b) => {
    let armed = false;
    b.onclick = () => {
      if (!armed) { armed = true; b.textContent = "Remove?"; setTimeout(() => { armed = false; b.textContent = "✕"; }, 3000); return; }
      guard(async () => {
        await api(`/api/users/${b.dataset.rmUser}`, { method: "DELETE" });
        await loadUsers();
        viewSettings();
      });
    };
  });
}

// ---------- users ----------
async function loadUsers() {
  state.users = await api("/api/users");
  const saved = store.get("user-id");
  state.userId = state.users.some((u) => u.id === saved) ? saved : state.users[0]?.id ?? null;
  const sel = $("#user-select");
  sel.innerHTML = state.users.length
    ? state.users.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join("")
    : `<option value="">Add a person in Settings</option>`;
  if (state.userId) sel.value = state.userId;
}
function setUser(id) {
  state.userId = id;
  store.set("user-id", id);
  $("#user-select").value = id;
}
$("#user-select").onchange = (e) => { setUser(Number(e.target.value)); route(); };

// ---------- router ----------
async function route() {
  const parts = location.hash.replace(/^#\/?/, "").split("/");
  const [page, arg] = parts;
  const tab = { "": "upcoming", calendar: "calendar", recipes: "recipes", recipe: "recipes", edit: "recipes", find: "find", settings: "settings" }[page] ?? "upcoming";
  $$("#tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  if (page !== "recipe" && document.body.classList.contains("cook-mode")) { document.body.classList.remove("cook-mode"); setWakeLock(false); }
  try {
    if (page === "calendar") await viewCalendar(arg);
    else if (page === "recipes") await viewRecipes();
    else if (page === "recipe" && arg) await viewRecipe(arg);
    else if (page === "edit" && arg) await viewEdit(arg);
    else if (page === "find") await viewFind();
    else if (page === "settings") await viewSettings();
    else await viewUpcoming();
  } catch (e) {
    view.innerHTML = `<div class="notice">${esc(e.message)}</div>`;
  }
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

async function boot() {
  state.config = await api("/api/config");
  document.title = state.config.title;
  $("#brand").textContent = state.config.title;
  await loadUsers();
  if (!state.users.length && !location.hash.startsWith("#/settings")) location.hash = "#/settings";
  await route();
}
boot().catch((e) => { view.innerHTML = `<div class="notice">Couldn't load: ${esc(e.message)}</div>`; });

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
const fmtDow = (d) => d.toLocaleDateString(undefined, { weekday: "short" });
const fmtDate = (d) => d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
function relDay(d) {
  const diff = Math.round((d - today()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tmrw";
  if (diff === -1) return "Yday";
  return fmtDow(d);
}
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  return Math.ceil(((t - new Date(Date.UTC(t.getUTCFullYear(), 0, 1))) / 86400000 + 1) / 7);
}

// ---------- small renderers ----------
const stars = (avg) => (avg == null ? "" : `<span class="stars" title="${avg} out of 5">${"★".repeat(Math.round(avg))}${"☆".repeat(5 - Math.round(avg))}</span>`);
const initials = (title) => (title || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const tintFor = (id) => `tint-${Math.abs(Number(id) || 0) % 4}`;

// Riso duotone picture; falls back to big italic initials on a coloured block.
function duo(r, cls = "") {
  const inner = r?.image_url
    ? `<img src="${esc(r.image_url)}" alt="" loading="lazy">`
    : `<div class="placeholder" aria-hidden="true">${esc(initials(r?.title))}</div>`;
  return `<div class="duo ${tintFor(r?.id)} ${cls}">${inner}</div>`;
}

function stamps(conflicts = []) {
  return conflicts.map((c) => {
    const why = c.reason === "recipe" ? "not a fan" : `no ${c.ingredients.join(", ")}`;
    return `<span class="stamp" title="${esc(c.user)}: ${esc(why)}">${esc(c.user)} · ${esc(why)}</span>`;
  }).join("");
}

function tile(r, i = 0) {
  return `<a class="tile" href="#/recipe/${r.id}" style="--i:${i}">
    ${duo(r)}
    <div class="num label"><span>No. ${String(r.id).padStart(3, "0")}</span><span>${esc(r.cuisine || r.category || "")}</span></div>
    <div class="title">${esc(r.title)}</div>
    <div class="row small" style="margin-top:.3rem">${stars(r.rating?.average)}${r.total_minutes ? `<span class="label muted">${r.total_minutes} min</span>` : ""}</div>
    ${r.conflicts?.length ? `<div class="stamps">${stamps(r.conflicts)}</div>` : ""}
  </a>`;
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
  const d = parseISO(dateStr);
  const body = openModal(`
    <div class="modal-head">
      <div><span class="label kicker">${esc(slot)} · ${esc(d.toLocaleDateString(undefined, { weekday: "long" }))} ${fmtDate(d)}</span>
      <h2>What are we having?</h2></div>
      <button class="ghost" data-close aria-label="Close">Close</button>
    </div>
    <div class="row">
      <input type="search" class="grow" placeholder="Search your recipes…" id="pick-q" autocomplete="off">
      <button id="pick-suggest" class="primary">Surprise us</button>
    </div>
    <div id="suggest-box"></div>
    <div class="row spread" style="margin-top:.8rem">
      <label class="check small"><input type="checkbox" id="pick-hide" checked> Hide anything someone dislikes</label>
    </div>
    <div class="pick-list" id="pick-list"><div class="muted label" style="padding:1rem 0">Loading…</div></div>
    <div class="row" style="margin-top:1rem"><input class="grow" id="pick-note" placeholder="…or just a note: eating out, leftovers"><button id="pick-note-save">Save note</button></div>`);
  $("[data-close]", body).onclick = closeModal;

  const choose = async (recipeId, note = null) => {
    await guard(async () => {
      await api("/api/plan", { method: "PUT", body: { date: dateStr, slot, recipe_id: recipeId, note, user_id: state.userId } });
      closeModal();
      toast(recipeId ? "On the menu" : "Noted");
      onDone?.();
    });
  };

  const load = async () => {
    const q = $("#pick-q", body).value;
    const hide = $("#pick-hide", body).checked;
    const items = await api(`/api/recipes?q=${encodeURIComponent(q)}&hide_conflicts=${hide}&sort=rating`).catch(() => []);
    const list = $("#pick-list", body);
    if (!items.length) {
      list.innerHTML = `<div class="empty-state" style="border:0">Nothing here yet. <a href="#/find" data-close>Find some recipes</a>.</div>`;
      $$("[data-close]", list).forEach((a) => (a.onclick = closeModal));
      return;
    }
    list.innerHTML = items.map((r) => `
      <button class="pick-item" data-id="${r.id}">${duo(r)}
        <span class="grow"><span class="t">${esc(r.title)}</span>
        <span class="row small">${stars(r.rating?.average)}<span class="label muted">${esc(r.cuisine || "")}</span></span>
        ${r.conflicts.length ? `<span class="stamps" style="margin-top:.3rem">${stamps(r.conflicts)}</span>` : ""}</span>
      </button>`).join("");
    $$(".pick-item", list).forEach((b) => (b.onclick = () => choose(Number(b.dataset.id))));
  };

  const suggest = () => guard(async () => {
    const r = await api("/api/plan/suggest", { method: "POST", body: { date: dateStr } });
    const box = $("#suggest-box", body);
    box.innerHTML = `<div class="suggestion"><div><span class="label">How about</span><div class="t">${esc(r.title)}</div></div>
      <div class="row"><button class="primary" data-yes>Plan it</button><button data-no>Another</button></div></div>`;
    $("[data-yes]", box).onclick = () => choose(r.id);
    $("[data-no]", box).onclick = suggest;
  });

  let t;
  $("#pick-q", body).oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  $("#pick-hide", body).onchange = load;
  $("#pick-note-save", body).onclick = () => {
    const note = $("#pick-note", body).value.trim();
    if (note) choose(null, note);
  };
  $("#pick-suggest", body).onclick = suggest;
  load();
}

// ---------- menu board rows ----------
function courseHTML(dateStr, slot, entry, showSlot) {
  const r = entry?.recipe;
  const label = showSlot ? `<span class="label slot-label">${esc(slot)}</span>` : "";
  const pick = `data-pick="${dateStr}|${esc(slot)}"`;
  if (!entry) {
    return `<div class="course">${label}
      <div class="dish empty"><span class="name">Nothing yet</span><span class="leader"></span>
        <span class="actions"><button class="link" ${pick}>Pick</button><button class="link" data-quick="${dateStr}|${esc(slot)}">Surprise</button></span></div>
    </div>`;
  }
  if (!r) {
    return `<div class="course">${label}
      <div class="dish note"><span class="name">${esc(entry.note || "")}</span><span class="leader"></span>
        <span class="actions"><button class="link" ${pick}>Change</button><button class="link" data-clear="${entry.id}">Clear</button></span></div>
    </div>`;
  }
  return `<div class="course">${label}
    <div class="dish"><a class="name" href="#/recipe/${r.id}">${esc(r.title)}</a><span class="leader"></span>
      <span class="price">${r.total_minutes ? `${r.total_minutes} MIN` : esc((r.cuisine || "").toUpperCase())}</span></div>
    <div class="actions">${stars(r.rating?.average)}${entry.note ? `<span class="serif muted" style="font-style:italic">${esc(entry.note)}</span>` : ""}
      <button class="link" ${pick}>Swap</button><button class="link" data-clear="${entry.id}">Clear</button></div>
    ${r.conflicts?.length ? `<div class="stamps">${stamps(r.conflicts)}</div>` : ""}
  </div>`;
}

function wireCourses(root, refresh) {
  $$("[data-pick]", root).forEach((b) => (b.onclick = () => { const [d, s] = b.dataset.pick.split("|"); pickRecipe(d, s, refresh); }));
  $$("[data-clear]", root).forEach((b) => (b.onclick = () => guard(async () => { await api(`/api/plan/${b.dataset.clear}`, { method: "DELETE" }); refresh(); })));
  $$("[data-quick]", root).forEach((b) => (b.onclick = () => guard(async () => {
    const [d, s] = b.dataset.quick.split("|");
    const r = await api("/api/plan/suggest", { method: "POST", body: { date: d } });
    await api("/api/plan", { method: "PUT", body: { date: d, slot: s, recipe_id: r.id, user_id: state.userId } });
    toast(`${r.title}: on the menu`);
    refresh();
  })));
}

// ---------- views ----------
async function viewUpcoming() {
  const start = today();
  const days = state.config.days_ahead;
  const plan = await api(`/api/plan?start=${iso(start)}&end=${iso(addDays(start, days - 1))}`);
  const byKey = Object.fromEntries(plan.entries.map((e) => [`${e.date}|${e.slot}`, e]));
  const mainSlot = plan.slots[plan.slots.length - 1];
  const tonight = byKey[`${iso(start)}|${mainSlot}`];
  const tr = tonight?.recipe;
  const multi = plan.slots.length > 1;

  const hero = tr
    ? `<section class="tonight">
        <div>
          <span class="stamp-word display">${multi ? esc(mainSlot) : "Tonight"}</span>
          <h1><a href="#/recipe/${tr.id}">${esc(tr.title)}</a></h1>
          <div class="row meta">
            ${tr.total_minutes ? `<span class="label">${tr.total_minutes} min</span>` : ""}
            ${tr.cuisine ? `<span class="label muted">${esc(tr.cuisine)}</span>` : ""}
            ${stars(tr.rating?.average)}
          </div>
          ${tr.conflicts?.length ? `<div class="stamps" style="margin-top:.8rem">${stamps(tr.conflicts)}</div>` : ""}
          <div class="row" style="margin-top:1.4rem"><a class="btn primary" href="#/recipe/${tr.id}">Start cooking →</a><button data-pick="${iso(start)}|${esc(mainSlot)}">Swap</button></div>
        </div>
        <div class="art">${duo(tr)}</div>
      </section>`
    : `<section class="tonight empty">
        <div>
          <span class="stamp-word display">Tonight</span>
          <h1>${tonight?.note ? esc(tonight.note) : "Nothing on the menu yet."}</h1>
          <div class="row" style="margin-top:1.4rem">
            <button class="primary" data-quick="${iso(start)}|${esc(mainSlot)}">Surprise us</button>
            <button data-pick="${iso(start)}|${esc(mainSlot)}">Pick something</button>
          </div>
        </div>
      </section>`;

  const rows = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(start, i);
    const ds = iso(d);
    const wk = d.getDay() === 0 || d.getDay() === 6;
    rows.push(`<li class="menu-day ${i === 0 ? "today" : ""} ${wk ? "weekend" : ""}" style="--i:${i}">
      <div class="day"><span class="dow display">${relDay(d)}</span><span class="date label">${fmtDate(d)}</span></div>
      <div class="courses">${plan.slots.map((s) => courseHTML(ds, s, byKey[`${ds}|${s}`], multi)).join("")}</div>
    </li>`);
  }
  const empty = plan.slots.length * days - plan.entries.length;
  view.innerHTML = `
    ${hero}
    <div class="section-rule"><span class="label">The menu · next ${days} days</span></div>
    <div class="row spread" style="margin-bottom:.25rem">
      <span class="serif muted" style="font-size:1.25rem;font-style:italic">${empty ? `${empty} open ${empty === 1 ? "night" : "nights"} to fill` : "Every night is sorted."}</span>
      ${empty > 0 ? `<button id="fill">Fill the gaps</button>` : ""}
    </div>
    <ol class="menu">${rows.join("")}</ol>`;
  wireCourses(view, viewUpcoming);
  const fill = $("#fill");
  if (fill) fill.onclick = () => guard(async () => {
    fill.disabled = true;
    const res = await api("/api/plan/fill", { method: "POST", body: { start: iso(start), days, user_id: state.userId } });
    toast(res.message || `Filled ${res.filled.length} ${res.filled.length === 1 ? "night" : "nights"}`);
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
  // Drop a trailing week that's entirely next month.
  const weeks = addDays(gridStart, 35).getMonth() !== base.getMonth() ? 5 : 6;

  let cells = "";
  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(gridStart, i);
    const ds = iso(d);
    const entries = (byDate[ds] || []).sort((a, b) => plan.slots.indexOf(a.slot) - plan.slots.indexOf(b.slot));
    cells += `<button type="button" class="cell ${d.getMonth() !== base.getMonth() ? "out" : ""} ${ds === t ? "today" : ""}" data-date="${ds}" aria-label="${d.toDateString()}">
      <span class="num">${d.getDate()}</span>
      ${entries.map((e) => `<span class="meal ${e.recipe ? "" : "note"} ${e.recipe?.conflicts?.length ? "warn" : ""}">${esc(e.recipe?.title || e.note || "")}</span>`).join("")}
    </button>`;
  }
  view.innerHTML = `
    <div class="page-head">
      <div><span class="label kicker">${base.getFullYear()}</span><h1 class="display">${base.toLocaleDateString(undefined, { month: "long" })}</h1></div>
      <div class="row"><a class="btn" href="#/calendar/${ym(prev)}" aria-label="Previous month">←</a><a class="btn" href="#/calendar">Now</a><a class="btn" href="#/calendar/${ym(next)}" aria-label="Next month">→</a></div>
    </div>
    <div class="cal">${names.map((n) => `<div class="head label">${n}</div>`).join("")}${cells}</div>
    <div id="day-detail" class="day-detail"></div>`;

  const showDay = (ds) => {
    $$(".cal .cell").forEach((c) => c.classList.toggle("selected", c.dataset.date === ds));
    const entries = Object.fromEntries((byDate[ds] || []).map((e) => [e.slot, e]));
    const d = parseISO(ds);
    const el = $("#day-detail");
    el.innerHTML = `<ol class="menu"><li class="menu-day ${ds === t ? "today" : ""}">
      <div class="day"><span class="dow display">${relDay(d)}</span><span class="date label">${fmtDate(d)}</span></div>
      <div class="courses">${plan.slots.map((s) => courseHTML(ds, s, entries[s], plan.slots.length > 1)).join("")}</div></li></ol>`;
    wireCourses(el, () => viewCalendar(monthParam).then(() => showDay(ds)));
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  $$(".cal .cell").forEach((c) => (c.onclick = () => showDay(c.dataset.date)));
}

async function viewRecipes() {
  const saved = store.get("recipes-filter", { q: "", sort: "title", hide: false });
  view.innerHTML = `
    <div class="page-head">
      <div><span class="label kicker" id="count">The collection</span><h1 class="display">Recipes</h1></div>
      <div class="row"><a class="btn" href="#/find">Find new</a><a class="btn primary" href="#/edit/new">Write your own</a></div>
    </div>
    <div class="toolbar">
      <input type="search" class="grow" id="q" placeholder="Search by name, ingredient, cuisine…" value="${esc(saved.q)}">
      <select id="sort" aria-label="Sort"><option value="title">A to Z</option><option value="rating">Best rated</option><option value="recent">Newest</option></select>
      <label class="check small"><input type="checkbox" id="hide" ${saved.hide ? "checked" : ""}> Hide dislikes</label>
    </div>
    <div class="grid" id="list"></div>`;
  $("#sort").value = saved.sort;
  const load = async () => {
    const f = { q: $("#q").value, sort: $("#sort").value, hide: $("#hide").checked };
    store.set("recipes-filter", f);
    const items = await api(`/api/recipes?q=${encodeURIComponent(f.q)}&sort=${f.sort}&hide_conflicts=${f.hide}`);
    $("#count").textContent = `${items.length} ${items.length === 1 ? "recipe" : "recipes"}`;
    $("#list").innerHTML = items.length
      ? items.map(tile).join("")
      : `<div class="empty-state">${f.q ? "Nothing matches that." : "The cupboard is bare."} <a href="#/find">Find some recipes</a> or <a href="#/edit/new">write your own</a>.</div>`;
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
    <div class="page-head"><div><span class="label kicker">Stock the shelves</span><h1 class="display">Find recipes</h1></div></div>
    <div class="two-col">
    ${canUrl ? `<section class="panel stack">
      <span class="label kicker">01 · From any website</span>
      <h2>Paste a link</h2>
      <p class="serif" style="font-size:1.2rem">Seen something good? Drop the link in and the ingredients and method come with it.</p>
      <form class="row" id="url-form"><input type="url" class="grow" id="url" placeholder="https://…" required><button class="primary">Import</button></form>
    </section>` : ""}
    ${canSearch ? `<section class="panel stack">
      <span class="label kicker">02 · From TheMealDB</span>
      <h2>Search the archive</h2>
      <form class="row" id="search-form"><input type="search" class="grow" id="sq" placeholder="chicken, pasta, curry…" required><button class="primary">Search</button></form>
      <button id="random">Feeling lucky</button>
    </section>` : ""}
    </div>
    ${canSearch ? `<div class="grid" id="results" style="margin-top:2rem"></div>` : ""}
    ${!canSearch && !canUrl ? `<div class="empty-state">No sources are switched on. Set MEALPLANNER_SOURCES.</div>` : ""}`;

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
      results.innerHTML = items.length ? items.map((r, i) => `
        <div class="tile" style="--i:${i}">${duo({ ...r, id: i })}
          <div class="num label"><span>${esc(r.cuisine || "")}</span><span>${esc(r.category || "")}</span></div>
          <div class="title">${esc(r.title)}</div>
          <div class="add">${r.library_id ? `<a class="btn" href="#/recipe/${r.library_id}">In your recipes →</a>` : `<button class="primary" data-add="${esc(r.source_id)}">Add to recipes</button>`}</div>
        </div>`).join("") : `<div class="empty-state">No luck. Try another word.</div>`;
      $$("[data-add]", results).forEach((b) => (b.onclick = () => guard(async () => {
        b.disabled = true;
        const res = await api("/api/sources/import", { method: "POST", body: { source: "themealdb", source_id: b.dataset.add } });
        b.outerHTML = `<a class="btn" href="#/recipe/${res.id}">In your recipes →</a>`;
        toast("Added to your recipes");
      })));
    };
    $("#search-form").onsubmit = (e) => {
      e.preventDefault();
      results.innerHTML = `<div class="label muted">Searching…</div>`;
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
  const nice = [[0, ""], [0.125, "⅛"], [0.25, "¼"], [1 / 3, "⅓"], [0.375, "⅜"], [0.5, "½"], [0.625, "⅝"], [2 / 3, "⅔"], [0.75, "¾"], [0.875, "⅞"], [1, ""]];
  let best = nice[0];
  for (const c of nice) if (Math.abs(c[0] - frac) < Math.abs(best[0] - frac)) best = c;
  if (Math.abs(best[0] - frac) > 0.06) return String(Math.round(n * 100) / 100);
  const w = best[0] === 1 ? whole + 1 : whole;
  return `${w || ""}${best[1]}` || "0";
}
// Highlights the quantity, scaled if needed.
function scaleText(text, factor) {
  const m = text.match(QTY_RE);
  if (!m) return esc(text);
  const a = parseQty(m[1]);
  if (!a) return esc(text);
  let out = factor === 1 ? m[0].trim() : fmtQty(a * factor);
  if (factor !== 1 && m[3]) out += `–${fmtQty(parseQty(m[3]) * factor)}`;
  const rest = text.slice(m[0].length);
  return `<span class="qty">${esc(out)}</span>${esc(rest)}`;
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
    html += `<button class="timer-btn" data-timer="${secs}" data-label="${esc(m[0])}" title="Start a ${esc(m[0])} timer">Timer</button>`;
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
  el.innerHTML = `<strong></strong><span class="small">${esc(label)}</span><button aria-label="Stop timer">✕</button>`;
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
    const h = Math.floor(left / 3600);
    const mm = Math.floor((left % 3600) / 60);
    $("strong", t.el).textContent = `${h ? `${h}:${String(mm).padStart(2, "0")}` : mm}:${String(left % 60).padStart(2, "0")}`;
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
  let host = "";
  try { host = r.source_url ? new URL(r.source_url).hostname.replace(/^www\./, "") : ""; } catch { /* ignore */ }

  const facts = [
    r.total_minutes && `<div><span class="label muted">Time</span><b>${r.total_minutes} min</b></div>`,
    baseServings && `<div><span class="label muted">Serves</span><b>${baseServings}</b></div>`,
    r.cuisine && `<div><span class="label muted">Cuisine</span><b>${esc(r.cuisine)}</b></div>`,
    r.category && `<div><span class="label muted">Course</span><b>${esc(r.category)}</b></div>`,
    `<div><span class="label muted">Steps</span><b>${r.steps.length}</b></div>`,
  ].filter(Boolean).join("");

  view.innerHTML = `
    <article>
    <header class="recipe-head">
      <div>
        <span class="label kicker">No. ${String(r.id).padStart(3, "0")}${host ? ` · <a href="${esc(r.source_url)}" target="_blank" rel="noopener noreferrer">from ${esc(host)} ↗</a>` : ""}</span>
        <h1>${esc(r.title)}</h1>
        <div class="facts">${facts}</div>
        ${r.description ? `<p class="desc">${esc(r.description)}</p>` : ""}
        ${r.conflicts.length ? `<div class="stamps" style="margin-bottom:1rem">${stamps(r.conflicts)}</div>` : ""}
        <div class="row">
          <button class="primary" id="plan-it">Put it on the menu</button>
          <button id="cook">Cook mode</button>
          <a class="btn" href="#/edit/${r.id}">Edit</a>
        </div>
        <div class="verdict">
          ${r.rating.ratings.filter((x) => x.user_id !== state.userId).map((x) => `<span class="who-name">${esc(x.user)}</span><span>${stars(x.stars)} ${x.comment ? `<span class="serif muted" style="font-style:italic">“${esc(x.comment)}”</span>` : ""}</span>`).join("")}
          ${me ? `<span class="who-name">${esc(me.name)}</span>
            <span class="row"><span class="rate" id="rate">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}" class="${myRating && n <= myRating.stars ? "on" : ""}" aria-label="${n} stars">★</button>`).join("")}</span>
            <input class="grow small" id="rate-comment" placeholder="a note for next time" value="${esc(myRating?.comment || "")}" style="min-width:8rem">
            <button class="link ${iDislike ? "danger" : ""}" id="dislike">${iDislike ? "Not for me ✕" : "Not for me"}</button></span>` : `<span></span><span class="label muted">Pick who's cooking (top right) to rate</span>`}
        </div>
        ${myConflict.length && !iDislike ? `<div class="notice" style="margin-top:1rem">Heads up: this has ${esc(myConflict.flatMap((c) => c.ingredients || []).join(", "))}, which you don't like.</div>` : ""}
      </div>
      ${duo(r, "full")}
    </header>

    <div class="cook-grid" id="cols">
      <section class="ticket">
        <div class="ticket-head">
          <h2>Ingredients</h2>
          <span class="servings" title="Scale servings">
            <button id="srv-dn" aria-label="Fewer servings">−</button>
            <span><span id="srv">${servings}</span>${baseServings ? "" : "×"}</span>
            <button id="srv-up" aria-label="More servings">+</button>
          </span>
        </div>
        <ul class="checklist" id="ings"></ul>
        <div class="total"><span id="have">0 / ${r.ingredients.length} ready</span><span>${baseServings ? "servings" : "batch"}</span></div>
      </section>
      <section>
        <div class="method-head"><h2 class="display">Method</h2><button class="link" id="reset">Start over</button></div>
        <ol class="checklist steps" id="steps">
          ${r.steps.map((s, i) => `<li data-i="${i}"><span class="n" aria-hidden="true">${i + 1}</span><span class="txt">${stepWithTimers(s)}</span><input type="checkbox" aria-label="Step ${i + 1} done"></li>`).join("") || `<li class="serif muted" style="font-size:1.3rem;font-style:italic">No method saved. ${r.source_url ? `See the <a href="${esc(r.source_url)}" target="_blank" rel="noopener">original</a>.` : ""}</li>`}
        </ol>
      </section>
    </div>
    </article>`;

  const renderIngredients = () => {
    const factor = baseServings ? servings / baseServings : servings;
    $("#srv").textContent = servings;
    $("#ings").innerHTML = r.ingredients.map((ing, i) => `
      <li data-i="${i}" class="${progress.ing.includes(i) ? "done" : ""} ${ingMatches(ing.text) ? "conflict" : ""}">
        <input type="checkbox" ${progress.ing.includes(i) ? "checked" : ""} aria-label="Got it">
        <span class="txt">${scaleText(ing.text, factor)}</span></li>`).join("") || `<li class="muted">No ingredients saved.</li>`;
    $("#have").textContent = `${progress.ing.length} / ${r.ingredients.length} ready`;
    $$("#ings li[data-i]").forEach((li) => {
      li.onclick = (e) => {
        const i = Number(li.dataset.i);
        const cb = $("input", li);
        if (e.target !== cb) cb.checked = !cb.checked;
        progress.ing = cb.checked ? [...new Set([...progress.ing, i])] : progress.ing.filter((x) => x !== i);
        li.classList.toggle("done", cb.checked);
        $("#have").textContent = `${progress.ing.length} / ${r.ingredients.length} ready`;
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
  $$("[data-timer]").forEach((b) => (b.onclick = () => startTimer(Number(b.dataset.timer), `${r.title} · ${b.dataset.label}`)));
  renderIngredients();
  renderSteps();

  const setServings = (n) => { servings = n; progress.servings = n; store.set(progressKey, progress); renderIngredients(); };
  $("#srv-up").onclick = () => setServings(servings + 1);
  $("#srv-dn").onclick = () => { if (servings > 1) setServings(servings - 1); };
  $("#reset").onclick = () => { progress.ing = []; progress.steps = []; progress.servings = null; servings = baseServings || 1; store.set(progressKey, progress); renderIngredients(); renderSteps(); };

  $("#cook").onclick = async () => {
    const on = !document.body.classList.contains("cook-mode");
    document.body.classList.toggle("cook-mode", on);
    $("#cook").textContent = on ? "Cook mode: on" : "Cook mode";
    await setWakeLock(on);
    if (on) { toast("Screen stays awake while you cook"); $("#cols").scrollIntoView({ behavior: "smooth" }); }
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
      toast(iDislike ? "Back on the table" : "Noted. We won't suggest it");
      viewRecipe(id);
    });
  }
}

function planItModal(r) {
  const slots = state.config.meal_slots;
  const body = openModal(`
    <div class="modal-head"><div><span class="label kicker">Put on the menu</span><h2>${esc(r.title)}</h2></div><button class="ghost" data-close aria-label="Close">Close</button></div>
    <form class="stack" id="plan-form">
      <label class="field"><span>Date</span><input type="date" id="plan-date" value="${iso(today())}" required></label>
      ${slots.length > 1 ? `<label class="field"><span>Meal</span><select id="plan-slot">${slots.map((s) => `<option ${s === slots[slots.length - 1] ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>` : ""}
      <div class="row"><button class="primary">Add to menu</button></div>
    </form>`);
  $("[data-close]", body).onclick = closeModal;
  $("#plan-form", body).onsubmit = (e) => {
    e.preventDefault();
    guard(async () => {
      await api("/api/plan", { method: "PUT", body: { date: $("#plan-date", body).value, slot: $("#plan-slot", body)?.value || slots[slots.length - 1], recipe_id: r.id, user_id: state.userId } });
      closeModal();
      toast("On the menu");
    });
  };
}

async function viewEdit(id) {
  const r = id === "new" ? { title: "", ingredients: [], steps: [], tags: [] } : await api(`/api/recipes/${id}`);
  view.innerHTML = `
    <div class="page-head"><div><span class="label kicker">${id === "new" ? "A new one" : `Editing No. ${String(r.id).padStart(3, "0")}`}</span>
      <h1 class="display">${id === "new" ? "Write a recipe" : "Edit recipe"}</h1></div></div>
    <form id="edit" class="two-col">
      <div class="panel stack">
        <label class="field"><span>Title</span><input name="title" required value="${esc(r.title)}" style="font-family:var(--f-serif);font-size:1.6rem"></label>
        <div class="row">
          <label class="field grow"><span>Serves</span><input name="servings" type="number" min="1" value="${esc(r.servings ?? "")}"></label>
          <label class="field grow"><span>Total minutes</span><input name="total_minutes" type="number" min="1" value="${esc(r.total_minutes ?? "")}"></label>
        </div>
        <div class="row">
          <label class="field grow"><span>Cuisine</span><input name="cuisine" value="${esc(r.cuisine ?? "")}"></label>
          <label class="field grow"><span>Course</span><input name="category" value="${esc(r.category ?? "")}"></label>
        </div>
        <label class="field"><span>Image URL</span><input name="image_url" type="url" value="${esc(r.image_url ?? "")}"></label>
        <label class="field"><span>Source URL</span><input name="source_url" type="url" value="${esc(r.source_url ?? "")}"></label>
        <label class="field"><span>Tags, comma separated</span><input name="tags" value="${esc((r.tags || []).join(", "))}"></label>
      </div>
      <div class="panel stack">
        <label class="field"><span>Ingredients, one per line. Start with the amount so it scales ("200g rice")</span>
          <textarea name="ingredients" rows="9">${esc(r.ingredients.map((i) => i.text).join("\n"))}</textarea></label>
        <label class="field"><span>Method, one step per line</span>
          <textarea name="steps" rows="11">${esc(r.steps.join("\n"))}</textarea></label>
        <div class="row spread">
          <div class="row"><button class="primary">Save</button><a class="btn" href="${id === "new" ? "#/recipes" : `#/recipe/${id}`}">Cancel</a></div>
          ${id !== "new" ? `<button type="button" class="link danger" id="del">Delete recipe</button>` : ""}
        </div>
      </div>
    </form>`;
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
    <div class="page-head"><div><span class="label kicker">Around the table</span><h1 class="display">People</h1></div></div>
    <div class="two-col">
      ${me ? `<section class="panel stack">
        <span class="label kicker">${esc(me.name)}</span>
        <h2>Won't eat</h2>
        <p class="serif" style="font-size:1.2rem">Anything with these gets stamped and is never suggested.</p>
        <form class="row" id="ing-form"><input class="grow" id="ing" placeholder="mushroom, coriander, olives" required><button class="primary">Add</button></form>
        <div class="stamps" id="ing-list">${prefs.disliked_ingredients.map((i) => `<span class="stamp">${esc(i)}<button data-rm-ing="${esc(i)}" aria-label="Remove ${esc(i)}">✕</button></span>`).join("") || `<span class="label muted">Nothing yet. Lucky you.</span>`}</div>
        <h2 style="margin-top:1.5rem">Not for me</h2>
        <div class="stamps">${prefs.disliked_recipes.map((r) => `<span class="stamp plain"><a href="#/recipe/${r.id}">${esc(r.title)}</a><button data-rm-rec="${r.id}" aria-label="Remove">✕</button></span>`).join("") || `<span class="label muted">No recipes ruled out.</span>`}</div>
      </section>` : `<div class="notice">Add someone, then pick them at the top right to set their dislikes.</div>`}

      <section class="panel stack">
        <span class="label kicker">The household</span>
        <h2>Who's eating</h2>
        <p class="serif" style="font-size:1.2rem">Everyone shares one menu. Ratings and dislikes are per person.</p>
        <div class="people">${state.users.map((u) => `<span class="person"><span class="avatar ${tintFor(u.id)}">${esc(u.name[0].toUpperCase())}</span>${esc(u.name)}<button data-rm-user="${u.id}" aria-label="Remove ${esc(u.name)}">remove</button></span>`).join("")}</div>
        <form class="row" id="user-form"><input class="grow" id="uname" placeholder="Name" maxlength="40" required><button>Add person</button></form>
      </section>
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
      if (!armed) { armed = true; b.textContent = "sure?"; setTimeout(() => { armed = false; b.textContent = "remove"; }, 3000); return; }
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
    : `<option value="">Nobody yet</option>`;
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
  $$("#tabs a").forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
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

function renderMasthead() {
  const title = state.config.title;
  document.title = title;
  // Set an italic serif "&" or "and" apart, magazine style.
  $("#brand").innerHTML = esc(title).replace(/\s(&amp;|and)\s/i, ' <span class="amp">&amp;</span> ');
  const now = today();
  $("#issue").innerHTML = `Week ${isoWeek(now)}<span class="hide-sm"> · ${esc(now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }))}</span>`;
}

async function boot() {
  state.config = await api("/api/config");
  renderMasthead();
  await loadUsers();
  if (!state.users.length && !location.hash.startsWith("#/settings")) location.hash = "#/settings";
  await route();
}
boot().catch((e) => { view.innerHTML = `<div class="notice">Couldn't load: ${esc(e.message)}</div>`; });

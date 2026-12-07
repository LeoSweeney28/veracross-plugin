const $ = (s) => document.querySelector(s);
const pct = (n) => (n == null ? "—" : Number(n.toFixed(2)) + "%");
const sgn = (n) => (n > 0 ? "+" : "") + Number(n.toFixed(2));
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago"; };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const GP = { "A+": 4, A: 4, "A-": 3.7, "B+": 3.3, B: 3, "B-": 2.7, "C+": 2.3, C: 2, "C-": 1.7, "D+": 1.3, D: 1, "D-": 0.7, F: 0 };
const isGraded = (a) => /\d/.test(a.score || "");
const pts = (score) => { const m = (score || "").match(/^(\d+(?:\.\d+)?)(?:\/|outof)(\d+(?:\.\d+)?)$/i); return m ? [+m[1], +m[2]] : null; };

function describe(c) {
  const imp = c.impact != null ? ` (grade ${sgn(c.impact)})` : "";
  if (c.type === "grade") return `${c.course}: ${pct(c.from)} → ${pct(c.to)}`;
  if (c.type === "updates") return `${c.course}: ${c.count} new update${c.count > 1 ? "s" : ""}`;
  if (c.type === "score") return `${c.course}: ${c.name} — ${c.from || "—"} → ${c.to || "—"}${imp}`;
  return `${c.course}: new — ${c.name}${c.score ? " (" + c.score + ")" : ""}${imp}`;
}

function sparkline(hist) {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "spark"); svg.setAttribute("viewBox", "0 0 60 18");
  if (hist.length > 1) {
    const v = hist.map((h) => h.n), min = Math.min(...v), max = Math.max(...v), rng = max - min || 1;
    const pl = document.createElementNS(ns, "polyline");
    pl.setAttribute("points", v.map((n, i) => `${(i / (v.length - 1)) * 58 + 1},${16 - ((n - min) / rng) * 14}`).join(" "));
    pl.setAttribute("fill", "none"); pl.setAttribute("stroke", v[v.length - 1] >= v[0] ? "#188038" : "#d93025"); pl.setAttribute("stroke-width", "1.5");
    svg.append(pl);
  }
  return svg;
}

function calculators(c) {
  let E = 0, P = 0;
  for (const a of c.assignments) { const p = pts(a.score); if (p) { E += p[0]; P += p[1]; } }
  const box = el("div", "calc");
  if (!P) { box.append(el("div", "warn", "Needs assignment point scores to estimate.")); return box; }
  if (Math.abs((E / P) * 100 - c.numeric) > 2) box.append(el("div", "warn", "Weighted course — estimates may be off."));
  const wi = el("div"), ti = el("div");
  const e = el("input"), p = el("input"), wo = el("span", "out");
  e.placeholder = "earned"; p.placeholder = "out of";
  const calcW = () => { const a = +e.value, b = +p.value; wo.textContent = b > 0 ? ` → ${pct(((E + a) / (P + b)) * 100)}` : ""; };
  e.oninput = p.oninput = calcW;
  wi.append("What if I score ", e, " / ", p, wo);
  const t = el("input"), x = el("input"), to = el("span", "out");
  t.placeholder = "90"; x.placeholder = "pts";
  const calcT = () => {
    const tg = +t.value, w = +x.value;
    if (!(tg > 0 && w > 0)) { to.textContent = ""; return; }
    const need = (tg / 100) * (P + w) - E;
    to.textContent = need <= 0 ? " → already safe" : need > w ? ` → not reachable (needs ${need.toFixed(1)}/${w})` : ` → need ${need.toFixed(1)}/${w} (${((need / w) * 100).toFixed(0)}%)`;
  };
  t.oninput = x.oninput = calcT;
  ti.append("To reach ", t, "% on a ", x, "-pt assignment", to);
  box.append(wi, ti);
  return box;
}

function upcomingList(courses) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const out = [];
  for (const c of courses) for (const a of c.assignments) {
    const flagged = /missing|late|incomplete/.test(a.score || "");
    const done = isGraded(a) || /turned in|submitted|excused/.test(a.score || "");
    const days = a.due ? Math.round((new Date(a.due + "T00:00:00") - today) / 864e5) : null;
    if (flagged || (!done && days != null && days >= -7 && days <= 14)) out.push({ c, a, days, flagged });
  }
  return out.sort((x, y) => (x.days ?? 999) - (y.days ?? 999)).slice(0, 15);
}

async function render() {
  const { snapshot, history = [], settings = {}, lastError } = await chrome.storage.local.get(["snapshot", "history", "settings", "lastError"]);
  const status = $("#status");
  status.className = lastError ? "err" : "";
  status.textContent = lastError || (snapshot ? "Last checked " + ago(snapshot.time) : "No data yet — click Check now (sign in to the portal first).");
  $("#open").href = `https://portals.veracross.com/${settings.slug || "bbhs"}/student`;

  const all = Object.values(snapshot?.courses || {});
  const graded = all.filter((c) => c.numeric != null);
  const pointsOf = (l) => (l == null ? null : GP[l] ?? (Number.isFinite(parseFloat(l)) ? parseFloat(l) : null));
  const gp = graded.filter((c) => pointsOf(c.letter) != null);
  $("#gpa").textContent = gp.length ? "Avg ≈ " + (gp.reduce((s, c) => s + pointsOf(c.letter), 0) / gp.length).toFixed(2) : "";

  const box = $("#courses"); box.replaceChildren();
  for (const c of graded) {
    const card = el("div", "course" + (settings.muted?.[c.id] ? " muted" : ""));
    const row = el("div", "row");
    row.append(el("span", "name", c.name), sparkline(c.hist || []), el("span", "letter", c.letter || ""), el("span", "num", pct(c.numeric)));
    const d = c.prevNumeric != null ? c.numeric - c.prevNumeric : null;
    row.append(el("span", "delta " + (d > 0 ? "up" : d < 0 ? "down" : ""), d ? (d > 0 ? "▲ " : "▼ ") + Math.abs(d).toFixed(2) : ""));
    const asg = el("div", "asg");
    if (!c.assignments.length) asg.append(el("div", "muted", c.assignmentsOk === false ? "Couldn't read assignments for this class yet." : "No assignments found."));
    for (const a of c.assignments) {
      const r = el("div"), flagged = /missing|late|incomplete/.test(a.score || "");
      const nm = a.url ? el("a", "", a.name) : el("span", "", a.name);
      if (a.url) { nm.href = a.url; nm.target = "_blank"; }
      r.append(nm, el("span", flagged ? "flag" : "muted", (a.due ? a.due.slice(5) + "  " : "") + (a.score || "—")));
      asg.append(r);
    }
    row.onclick = () => card.classList.toggle("open");
    card.append(row, asg, calculators(c)); box.append(card);
  }

  const up = $("#upcoming"); up.replaceChildren();
  const items = upcomingList(graded);
  $("#upsum").textContent = items.length ? `Upcoming (${items.length})` : "Upcoming";
  if (!items.length) up.append(el("li", "", "Nothing due soon."));
  for (const { c, a, days, flagged } of items) {
    const li = el("li");
    const label = days == null ? "" : days === 0 ? "today" : days === 1 ? "tomorrow" : days < 0 ? `${-days} d ago` : `in ${days} d`;
    const nm = a.url ? el("a", "", a.name) : el("span", "", a.name);
    if (a.url) { nm.href = a.url; nm.target = "_blank"; nm.style.color = "inherit"; }
    li.append(el("span", "due" + (flagged || days < 0 ? " flag" : ""), (flagged ? (a.score + " · ") : "") + label), c.name + ": ", nm);
    up.append(li);
  }

  const ul = $("#history"); ul.replaceChildren();
  if (!history.length) ul.append(el("li", "", "Nothing yet."));
  for (const h of history.slice(0, 25)) { const li = el("li", "", describe(h)); li.append(el("small", "", ago(h.time))); ul.append(li); }
}

$("#check").onclick = async () => {
  $("#check").disabled = true; $("#status").textContent = "Checking… (about a minute)";
  await chrome.runtime.sendMessage({ type: "check" });
  $("#check").disabled = false; render();
};
$("#settings").onclick = () => chrome.runtime.openOptionsPage();
$("#debug").onclick = async () => {
  const { debug, snapshot } = await chrome.storage.local.get(["debug", "snapshot"]);
  await navigator.clipboard.writeText(JSON.stringify({ time: snapshot?.time, debug }, null, 1));
  $("#debug").textContent = "Copied!"; setTimeout(() => ($("#debug").textContent = "Debug"), 1500);
};
chrome.storage.local.set({ unseen: 0 }); chrome.action.setBadgeText({ text: "" });
render();

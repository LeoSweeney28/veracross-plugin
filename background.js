/* Grade Watcher v2 — background service worker */
const DEFAULTS = {
  slug: "bbhs", intervalMin: 30, smart: true, notify: true, threshold: 0,
  digest: false, digestHour: 16, quiet: false, quietStart: 22, quietEnd: 7,
  remind: true, minimized: false, muted: {}
};
let running = false;

const getSettings = async () => ({ ...DEFAULTS, ...((await chrome.storage.local.get("settings")).settings || {}) });
const baseUrl = (s) => `https://portals.veracross.com/${s.slug || "bbhs"}/student`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isGraded = (a) => /\d/.test(a.score || "");

/* ---------- alarms ---------- */
async function setupAlarm() {
  await chrome.alarms.clear("check");
  await chrome.alarms.clear("tick");
  chrome.alarms.create("tick", { periodInMinutes: 5, delayInMinutes: 1 });
}
chrome.runtime.onInstalled.addListener(async () => { await setupAlarm(); check(); });
chrome.runtime.onStartup.addListener(setupAlarm);
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "tick") tick(); });
chrome.notifications.onClicked.addListener(async () => chrome.tabs.create({ url: baseUrl(await getSettings()) }));
chrome.runtime.onMessage.addListener((msg, _s, send) => {
  if (msg?.type === "check") { check().then(send); return true; }
  if (msg?.type === "settings") { send(true); }
});

function inQuiet(s) {
  if (!s.quiet) return false;
  const h = new Date().getHours();
  return s.quietStart > s.quietEnd ? h >= s.quietStart || h < s.quietEnd : h >= s.quietStart && h < s.quietEnd;
}
function currentInterval(s) {
  const d = new Date(), school = d.getDay() >= 1 && d.getDay() <= 5 && d.getHours() >= 7 && d.getHours() < 16;
  return s.smart && !school ? Math.max(s.intervalMin * 4, 120) : s.intervalMin;
}
async function tick() {
  const s = await getSettings();
  const { lastCheck = 0 } = await chrome.storage.local.get("lastCheck");
  if (Date.now() - lastCheck >= currentInterval(s) * 60000 - 30000) await check();
  else await flushPending(s);
  await reminders(s);
}

/* ---------- functions injected into portal pages (self-contained) ---------- */
function extractHome() {
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  const courses = [...document.querySelectorAll(".component-class-list-student .course")].map((el) => {
    const href = el.querySelector("a.course-grade")?.getAttribute("href") || "";
    const id = (href.match(/classes\/(\d+)\//) || [])[1];
    if (!id) return null;
    const numText = clean(el.querySelector(".numeric-grade")?.textContent);
    const numeric = numText ? parseFloat(numText.replace("%", "")) : null;
    return {
      id, name: clean(el.querySelector(".course-name")?.textContent),
      teacher: clean(el.querySelector(".course-teacher")?.textContent),
      letter: clean(el.querySelector(".letter-grade")?.textContent) || null,
      numeric: Number.isFinite(numeric) ? numeric : null,
      updates: parseInt(clean(el.querySelector(".notification-badge")?.textContent), 10) || 0,
      assignmentsUrl: el.querySelector("a.assignments-link")?.href || ""
    };
  }).filter(Boolean);
  return { ok: courses.length > 0, courses };
}

function extractAssignments() {
  if (window === window.top) return { ok: false, skip: true, frame: "top" };
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  const spaced = (n) => clean(n.innerHTML.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&"));
  const stripDates = (t) => t.replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?/gi, " ").replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b(?!\s*(?:\/|out of))/g, " ");
  const SCORE_RE = /(\d+(?:\.\d+)?\s*(?:\/|out of)\s*\d+(?:\.\d+)?)|(\d+(?:\.\d+)?\s*%)/i;
  const STATUS_RE = /\b(missing|incomplete|excused|late|not graded|ungraded|pending|turned in|submitted)\b/i;
  const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const p2 = (n) => String(n).padStart(2, "0");
  const parseDue = (text) => {
    const viaDue = (text.match(/\bdue\b[^A-Za-z0-9]{0,4}([^|]{0,30})/i) || [])[1];
    const seg = viaDue || text;
    let y = null, mo, d, m;
    if ((m = seg.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/i))) {
      mo = MON[m[1].toLowerCase()]; d = +m[2]; y = m[3] ? +m[3] : null;
    } else if ((m = seg.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/)) && (viaDue || m[3])) {
      mo = +m[1] - 1; d = +m[2]; y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : null;
    } else return null;
    if (mo < 0 || mo > 11 || d < 1 || d > 31) return null;
    const now = new Date();
    if (y == null) { y = now.getFullYear(); const dt = new Date(y, mo, d); if (dt - now < -200 * 864e5) y++; else if (dt - now > 200 * 864e5) y--; }
    return `${y}-${p2(mo + 1)}-${p2(d)}`;
  };
  const tries = [
    () => [...document.querySelectorAll("table tr")].filter((tr) => !tr.querySelector("th") && tr.querySelector("td")),
    () => [...document.querySelectorAll("[data-assignment-id], [data-assignment_id]")],
    () => [...document.querySelectorAll("[class*='assignment' i]")].filter((n) => !n.querySelector("[class*='assignment' i]")),
    () => [...document.querySelectorAll("li")]
  ];
  let nodes = [];
  for (const t of tries) {
    nodes = t().filter((n) => { const x = clean(n.textContent); return x.length > 3 && x.length < 800; });
    if (nodes.length) break;
  }
  const seen = new Set(), items = [];
  for (const n of nodes) {
    const text = spaced(n);
    const link = n.querySelector("a[href*='assignment' i]") || n.querySelector("a[href]");
    const idAttr = n.getAttribute("data-assignment-id") || n.getAttribute("data-assignment_id");
    const idMatch = (link?.getAttribute("href") || "").match(/assignment[^\d]*(\d+)/i);
    const titleEl = n.querySelector("[class*='title' i], [class*='name' i], [class*='description' i]") || link;
    const name = clean(titleEl?.textContent) || text.slice(0, 80);
    const body = stripDates(text);
    const score = (body.match(SCORE_RE) || [])[0]?.replace(/\s+/g, "") || (text.match(STATUS_RE) || [])[0]?.toLowerCase() || null;
    const key = idAttr ? "a" + idAttr : idMatch ? "a" + idMatch[1] : name;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ key, name, score, due: parseDue(text), url: /^https?:/.test(link?.href || "") ? link.href : "" });
  }
  let outline = "";
  if (!items.length) {
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll("script, style, svg").forEach((n) => n.remove());
    outline = clone.innerHTML.replace(/\s+/g, " ").slice(0, 6000);
  }
  return { ok: items.length > 0, items, outline, frame: location.origin + location.pathname };
}

/* ---------- scraping: one reusable background tab (or minimized window) per check ---------- */
async function openSession(minimized) {
  if (minimized) {
    const w = await chrome.windows.create({ url: "about:blank", state: "minimized", focused: false });
    return { tabId: w.tabs[0].id, windowId: w.id };
  }
  const t = await chrome.tabs.create({ url: "about:blank", active: false });
  return { tabId: t.id };
}
function closeSession(s) {
  if (!s) return;
  if (s.windowId) chrome.windows.remove(s.windowId).catch(() => {});
  else chrome.tabs.remove(s.tabId).catch(() => {});
}
function navigate(tabId, url, ms = 25000) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(fn); clearTimeout(t); resolve(); };
    const fn = (id, info) => { if (id === tabId && info.status === "complete") done(); };
    const t = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(fn);
    chrome.tabs.update(tabId, { url }).catch(done);
  });
}
async function scrape(session, url, func, timeoutMs) {
  await navigate(session.tabId, url);
  let last = [];
  const deadline = Date.now() + timeoutMs;
  do {
    await sleep(1200);
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId: session.tabId, allFrames: true }, func });
      last = res.map((r) => r.result).filter(Boolean);
      const good = last.filter((r) => r.ok);
      if (good.length) return { ok: true, results: good };
    } catch {
      const now = await chrome.tabs.get(session.tabId).catch(() => null);
      if (!now?.url?.startsWith("https://portals.veracross.com/")) throw new Error("NOT_LOGGED_IN");
    }
  } while (Date.now() < deadline);
  const now = await chrome.tabs.get(session.tabId).catch(() => null);
  if (now?.url && !now.url.startsWith("https://portals.veracross.com/")) throw new Error("NOT_LOGGED_IN");
  return { ok: false, results: last };
}
async function scrapeRetry(session, url, func, ms) {
  let r = await scrape(session, url, func, ms);
  if (!r.ok) { await sleep(3000); r = await scrape(session, url, func, ms); }
  return r;
}

/* ---------- notifications ---------- */
const pct = (n) => (n == null ? "—" : Number(n.toFixed(2)) + "%");
const sgn = (n) => (n > 0 ? "+" : "") + Number(n.toFixed(2));
function describe(c) {
  const imp = c.impact != null ? ` (grade ${sgn(c.impact)})` : "";
  if (c.type === "grade") return `${c.course}: ${pct(c.from)} → ${pct(c.to)} (${c.letterFrom || "?"} → ${c.letterTo || "?"})`;
  if (c.type === "updates") return `${c.course}: ${c.count} new update${c.count > 1 ? "s" : ""} on the portal`;
  if (c.type === "score") return `${c.course}: "${c.name}" ${c.from || "—"} → ${c.to || "—"}${imp}`;
  return `${c.course}: new assignment "${c.name}"${c.score ? " (" + c.score + ")" : ""}${imp}`;
}
function notify(title, lines) {
  const l = lines.slice(0, 6);
  if (lines.length > 6) l.push(`…and ${lines.length - 6} more`);
  chrome.notifications.create({ type: "basic", iconUrl: "icons/icon128.png", title, message: l.join("\n") });
}
const notifiable = (c, s) => !s.muted?.[c.cid] && (c.type !== "grade" || Math.abs(c.to - c.from) >= (s.threshold || 0));

async function flushPending(s) {
  const { pending = [], lastDigest = "" } = await chrome.storage.local.get(["pending", "lastDigest"]);
  if (!s.notify || !pending.length || inQuiet(s)) return;
  const today = ymd(new Date());
  if (s.digest && (new Date().getHours() < s.digestHour || lastDigest === today)) return;
  notify(s.digest ? `Grade Watcher daily digest (${pending.length})` : `Grade Watcher: ${pending.length} update${pending.length > 1 ? "s" : ""}`, pending.map(describe));
  await chrome.storage.local.set({ pending: [], lastDigest: s.digest ? today : lastDigest });
}

async function reminders(s) {
  const h = new Date().getHours();
  if (!s.remind || !s.notify || inQuiet(s) || h < 16 || h >= 21) return;
  const { snapshot, reminded = [] } = await chrome.storage.local.get(["snapshot", "reminded"]);
  if (!snapshot) return;
  const tmr = ymd(new Date(Date.now() + 864e5)), lines = [], keys = [];
  for (const c of Object.values(snapshot.courses)) {
    if (s.muted?.[c.id]) continue;
    for (const a of c.assignments || []) {
      const k = `${c.id}:${a.key}:${a.due}`;
      if (a.due === tmr && !isGraded(a) && !/turned in|submitted|excused/.test(a.score || "") && !reminded.includes(k)) { lines.push(`${c.name}: ${a.name}`); keys.push(k); }
    }
  }
  if (!lines.length) return;
  notify(`Due tomorrow (${lines.length})`, lines);
  await chrome.storage.local.set({ reminded: [...reminded, ...keys].slice(-300) });
}

/* ---------- main check ---------- */
async function check() {
  if (running) return { ok: false, error: "busy" };
  running = true;
  let session;
  try {
    const s = await getSettings();
    await chrome.storage.local.set({ lastCheck: Date.now() });
    const store = await chrome.storage.local.get(["snapshot", "history", "unseen", "pending"]);
    const prev = store.snapshot || null;

    session = await openSession(s.minimized);
    const home = await scrapeRetry(session, baseUrl(s), extractHome, 20000);
    if (!home.ok) throw new Error("NOT_LOGGED_IN");
    const courses = home.results[0].courses;

    const next = { time: Date.now(), courses: {} };
    const changes = [], debug = {};

    for (const c of courses) {
      const old = prev?.courses?.[c.id];
      const entry = {
        id: c.id, name: c.name, teacher: c.teacher, letter: c.letter, numeric: c.numeric, updates: c.updates,
        prevNumeric: old?.prevNumeric ?? null, changedAt: old?.changedAt ?? null,
        assignments: old?.assignments || [], assignmentsOk: old?.assignmentsOk ?? null, hist: old?.hist || []
      };
      const before = changes.length;
      let gradeChange = null;

      if (old && c.numeric != null && old.numeric != null && c.numeric !== old.numeric) {
        entry.prevNumeric = old.numeric; entry.changedAt = Date.now();
        gradeChange = { type: "grade", cid: c.id, course: c.name, from: old.numeric, to: c.numeric, letterFrom: old.letter, letterTo: c.letter };
        changes.push(gradeChange);
      }
      if (c.numeric != null && entry.hist[entry.hist.length - 1]?.n !== c.numeric) {
        entry.hist = [...entry.hist, { t: Date.now(), n: c.numeric }].slice(-60);
      }

      if (c.assignmentsUrl && (c.numeric != null || c.updates > 0)) {
        try {
          const page = await scrapeRetry(session, c.assignmentsUrl, extractAssignments, 12000);
          if (page.ok) {
            const list = page.results[0].items;
            if (old?.assignmentsOk) {
              const oldMap = new Map(old.assignments.map((a) => [a.key, a]));
              for (const a of list) {
                const o = oldMap.get(a.key);
                if (!o) changes.push({ type: "new", cid: c.id, course: c.name, name: a.name, score: a.score });
                else if (o.score !== a.score) changes.push({ type: "score", cid: c.id, course: c.name, name: a.name, from: o.score, to: a.score });
              }
            }
            entry.assignmentsOk = true; entry.assignments = list;
          } else {
            entry.assignmentsOk = false;
            const f = page.results.find((r) => !r.skip);
            debug[c.name] = { frames: page.results.map((r) => r.frame), outline: f?.outline || "no iframe content found" };
          }
        } catch (e) {
          if (e.message === "NOT_LOGGED_IN") throw e;
          debug[c.name] = { error: e.message };
        }
      }

      // grade impact: attribute the class's grade move to a single changed assignment
      const asg = changes.slice(before).filter((x) => x.type === "new" || x.type === "score");
      if (gradeChange && asg.length === 1) asg[0].impact = gradeChange.to - gradeChange.from;

      if (old && c.updates > (old.updates ?? 0) && changes.length === before) {
        changes.push({ type: "updates", cid: c.id, course: c.name, count: c.updates - old.updates });
      }
      next.courses[c.id] = entry;
    }

    const now = Date.now();
    const history = [...changes.map((c) => ({ ...c, time: now })), ...(store.history || [])].slice(0, 150);
    const unseen = (store.unseen || 0) + changes.length;
    const pending = [...(store.pending || []), ...(prev ? changes.filter((c) => notifiable(c, s)) : [])];
    await chrome.storage.local.set({ snapshot: next, history, unseen, pending, lastError: null, debug });

    chrome.action.setBadgeBackgroundColor({ color: "#d93025" });
    chrome.action.setBadgeText({ text: unseen ? String(unseen) : "" });
    await flushPending(s);
    return { ok: true, changes: changes.length, baseline: !prev };
  } catch (e) {
    const error = e.message === "NOT_LOGGED_IN" ? "Couldn't read the portal. Make sure you're signed in to Veracross in Chrome, then click Check now." : e.message;
    await chrome.storage.local.set({ lastError: error });
    if (e.message === "NOT_LOGGED_IN") { chrome.action.setBadgeBackgroundColor({ color: "#f29900" }); chrome.action.setBadgeText({ text: "!" }); }
    return { ok: false, error };
  } finally { closeSession(session); running = false; }
}

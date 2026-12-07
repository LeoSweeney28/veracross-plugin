const DEFAULTS = { slug: "bbhs", intervalMin: 30, smart: true, notify: true, threshold: 0, digest: false, digestHour: 16, quiet: false, quietStart: 22, quietEnd: 7, remind: true, minimized: false, muted: {} };
const $ = (id) => document.getElementById(id);
const FIELDS = ["slug", "intervalMin", "smart", "minimized", "notify", "threshold", "digest", "digestHour", "quiet", "quietStart", "quietEnd", "remind"];

async function load() {
  const { settings = {}, snapshot } = await chrome.storage.local.get(["settings", "snapshot"]);
  const s = { ...DEFAULTS, ...settings };
  for (const f of FIELDS) { const e = $(f); if (e.type === "checkbox") e.checked = !!s[f]; else e.value = s[f]; }
  const box = $("classes");
  const courses = Object.values(snapshot?.courses || {});
  if (courses.length) box.replaceChildren();
  for (const c of courses) {
    const l = document.createElement("label"), cb = document.createElement("input");
    cb.type = "checkbox"; cb.dataset.id = c.id; cb.checked = !!s.muted[c.id];
    l.append(cb, " Mute " + c.name); box.append(l);
  }
}

$("save").onclick = async () => {
  const s = { ...DEFAULTS };
  for (const f of FIELDS) { const e = $(f); s[f] = e.type === "checkbox" ? e.checked : e.type === "number" ? Number(e.value) : e.value.trim(); }
  s.intervalMin = Math.max(5, s.intervalMin || 30);
  s.slug = s.slug.replace(/[^A-Za-z0-9_-]/g, "") || "bbhs";
  s.muted = {};
  document.querySelectorAll("#classes input[type=checkbox]").forEach((cb) => { if (cb.checked) s.muted[cb.dataset.id] = true; });
  await chrome.storage.local.set({ settings: s });
  chrome.runtime.sendMessage({ type: "settings" });
  $("msg").textContent = "Saved"; setTimeout(() => ($("msg").textContent = ""), 1500);
};

const csv = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
$("export").onclick = async () => {
  const { snapshot, history = [] } = await chrome.storage.local.get(["snapshot", "history"]);
  const rows = [["Section", "Class", "Item", "Value", "Time"]];
  for (const c of Object.values(snapshot?.courses || {})) {
    rows.push(["grade", c.name, c.letter, c.numeric, new Date(snapshot.time).toISOString()]);
    for (const a of c.assignments) rows.push(["assignment", c.name, a.name, a.score, a.due || ""]);
    for (const h of c.hist || []) rows.push(["grade-history", c.name, "", h.n, new Date(h.t).toISOString()]);
  }
  for (const h of history) rows.push(["change", h.course, h.name || h.type, h.type === "grade" ? `${h.from} -> ${h.to}` : h.type === "score" ? `${h.from} -> ${h.to}` : h.score || h.count || "", new Date(h.time).toISOString()]);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(csv).join(",")).join("\n")], { type: "text/csv" }));
  a.download = "grade-watcher-export.csv"; a.click();
};
$("clear").onclick = async () => {
  if (!confirm("Delete all saved grades, history and debug data?")) return;
  await chrome.storage.local.remove(["snapshot", "history", "unseen", "debug", "pending", "reminded", "lastError", "lastCheck", "lastDigest"]);
  chrome.action.setBadgeText({ text: "" });
  $("msg").textContent = "Cleared"; load();
};
load();

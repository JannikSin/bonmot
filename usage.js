// usage.js: how an app actually gets used, as counts. Drop it in any of David's apps.
//
// David, 2026-12-05: "I want it to track potentially how I use the app, how I interact with it ...
// what buttons get used, what buttons don't get used ... it definitely needs to be able to record my
// button presses and whenever I open and interact with the app." The weekly review reads these counts
// and picks improvements that make the USEFUL thing easier (logging a set, a meal, a hand), "not in a
// feeding addiction kind of way".
//
// What it records, per app, per local day, on this device:
//   - opens, and the seconds the app was on screen
//   - which hour of the day each open happened
//   - each press of a button or link, counted under a short stable LABEL
//   - which labels were on screen at all (so a button nobody presses can be named)
//   - the named good events the app itself reports: Usage.event("set-logged")
//
// What it never records: anything typed, any input value, any text longer than a short button
// caption, any name, any key, any content. A label is data-usage, else a configured attribute
// (data-act), else the element id, else a short caption, else tag.class; digit runs become "#".
// The Worker rebuilds every row from numbers and cleaned labels and throws the rest away, so the
// promise does not depend on this file being right.
//
// How it stores and sends: ONE running aggregate per day in localStorage under "<app>.usage.*"
// (every app shares janniksin.github.io, so the prefix is not optional). Each time the app goes to
// the background the whole day is posted to the Worker, which overwrites its copy of that day. A
// failed or repeated send is harmless, and nothing is lost offline: the day waits and goes later.
//
// Self-contained on purpose, same as suggest.js: no imports, no build step, classic script.
//   <script src="./usage.js" data-attrs="data-act,data-tab"></script>
// Options on the script tag: data-app (default: the folder the page is served under),
// data-attrs (attributes that name a control, joined with ":"), data-text="off" (never fall back
// to a caption; for apps whose buttons can show a person's name).
// Mark any subtree data-usage-private to keep captions inside it out entirely.
//
// Canonical copy: Projects\anvil\usage.js. The copies in the other apps are byte-identical.
// Silence it on one phone with localStorage.setItem("usage.off", "1").
(function (root) {
  "use strict";

  var WORKER = "https://crystal-brief.janniksin.workers.dev";
  var MAX_LABELS = 150, MAX_SEEN = 250, MAX_EVENTS = 40, MAX_ROUTES = 40, KEEP_DAYS = 14, MAX_SESSION_SECS = 4 * 3600;
  var CLICKABLE = "[data-usage],button,a[href],summary,[role=button],[role=tab],input[type=checkbox],input[type=radio],input[type=button],input[type=submit]";

  // ------------------------------------------------------------------ pure core (node-tested)
  function clean(v) {
    return String(v == null ? "" : v).toLowerCase().replace(/\d+/g, "#").replace(/[^a-z#:._ -]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  }
  function attr(el, name) { return el && el.getAttribute ? el.getAttribute(name) : null; }
  // The label of a control. opts: { attrs: ["data-act", ...], text: true|false }
  function labelOf(el, opts) {
    opts = opts || {};
    var u = clean(attr(el, "data-usage"));
    if (u) return u;
    var parts = (opts.attrs || []).map(function (a) { return clean(attr(el, a)); }).filter(Boolean);
    if (parts.length) return parts.join(":").slice(0, 40);
    var tag = String(el.tagName || "el").toLowerCase();
    // an id that is mostly a generated token names nothing
    var id = clean(el.id);
    if (id && id.replace(/[^a-z]/g, "").length >= 3) return "id:" + id.slice(0, 36);
    var isInput = tag === "input" || tag === "select" || tag === "textarea";
    if (isInput) { var nm = clean(attr(el, "name")); return nm ? "name:" + nm.slice(0, 34) : tag + "." + clean(attr(el, "type") || ""); }
    var priv = el.closest && el.closest("[data-usage-private]");
    if (opts.text !== false && !priv) {
      var raw = String(el.textContent || "").replace(/\s+/g, " ").trim();
      if (raw && raw.length <= 24) { var t = clean(raw); if (t.replace(/[^a-z]/g, "").length >= 2) return t; }
    }
    var cls = clean(String(typeof el.className === "string" ? el.className : "").split(/\s+/)[0]);
    return cls ? tag + "." + cls.slice(0, 30) : tag;
  }
  function route(hash) {
    var parts = String(hash || "").replace(/^#\/?/, "").split("?")[0].split("/").slice(0, 2).map(clean).filter(Boolean);
    return parts.join("/").slice(0, 40) || "home";
  }
  function isoDate(d) { function p(n) { return (n < 10 ? "0" : "") + n; } return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); }
  function newDay(app, date, dev) { return { v: 1, app: app, date: date, dev: dev, opens: 0, secs: 0, pos: 0, h: {}, b: {}, e: {}, r: {}, seen: [], n: 0, sent: 0 }; }
  function bump(map, key, max) {
    if (!key) return;
    if (!(key in map) && Object.keys(map).length >= max) key = "other";
    map[key] = (map[key] || 0) + 1;
  }
  // A session is one stretch of the app being on screen. It lives beside the day so a page iOS
  // kills without warning still gets counted on the next open.
  function openSession(day, now) {
    day.opens++; bump(day.h, String(new Date(now).getHours()), 24); day.n++;
    return { date: day.date, t0: now, last: now, labels: {}, pos: 0 };
  }
  function click(day, sess, label, now) {
    if (!label) return;
    if (!(label in day.b) && Object.keys(day.b).length >= MAX_LABELS) label = "other";
    var row = day.b[label] || (day.b[label] = [0, 0, 0]);
    row[0]++; day.n++;
    if (sess) { sess.labels[label] = 1; sess.last = now; }
  }
  function event(day, sess, name, now) {
    name = clean(name);
    if (!name) return;
    bump(day.e, name, MAX_EVENTS); day.n++;
    if (sess) { sess.pos++; sess.last = now; }
  }
  function view(day, sess, hash, now) { bump(day.r, route(hash), MAX_ROUTES); day.n++; if (sess) sess.last = now; }
  function see(day, labels) {
    for (var i = 0; i < labels.length && day.seen.length < MAX_SEEN; i++)
      if (labels[i] && day.seen.indexOf(labels[i]) === -1) { day.seen.push(labels[i]); day.n++; }
  }
  // Close a session into its day: seconds on screen, and for each label pressed, one session
  // counted, plus one more when that same session also held a good event. That last number is what
  // lets the report say which buttons sit on the path to a logged set, with no event stream kept.
  function closeSession(day, sess, now) {
    if (!sess) return;
    var end = Math.max(sess.last || sess.t0, now || 0);
    day.secs += Math.max(0, Math.min(MAX_SESSION_SECS, Math.round((end - sess.t0) / 1000)));
    if (sess.pos > 0) day.pos++;
    Object.keys(sess.labels).forEach(function (l) { var row = day.b[l]; if (row) { row[1]++; if (sess.pos > 0) row[2]++; } });
    day.n++;
  }
  function payload(day) { var o = {}; Object.keys(day).forEach(function (k) { if (k !== "n" && k !== "sent") o[k] = day[k]; }); return o; }
  // Which stored days to keep: anything not yet sent inside the window, plus today.
  function prune(days, today) {
    var out = {}, floor = isoDate(new Date(Date.parse(today + "T12:00:00") - KEEP_DAYS * 86400000));
    Object.keys(days).forEach(function (d) { if (d === today || (d > floor && days[d].n !== days[d].sent)) out[d] = days[d]; });
    return out;
  }

  var core = { clean: clean, labelOf: labelOf, route: route, isoDate: isoDate, newDay: newDay, openSession: openSession, click: click, event: event, view: view, see: see, closeSession: closeSession, payload: payload, prune: prune, CLICKABLE: CLICKABLE };
  if (typeof module !== "undefined" && module.exports) { module.exports = core; return; }

  // ------------------------------------------------------------------ the browser half
  var noop = { event: function () {}, core: core };
  root.Usage = noop;
  var doc = root.document, ls;
  try { ls = root.localStorage; if (ls.getItem("usage.off") === "1") return; } catch (e) { return; }
  var tag = doc.currentScript || doc.querySelector('script[src*="usage.js"]');
  var cfg = (tag && tag.dataset) || {};
  // real use only: a laptop preview or a test server is not David using the app
  if (!/\.github\.io$/.test(root.location.hostname) && cfg.dev !== "on") return;
  var APP = clean(cfg.app || root.location.pathname.split("/").filter(Boolean)[0] || "").replace(/[^a-z-]/g, "");
  if (!APP) return;
  var OPTS = { attrs: (cfg.attrs || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean), text: cfg.text !== "off" };
  var K = APP + ".usage.";

  function get(k, d) { try { var v = JSON.parse(ls.getItem(K + k)); return v == null ? d : v; } catch (e) { return d; } }
  function set(k, v) { try { ls.setItem(K + k, JSON.stringify(v)); } catch (e) { /* full storage must never break the app */ } }
  function devId() {
    var d = get("dev", "");
    if (!/^[a-z0-9]{12}$/.test(d)) { d = ""; for (var i = 0; i < 12; i++) d += "abcdefghijklmnopqrstuvwxyz0123456789".charAt(Math.floor(Math.random() * 36)); set("dev", d); }
    return d;
  }
  var DEV = devId(), days = get("days", {}), sess = null, lastScan = 0;
  function today() { return isoDate(new Date()); }
  function dayFor(date) { return days[date] || (days[date] = newDay(APP, date, DEV)); }
  function save() { set("days", days); set("open", sess); }

  function scan() {
    var now = Date.now();
    if (!sess || now - lastScan < 2000) return;
    lastScan = now;
    var els = doc.querySelectorAll(CLICKABLE + (OPTS.attrs.length ? ",[" + OPTS.attrs[0] + "]" : "")), out = [];
    for (var i = 0; i < els.length && i < 400; i++) out.push(labelOf(els[i], OPTS));
    see(dayFor(sess.date), out);
  }
  function start() {
    if (sess) return;
    // a session the last page never got to close (iOS discarded it) is closed now, at its last touch
    var left = get("open", null);
    if (left && left.date && days[left.date]) closeSession(days[left.date], left, 0);
    sess = openSession(dayFor(today()), Date.now());
    view(dayFor(sess.date), sess, root.location.hash, Date.now());
    days = prune(days, today());
    save();
    flush();
    root.setTimeout(function () { scan(); save(); }, 1500);
  }
  function stop() {
    if (!sess) return;
    lastScan = 0; scan();
    closeSession(dayFor(sess.date), sess, Date.now());
    sess = null;
    save();
    flush();
  }
  var sending = {};
  function flush() {
    if (root.navigator.onLine === false) return;
    Object.keys(days).forEach(function (date) {
      var day = days[date];
      if (day.n === day.sent) return;
      // one post per day at a time; a change that lands meanwhile goes out when this one returns
      if (sending[date]) { sending[date] = 2; return; }
      var mark = day.n;
      sending[date] = 1;
      // text/plain keeps this a simple request (no preflight); keepalive lets it finish after the page hides
      root.fetch(WORKER + "/usage", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(payload(day)), keepalive: true, credentials: "omit" })
        .then(function (res) {
          var again = sending[date] === 2;
          delete sending[date];
          // 2xx: the Worker has this version. 4xx: it will never take it, so stop offering it.
          if (res.ok || (res.status >= 400 && res.status < 500)) { if (days[date]) { days[date].sent = mark; set("days", days); } }
          if (again && res.ok) flush();
        })
        .catch(function () { delete sending[date]; });
    });
  }

  doc.addEventListener("click", function (e) {
    try {
      if (!sess) start();
      var el = e.target && e.target.closest ? e.target.closest(CLICKABLE + (OPTS.attrs.length ? ",[" + OPTS.attrs[0] + "]" : "")) : null;
      if (!el) return;
      click(dayFor(sess.date), sess, labelOf(el, OPTS), Date.now());
      scan();
      save();
    } catch (err) { /* never break a tap */ }
  }, true);
  root.addEventListener("hashchange", function () { try { if (sess) { view(dayFor(sess.date), sess, root.location.hash, Date.now()); save(); } } catch (e) { /* ignore */ } });
  doc.addEventListener("visibilitychange", function () { try { if (doc.visibilityState === "hidden") stop(); else start(); } catch (e) { /* ignore */ } });
  root.addEventListener("pagehide", function () { try { stop(); } catch (e) { /* ignore */ } });
  root.addEventListener("online", function () { try { flush(); } catch (e) { /* ignore */ } });

  root.Usage = {
    // the app reports a good thing that just happened: Usage.event("set-logged")
    event: function (name) { try { if (!sess) start(); event(dayFor(sess.date), sess, name, Date.now()); save(); } catch (e) { /* never break the app */ } },
    core: core
  };
  try { if (doc.visibilityState !== "hidden") start(); } catch (e) { /* ignore */ }
})(typeof self !== "undefined" ? self : this);

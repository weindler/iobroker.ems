"use strict";
/**
 * Täglicher Neustart der Sonnen: erkennen, lernen, vorhersagen (reine Funktionen).
 *
 * Erkannt wird ein Ausfall, wenn die Sonnen-Verbindung weg ist oder keine frischen Daten kommen.
 * Gelernt wird Uhrzeit (lokal) und Dauer der letzten Ausfälle. Ein Ausfall zählt als Neustart,
 * wenn er kürzer als 15 Minuten war. Ab drei Neustarts zu ähnlicher Uhrzeit (±20 Minuten) gilt das
 * Fenster als vorhergesagt: EMS startet dann kurz davor keine neuen Schreibvorgänge.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.RESTART_LEAD_MIN = exports.RESTART_CLUSTER_MIN = exports.RESTART_HISTORY_MAX = exports.RESTART_MAX_DURATION_SEC = void 0;
exports.emptyRestartMemory = emptyRestartMemory;
exports.localMinuteOfDay = localMinuteOfDay;
exports.noteReachability = noteReachability;
exports.predictRestart = predictRestart;
exports.inPredictedRestartWindow = inPredictedRestartWindow;
exports.describeRestartDe = describeRestartDe;
exports.parseRestartMemory = parseRestartMemory;
exports.RESTART_MAX_DURATION_SEC = 15 * 60;
exports.RESTART_HISTORY_MAX = 14;
exports.RESTART_CLUSTER_MIN = 20;
/** Vorlauf vor dem erwarteten Neustart, in dem nichts Neues geschrieben wird. */
exports.RESTART_LEAD_MIN = 3;
function emptyRestartMemory() {
    return { history: [], offlineSinceMs: null };
}
function localMinuteOfDay(ms, tz) {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz || "Europe/Berlin",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(new Date(ms));
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    return h * 60 + m;
}
/** Erreichbarkeit verbuchen; liefert ggf. die gerade beendete Episode. */
function noteReachability(mem, reachable, nowMs, tz) {
    if (!reachable) {
        return { mem: mem.offlineSinceMs == null ? { ...mem, offlineSinceMs: nowMs } : mem, ended: null };
    }
    if (mem.offlineSinceMs == null)
        return { mem, ended: null };
    const durSec = Math.round((nowMs - mem.offlineSinceMs) / 1000);
    const next = { ...mem, offlineSinceMs: null };
    if (durSec <= 0 || durSec > exports.RESTART_MAX_DURATION_SEC)
        return { mem: next, ended: null };
    const ep = {
        at: new Date(mem.offlineSinceMs).toISOString(),
        durSec,
        minOfDay: localMinuteOfDay(mem.offlineSinceMs, tz),
    };
    next.history = [...mem.history, ep].slice(-exports.RESTART_HISTORY_MAX);
    return { mem: next, ended: ep };
}
function circDiff(a, b) {
    const d = Math.abs(a - b) % 1440;
    return Math.min(d, 1440 - d);
}
/** Vorhersage aus der Historie: größte Gruppe ähnlicher Uhrzeiten, mindestens 3 Einträge. */
function predictRestart(history) {
    if (history.length < 3)
        return null;
    let best = [];
    for (const h of history) {
        const group = history.filter((x) => circDiff(x.minOfDay, h.minOfDay) <= exports.RESTART_CLUSTER_MIN);
        if (group.length > best.length)
            best = group;
    }
    if (best.length < 3)
        return null;
    // frühester Beginn der Gruppe (relativ zum Mittelpunkt), damit das Fenster nicht zu spät beginnt
    const ref = best[0].minOfDay;
    const rel = best.map((x) => {
        let d = x.minOfDay - ref;
        if (d > 720)
            d -= 1440;
        if (d < -720)
            d += 1440;
        return d;
    });
    const startMin = (((ref + Math.min(...rel)) % 1440) + 1440) % 1440;
    const durSec = Math.max(...best.map((x) => x.durSec)) + 120;
    return { startMin, durSec, samples: best.length };
}
/** Liegt nowMs im erwarteten Neustartfenster (inkl. Vorlauf)? */
function inPredictedRestartWindow(pred, nowMs, tz) {
    if (!pred)
        return false;
    const now = localMinuteOfDay(nowMs, tz);
    const from = (pred.startMin - exports.RESTART_LEAD_MIN + 1440) % 1440;
    const len = exports.RESTART_LEAD_MIN + Math.ceil(pred.durSec / 60);
    const d = (now - from + 1440) % 1440;
    return d < len;
}
function describeRestartDe(pred, last) {
    const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const parts = [];
    if (last)
        parts.push(`Letzter Neustart ${hm(last.minOfDay)} Uhr, ${last.durSec} s.`);
    parts.push(pred
        ? `Erwartet täglich ab ${hm(pred.startMin)} Uhr für ca. ${Math.ceil(pred.durSec / 60)} min (${pred.samples} Beobachtungen) — EMS schreibt dann nichts.`
        : "Noch zu wenige Beobachtungen für eine Vorhersage (mindestens 3).");
    return parts.join(" ");
}
function parseRestartMemory(raw) {
    if (typeof raw !== "string" || !raw.startsWith("{"))
        return emptyRestartMemory();
    try {
        const p = JSON.parse(raw);
        const history = Array.isArray(p.history)
            ? p.history.filter((h) => !!h && typeof h.at === "string" && typeof h.durSec === "number" && typeof h.minOfDay === "number")
            : [];
        return { history: history.slice(-exports.RESTART_HISTORY_MAX), offlineSinceMs: typeof p.offlineSinceMs === "number" ? p.offlineSinceMs : null };
    }
    catch {
        return emptyRestartMemory();
    }
}

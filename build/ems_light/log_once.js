"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.warnOnce = warnOnce;
exports.clearWarnOnce = clearWarnOnce;
exports.resetWarnOnce = resetWarnOnce;
const REPEAT_MS = 24 * 3_600_000;
const seen = new Map();
function warnOnce(log, key, msg, nowMs = Date.now()) {
    const prev = seen.get(key);
    if (prev && prev.msg === msg && nowMs - prev.atMs < REPEAT_MS) {
        log.debug?.(msg);
        return;
    }
    seen.set(key, { msg, atMs: nowMs });
    log.warn(msg);
}
/** Zustand wieder in Ordnung: nächste Warnung zu diesem Schlüssel wird wieder gemeldet. */
function clearWarnOnce(key) {
    seen.delete(key);
}
/** Nur für Tests. */
function resetWarnOnce() {
    seen.clear();
}

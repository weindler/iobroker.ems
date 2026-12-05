"use strict";
/** EVCC telemetry value normalization — missing stays missing, never invent 0/false. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.missingField = missingField;
exports.normalizeOptionalBool = normalizeOptionalBool;
exports.normalizeOptionalNumber = normalizeOptionalNumber;
exports.normalizeOptionalSoc = normalizeOptionalSoc;
exports.normalizeOptionalPhases = normalizeOptionalPhases;
exports.normalizeOptionalBatteryMode = normalizeOptionalBatteryMode;
exports.normalizeOptionalString = normalizeOptionalString;
exports.normalizeOptionalLoadpointMode = normalizeOptionalLoadpointMode;
exports.normalizeOptionalJsonString = normalizeOptionalJsonString;
const sentinel_1 = require("../../intent/core/sentinel");
const validation_1 = require("../../intent/core/validation");
function missingField() {
    return { value: null, status: "missing", raw: null };
}
function normalizeOptionalBool(raw) {
    if ((0, sentinel_1.isEmptySentinel)(raw))
        return missingField();
    if (typeof raw === "boolean")
        return { value: raw, status: "valid", raw };
    if (typeof raw === "number" && Number.isFinite(raw)) {
        if (raw === 0)
            return { value: false, status: "valid", raw };
        if (raw === 1)
            return { value: true, status: "valid", raw };
        return { value: null, status: "invalid", raw };
    }
    const s = String(raw).trim().toLowerCase();
    if (!s)
        return missingField();
    if (["1", "true", "on", "yes", "ja"].includes(s))
        return { value: true, status: "valid", raw };
    if (["0", "false", "off", "no", "nein"].includes(s))
        return { value: false, status: "valid", raw };
    return { value: null, status: "invalid", raw };
}
function normalizeOptionalNumber(raw) {
    if ((0, sentinel_1.isEmptySentinel)(raw))
        return missingField();
    if (typeof raw === "number" && Number.isFinite(raw)) {
        return { value: raw, status: "valid", raw };
    }
    const s = String(raw).trim();
    if (!s)
        return missingField();
    const n = parseFloat(s.replace(",", "."));
    if (!Number.isFinite(n))
        return { value: null, status: "invalid", raw };
    return { value: n, status: "valid", raw };
}
function normalizeOptionalSoc(raw) {
    if ((0, sentinel_1.isEmptySentinel)(raw))
        return missingField();
    const parsed = (0, validation_1.parseOptionalSoc)(raw);
    return { value: parsed.value, status: parsed.status === "valid" ? "valid" : parsed.status === "missing" ? "missing" : "invalid", raw };
}
function normalizeOptionalPhases(raw) {
    const n = normalizeOptionalNumber(raw);
    if (n.status !== "valid" || n.value === null)
        return n;
    if (n.value < 0 || n.value > 3)
        return { value: null, status: "invalid", raw };
    return n;
}
const EVCC_BATTERY_MODES = new Set(["normal", "hold", "holddischarge", "charge", "holdcharge", "unknown"]);
function normalizeOptionalBatteryMode(raw) {
    if ((0, sentinel_1.isEmptySentinel)(raw))
        return missingField();
    if (typeof raw === "number" && Number.isFinite(raw)) {
        const map = { 0: "unknown", 1: "normal", 2: "hold", 3: "charge", 4: "holdcharge" };
        const mode = map[raw];
        return mode ? { value: mode, status: "valid", raw } : { value: null, status: "invalid", raw };
    }
    const s = String(raw).trim().toLowerCase();
    if (!s)
        return missingField();
    if (s === "evccunknown")
        return { value: "unknown", status: "valid", raw };
    if (EVCC_BATTERY_MODES.has(s))
        return { value: s, status: "valid", raw };
    return { value: null, status: "invalid", raw };
}
/** Freitext (Fahrzeugname/Titel) — getrimmt, keine Erfindung. */
function normalizeOptionalString(raw) {
    if ((0, sentinel_1.isEmptySentinel)(raw))
        return missingField();
    const s = String(raw).trim();
    if (!s)
        return missingField();
    return { value: s, status: "valid", raw };
}
/** Loadpoint-Modus (off/pv/minpv/now …) — getrimmt lowercase, kein Inventar. */
function normalizeOptionalLoadpointMode(raw) {
    if ((0, sentinel_1.isEmptySentinel)(raw))
        return missingField();
    const s = String(raw).trim().toLowerCase();
    if (!s)
        return missingField();
    return { value: s, status: "valid", raw };
}
/** Arrays/Objekte (chargeCurrents/chargeVoltages) als JSON-String — kein Fake-[] . */
function normalizeOptionalJsonString(raw) {
    if ((0, sentinel_1.isEmptySentinel)(raw))
        return missingField();
    if (typeof raw === "string") {
        const s = raw.trim();
        if (!s)
            return missingField();
        return { value: s, status: "valid", raw };
    }
    if (Array.isArray(raw) || (typeof raw === "object" && raw !== null)) {
        try {
            return { value: JSON.stringify(raw), status: "valid", raw };
        }
        catch {
            return { value: null, status: "invalid", raw };
        }
    }
    return { value: null, status: "invalid", raw };
}

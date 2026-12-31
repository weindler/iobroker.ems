"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setVisBatteryPlan = setVisBatteryPlan;
exports.getVisBatteryPlan = getVisBatteryPlan;
let plan = [];
function setVisBatteryPlan(slots) {
    plan = (slots ?? [])
        .filter((s) => s.action === "grid_charge" || s.action === "hold" || s.action === "normal")
        .map((s) => ({
        startIso: s.startIso,
        action: s.action,
        socEndPct: typeof s.socEndPct === "number" && Number.isFinite(s.socEndPct) ? s.socEndPct : null,
    }));
}
function getVisBatteryPlan() {
    return plan;
}

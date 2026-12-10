"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decideManualCharge = decideManualCharge;
function decideManualCharge(input) {
    if (!input.enabled)
        return { charge: false, reset: false, statusDe: "Aus." };
    const target = input.targetSocPct;
    if (target == null || !Number.isFinite(target) || target < 10 || target > 100) {
        return { charge: false, reset: true, statusDe: "Ladeziel ungültig (10–100 %) — Schalter zurückgesetzt." };
    }
    if (input.socPct == null || !Number.isFinite(input.socPct)) {
        return { charge: false, reset: false, statusDe: "Ladestand unbekannt — es wird nicht geladen." };
    }
    if (input.socPct >= target) {
        return { charge: false, reset: true, statusDe: `Ziel ${Math.round(target)} % erreicht (Batterie ${Math.round(input.socPct)} %) — Schalter zurückgesetzt.` };
    }
    return { charge: true, reset: false, statusDe: `Lädt aus dem Netz: ${Math.round(input.socPct)} % → ${Math.round(target)} %.` };
}

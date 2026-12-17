"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const fixtures_1 = require("./fixtures");
const quarter_freeze_1 = require("./quarter_freeze");
const T = (hhmmss) => Date.parse(`2026-12-13T${hhmmss}Z`);
function cell(kind, startIso, powerW) {
    const s = Date.parse(startIso);
    return {
        slot: { startIso, endIso: new Date(s + 15 * 60_000).toISOString() },
        consumerId: kind,
        kind,
        allocatedPowerW: powerW,
        allocatedEnergyKwh: powerW / 4000,
        energySource: "grid",
        constraintIds: [],
        reasonCodes: [],
    };
}
(0, node_test_1.describe)("Viertelstunden-Takt Batterie/Wallbox", () => {
    (0, node_test_1.it)("Replan kurz vor dem nächsten Viertel fällig, sonst nicht", () => {
        // letzter Plan 05:00:40 (für Viertel 05:00)
        strict_1.default.equal((0, quarter_freeze_1.quarterReplanDue)(T("05:00:40"), T("05:06:47")), false);
        strict_1.default.equal((0, quarter_freeze_1.quarterReplanDue)(T("05:00:40"), T("05:13:10")), false);
        strict_1.default.equal((0, quarter_freeze_1.quarterReplanDue)(T("05:00:40"), T("05:13:40")), true);
        // danach (Plan 05:13:40) nicht nochmal im selben Fenster und nicht im neuen Viertel
        strict_1.default.equal((0, quarter_freeze_1.quarterReplanDue)(T("05:13:40"), T("05:14:40")), false);
        strict_1.default.equal((0, quarter_freeze_1.quarterReplanDue)(T("05:13:40"), T("05:20:00")), false);
        // Tick verpasst: Viertel ohne eigenen Plan → sofort
        strict_1.default.equal((0, quarter_freeze_1.quarterReplanDue)(T("05:00:40"), T("05:16:00")), true);
    });
    (0, node_test_1.it)("Zwischen-Replan mitten im Viertel löscht die Batterie-Ladung nicht (Fall 13.12. 06:06)", () => {
        const prev = (0, fixtures_1.basePlan)({
            allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200), cell("wallbox", "2026-12-13T05:00:00.000Z", 9200)],
        });
        const next = (0, fixtures_1.basePlan)({
            allocations: [cell("battery_charge", "2026-12-13T05:15:00.000Z", 4200), cell("immersion_heater", "2026-12-13T05:00:00.000Z", 2000)],
        });
        const r = (0, quarter_freeze_1.freezeCurrentQuarterAllocations)({
            previous: prev,
            previousCreatedAtMs: T("05:00:02"),
            next,
            nowMs: T("05:06:47"),
            vehicleConnected: true,
            unfreeze: false,
        });
        strict_1.default.equal(r.frozen, true);
        const now = r.plan.allocations.filter((c) => c.slot.startIso.startsWith("2026-12-13T05:00"));
        strict_1.default.ok(now.some((c) => c.kind === "battery_charge" && c.allocatedPowerW === 4200));
        strict_1.default.ok(now.some((c) => c.kind === "wallbox"));
        strict_1.default.ok(now.some((c) => c.kind === "immersion_heater"), "Heizstab darf neu geplant werden");
        // spätere Viertel kommen aus dem neuen Plan
        strict_1.default.ok(r.plan.allocations.some((c) => c.kind === "battery_charge" && c.slot.startIso.startsWith("2026-12-13T05:15")));
    });
    (0, node_test_1.it)("Zwischen-Replan kann auch keine neue Ladung mitten im Viertel einschieben", () => {
        const prev = (0, fixtures_1.basePlan)({ allocations: [] });
        const next = (0, fixtures_1.basePlan)({ allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200)] });
        const r = (0, quarter_freeze_1.freezeCurrentQuarterAllocations)({
            previous: prev, previousCreatedAtMs: T("04:59:40"), next, nowMs: T("05:07:00"), vehicleConnected: true, unfreeze: false,
        });
        strict_1.default.equal(r.plan.allocations.filter((c) => c.kind === "battery_charge").length, 0);
    });
    (0, node_test_1.it)("Viertelplan (Vorplan aus dem alten Viertel) legt neu fest", () => {
        const prev = (0, fixtures_1.basePlan)({ allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200)] });
        const next = (0, fixtures_1.basePlan)({ allocations: [] });
        const r = (0, quarter_freeze_1.freezeCurrentQuarterAllocations)({
            previous: prev, previousCreatedAtMs: T("04:40:00"), next, nowMs: T("05:00:40"), vehicleConnected: true, unfreeze: false,
        });
        strict_1.default.equal(r.frozen, false);
        strict_1.default.equal(r.plan.allocations.length, 0);
    });
    (0, node_test_1.it)("Auto abgesteckt: Wallbox-Zuteilung fällt sofort weg, Batterie bleibt", () => {
        const prev = (0, fixtures_1.basePlan)({
            allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200), cell("wallbox", "2026-12-13T05:00:00.000Z", 9200)],
        });
        const r = (0, quarter_freeze_1.freezeCurrentQuarterAllocations)({
            previous: prev, previousCreatedAtMs: T("05:00:10"), next: (0, fixtures_1.basePlan)({ allocations: [] }),
            nowMs: T("05:05:00"), vehicleConnected: false, unfreeze: false,
        });
        strict_1.default.ok(r.plan.allocations.some((c) => c.kind === "battery_charge"));
        strict_1.default.ok(!r.plan.allocations.some((c) => c.kind === "wallbox"));
    });
    (0, node_test_1.it)("Manueller Eingriff: neuer Plan gilt sofort", () => {
        const prev = (0, fixtures_1.basePlan)({ allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200)] });
        const r = (0, quarter_freeze_1.freezeCurrentQuarterAllocations)({
            previous: prev, previousCreatedAtMs: T("05:00:10"), next: (0, fixtures_1.basePlan)({ allocations: [] }),
            nowMs: T("05:05:00"), vehicleConnected: true, unfreeze: true,
        });
        strict_1.default.equal(r.plan.allocations.length, 0);
    });
    (0, node_test_1.it)("Halte-Entscheidung des laufenden Viertels bleibt wie zu Viertelbeginn", () => {
        const act = (action) => ({
            usable: true, targetSocPct: null, gridEnergyKwh: 0, chargeStartIso: null, chargeEndIso: null,
            peakStartIso: null, holdStartIso: null, holdEndIso: null, reasonDe: "",
            slotActions: [
                { startIso: "2026-12-13T05:00:00.000Z", endIso: "2026-12-13T05:15:00.000Z", action },
                { startIso: "2026-12-13T05:15:00.000Z", endIso: "2026-12-13T05:30:00.000Z", action },
            ],
        });
        const prev = (0, fixtures_1.basePlan)({ allocations: [], batteryPriceBridge: act("hold") });
        const next = (0, fixtures_1.basePlan)({ allocations: [], batteryPriceBridge: act("normal") });
        const r = (0, quarter_freeze_1.freezeCurrentQuarterAllocations)({
            previous: prev, previousCreatedAtMs: T("04:59:40"), next, nowMs: T("05:07:00"), vehicleConnected: true, unfreeze: false,
        });
        const acts = r.plan.batteryPriceBridge.slotActions;
        strict_1.default.equal(acts[0].action, "hold", "laufendes Viertel bleibt halten");
        strict_1.default.equal(acts[1].action, "normal", "nächstes Viertel aus dem neuen Plan");
    });
});

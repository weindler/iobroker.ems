"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const battery_price_bridge_1 = require("./battery_price_bridge");
const allocate_1 = require("./allocate");
const fixtures_1 = require("./fixtures");
const plain_text_1 = require("../../plain_text");
// Fall 23.12.: 13:30 Uhr, Tibber hat den 24.12. veröffentlicht; Nacht 15,6–17 ct, tagsüber 24–32 ct.
const NOW = Date.parse("2026-12-23T12:30:00Z");
const PUBLISHED_END = Date.parse("2026-12-24T23:00:00Z");
function localHour(ms) {
    return (new Date(ms).getUTCHours() + 1) % 24;
}
function fixture(o = {}) {
    const night = o.nightCt ?? 15.7;
    const day = o.dayCt ?? 30;
    const laterNight = o.laterNightCt ?? 20;
    const n = Math.round((Date.parse("2026-12-27T23:00:00Z") - NOW) / 900_000);
    return {
        nowMs: NOW, socPct: 28, capacityKwh: 9.4, maxChargePowerW: 4200, minSocPct: 0, maxSocPct: 100,
        nightKwh: 2.5, pvConfidencePct: 70, chargeEfficiency: 0.91, dischargeEfficiency: 0.91,
        wearCtPerKwh: 2, priceSource: "dynamic_tariff", mode: "balanced", gentleCharge: true,
        cheapTopOff: o.cheap === undefined ? { daysRemaining: 8, intervalDays: 20 } : o.cheap,
        slots: Array.from({ length: n }, (_, i) => {
            const start = NOW + i * 900_000;
            const h = localHour(start);
            const forecast = start >= PUBLISHED_END;
            const firstNight = start >= Date.parse("2026-12-23T23:00:00Z") && start < Date.parse("2026-12-24T06:00:00Z");
            const isNight = h < 7;
            const price = firstNight ? night + (h === 0 ? 1.5 : 0) : isNight ? laterNight : day;
            return {
                startIso: new Date(start).toISOString(),
                endIso: new Date(start + 900_000).toISOString(),
                pvKwh: h >= 9 && h < 15 ? 0.05 : 0,
                houseKwh: 0.065,
                committedKwh: 0,
                importCt: price,
                forecast,
                gridAllowed: true,
            };
        }),
    };
}
(0, node_test_1.describe)("Pflege-Volladung bei sehr günstigem Strom", () => {
    (0, node_test_1.it)("Fall 23.12.: lädt in der günstigen Nacht auf 100 % und sagt warum", () => {
        const d = (0, battery_price_bridge_1.planBatteryPriceBridge)(fixture());
        strict_1.default.ok(d.usable, d.reasonDe);
        strict_1.default.ok(d.topOffFull, "Volladung vorgezogen");
        strict_1.default.equal(d.targetSocPct, 100);
        strict_1.default.ok(d.gridEnergyKwh > 7, `Netzladung ${d.gridEnergyKwh}`);
        const startH = localHour(Date.parse(d.chargeStartIso));
        const endMs = Date.parse(d.chargeEndIso);
        strict_1.default.ok(startH >= 0 && startH < 7, `Start ${d.chargeStartIso}`);
        strict_1.default.ok(endMs <= Date.parse("2026-12-24T06:00:00Z"), `Ende ${d.chargeEndIso}`);
        strict_1.default.match(d.reasonDe, /^Pflege-Volladung vorgezogen: .*Ladung auf 100 %/);
        strict_1.default.equal(d.topOffFull.priceCt <= 17.3, true);
        strict_1.default.ok(d.topOffFull.effectiveCt > d.topOffFull.priceCt && d.topOffFull.effectiveCt < d.topOffFull.laterMedianCt);
        // Halten nach der Ladung, nicht gleich wieder entladen in der günstigen Zeit
        const acts = d.slotActions.filter(a => a.action === "grid_charge");
        strict_1.default.ok(acts.length >= 8);
    });
    (0, node_test_1.it)("ohne Haken: normaler Plan, keine Volladung", () => {
        const d = (0, battery_price_bridge_1.planBatteryPriceBridge)(fixture({ cheap: null }));
        strict_1.default.ok(!d.topOffFull);
        strict_1.default.doesNotMatch(d.reasonDe, /Pflege-Volladung/);
    });
    (0, node_test_1.it)("Volladung noch weit weg (erste Hälfte des Intervalls): nicht vorziehen", () => {
        strict_1.default.equal((0, battery_price_bridge_1.cheapTopOffCheck)(fixture({ cheap: { daysRemaining: 15, intervalDays: 20 } })), null);
        strict_1.default.ok(!(0, battery_price_bridge_1.planBatteryPriceBridge)(fixture({ cheap: { daysRemaining: 15, intervalDays: 20 } })).topOffFull);
    });
    (0, node_test_1.it)("später (Prognose) noch günstiger: nicht vorziehen", () => {
        strict_1.default.equal((0, battery_price_bridge_1.cheapTopOffCheck)(fixture({ laterNightCt: 13 })), null);
    });
    (0, node_test_1.it)("Strom nicht günstig genug gegenüber später: nicht vorziehen", () => {
        // 15,7 ct / 0,83 + 2 ct ≈ 21 ct > 20 ct tagsüber
        strict_1.default.equal((0, battery_price_bridge_1.cheapTopOffCheck)(fixture({ dayCt: 20, laterNightCt: 18 })), null);
    });
    (0, node_test_1.it)("Batterie schon voll: nichts zu tun", () => {
        strict_1.default.equal((0, battery_price_bridge_1.cheapTopOffCheck)({ ...fixture(), socPct: 100 }), null);
    });
    (0, node_test_1.it)("Ladekurve „schonend“ wird eingehalten (oben gedrosselt)", () => {
        const f = fixture();
        const d = (0, battery_price_bridge_1.planBatteryPriceBridge)(f);
        strict_1.default.ok(d.topOffFull);
        // mindestens 1,2 h Ladung für ~7,5 kWh plus gedrosselte letzte 10 %
        const durH = (Date.parse(d.chargeEndIso) - Date.parse(d.chargeStartIso)) / 3_600_000;
        strict_1.default.ok(durH >= 2, `Dauer ${durH} h`);
    });
    (0, node_test_1.it)("Plan in Klartext nennt den Grund", () => {
        const d = (0, battery_price_bridge_1.planBatteryPriceBridge)(fixture());
        const txt = (0, plain_text_1.buildPlainTextDe)({
            timezone: "Europe/Berlin", nowMs: NOW, batterySocPct: 28, batteryEndSocPct: null, pvTodayKwh: null,
            gridCharge: { usable: true, energyKwh: d.gridEnergyKwh, targetSocPct: d.targetSocPct, startIso: d.chargeStartIso,
                endIso: d.chargeEndIso, reasonDe: d.reasonDe, holdStartIso: d.holdStartIso, holdEndIso: d.holdEndIso,
                topOffFull: d.topOffFull },
            controlPath: "direct", executionMode: "live", carText: "",
        });
        strict_1.default.match(txt, /Pflege-Volladung vorgezogen: Netzladen [\d,]+ kWh morgen \d\d:\d\d–\d\d:\d\d Uhr auf 100 %, weil der Strom dann besonders günstig ist/);
    });
    (0, node_test_1.it)("ganzer Planer: Netzladung wird in der Nacht wirklich eingeplant", () => {
        const f = fixture();
        const base = (0, fixtures_1.golden002Input)();
        const slots = f.slots.map(s => ({ startIso: s.startIso, endIso: s.endIso }));
        const input = {
            ...base,
            time: { ...base.time, nowIso: new Date(f.nowMs).toISOString(), horizonStartIso: slots[0].startIso,
                horizonEndIso: slots.at(-1).endIso, slots },
            pv: { ...base.pv, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
                    energyKwh: s.pvKwh, forecastPowerW: s.pvKwh * 4000, observedPowerW: null })) },
            houseLoad: { ...base.houseLoad, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
                    energyKwh: s.houseKwh, forecastPowerW: s.houseKwh * 4000, observedPowerW: null })) },
            prices: { ...base.prices, source: "dynamic_tariff",
                slots: f.slots.filter(s => !s.forecast).map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
                    importCtPerKwh: s.importCt, exportCtPerKwh: 8, gridImportAllowed: true })) },
            battery: { ...base.battery, socPct: 28, usableCapacityKwh: 9.4, maxChargePowerW: 4200, minSocPct: 0, maxSocPct: 100,
                nightReserveKwh: 2.5, wearCtPerKwh: 2, chargeEfficiency: 0.91, dischargeEfficiency: 0.91,
                gentleGridCharge: true, cheapTopOff: { daysRemaining: 8, intervalDays: 20 },
                requiredChargeEnergyKwh: null }, wallbox: null,
        };
        const plan = (0, allocate_1.allocateUnifiedDayPlan)(input);
        const b = plan.batteryPriceBridge;
        strict_1.default.ok(b?.usable && b.topOffFull, b?.reasonDe);
        const grid = plan.allocations.filter(a => a.kind === "battery_charge" && a.energySource === "grid");
        const kwh = grid.reduce((n, a) => n + a.allocatedEnergyKwh, 0);
        strict_1.default.ok(kwh > 0.9 * b.gridEnergyKwh, `eingeplant ${kwh.toFixed(2)} von ${b.gridEnergyKwh}`);
        strict_1.default.ok(grid.every(a => a.slot.startIso >= b.chargeStartIso && a.slot.endIso <= b.chargeEndIso));
    });
    (0, node_test_1.it)("letzter Rest bis 100 % wird auch noch geladen (98,5 %)", () => {
        const f = { ...fixture(), nowMs: Date.parse("2026-12-24T04:00:00Z"), socPct: 98.5 };
        const d = (0, battery_price_bridge_1.planBatteryPriceBridge)(f);
        strict_1.default.ok(d.usable && d.topOffFull, d.reasonDe);
        strict_1.default.equal(d.targetSocPct, 100);
        strict_1.default.ok(d.gridEnergyKwh > 0.1 && d.gridEnergyKwh < 0.3, `Rest ${d.gridEnergyKwh}`);
    });
    (0, node_test_1.it)("ganzer Planer: Viertelstunden oben gedrosselt wie die Ladekurve", () => {
        const f = fixture();
        const base = (0, fixtures_1.golden002Input)();
        const slots = f.slots.map(s => ({ startIso: s.startIso, endIso: s.endIso }));
        const plan = (0, allocate_1.allocateUnifiedDayPlan)({
            ...base,
            time: { ...base.time, nowIso: new Date(f.nowMs).toISOString(), horizonStartIso: slots[0].startIso,
                horizonEndIso: slots.at(-1).endIso, slots },
            pv: { ...base.pv, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
                    energyKwh: s.pvKwh, forecastPowerW: s.pvKwh * 4000, observedPowerW: null })) },
            houseLoad: { ...base.houseLoad, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
                    energyKwh: s.houseKwh, forecastPowerW: s.houseKwh * 4000, observedPowerW: null })) },
            prices: { ...base.prices, source: "dynamic_tariff",
                slots: f.slots.filter(s => !s.forecast).map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
                    importCtPerKwh: s.importCt, exportCtPerKwh: 8, gridImportAllowed: true })) },
            battery: { ...base.battery, socPct: 28, usableCapacityKwh: 9.4, maxChargePowerW: 4200, minSocPct: 0, maxSocPct: 100,
                nightReserveKwh: 2.5, wearCtPerKwh: 2, chargeEfficiency: 0.91, dischargeEfficiency: 0.91,
                gentleGridCharge: true, cheapTopOff: { daysRemaining: 8, intervalDays: 20 },
                requiredChargeEnergyKwh: null }, wallbox: null,
        });
        const grid = plan.allocations.filter(a => a.kind === "battery_charge" && a.energySource === "grid")
            .sort((a, b) => a.slot.startIso.localeCompare(b.slot.startIso));
        const small = grid.filter(a => a.allocatedEnergyKwh < 0.6);
        strict_1.default.ok(small.length >= 2, `gedrosselte Viertelstunden: ${grid.map(a => a.allocatedEnergyKwh).join(", ")}`);
        const total = grid.reduce((n, a) => n + a.allocatedEnergyKwh, 0);
        strict_1.default.ok(Math.abs(total - plan.batteryPriceBridge.gridEnergyKwh) < 0.05, `${total} vs ${plan.batteryPriceBridge.gridEnergyKwh}`);
    });
    (0, node_test_1.it)("BMS-Ausgleich: voll eine Stunde vor Ende des günstigen Fensters, oben gedrosselt", () => {
        const d = (0, battery_price_bridge_1.planBatteryPriceBridge)(fixture());
        strict_1.default.ok(d.topOffFull);
        // günstiges Fenster endet 07:00 Uhr (06:00Z) → spätestens 06:00 Uhr (05:00Z) voll
        strict_1.default.ok(Date.parse(d.chargeEndIso) <= Date.parse("2026-12-24T05:00:00Z"), `Ende ${d.chargeEndIso}`);
        const g = d.slotActions.filter(a => a.gridKwh !== undefined);
        const tail = g.slice(-2).map(a => a.gridKwh);
        strict_1.default.ok(tail.every(v => v < 0.6), `letzte Viertelstunden gedrosselt: ${tail.join(", ")}`);
    });
});

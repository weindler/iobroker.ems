"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Prüffälle Viertelstunden-Entscheidung der Batterie (laden / halten / normal) über den ganzen Planer.
 * Grundlage: echte Werte der Nacht 16./17.12.2026 (Sonnen 9,4 kWh, 4200 W, η 0,9/0,9, Verschleiß 2 ct,
 * Mindest-SOC 10 %, gelernter Nachtverbrauch 3 kWh, Tibber-Preise aus dem Batterie-Protokoll).
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const allocate_1 = require("./allocate");
const battery_price_bridge_1 = require("./battery_price_bridge");
const fixtures_1 = require("./fixtures");
const Q = 900_000;
/** 17.12. aus dem Protokoll (Ortszeit-Stunde → ct), 18.12. als Prognose ähnlich. */
const D17 = { 0: 28.2, 1: 28.4, 2: 28.5, 3: 28.4, 4: 29.9, 5: 31, 6: 33.5, 7: 35.8, 8: 37.8, 9: 37.6, 10: 37.5, 11: 37.2, 12: 37, 13: 37.5, 14: 39, 15: 40, 16: 40.8, 17: 40.5, 18: 39, 19: 37, 20: 35, 21: 33, 22: 31, 23: 30 };
const D18 = { 0: 29, 1: 28.5, 2: 28.5, 3: 28.5, 4: 29, 5: 30, 6: 33, 7: 36, 8: 38, 9: 38, 10: 37, 11: 36, 12: 36, 13: 37, 14: 38, 15: 39, 16: 40, 17: 40, 18: 39, 19: 37, 20: 35, 21: 33, 22: 31, 23: 30 };
function houseKw(h) {
    return h >= 6 && h < 8 ? 0.35 : h >= 11 && h < 13 ? 0.45 : h >= 17 && h < 21 ? 0.35 : h >= 23 || h < 6 ? 0.18 : 0.25;
}
function bell(h, rise, set) {
    return h < rise || h >= set ? 0 : Math.sin((Math.PI * (h - rise)) / (set - rise));
}
/** Winterzeit: Ortszeit = UTC + 1 h. */
function slots(sc) {
    let norm = 0;
    for (let h = 0; h < 24; h += 0.25)
        norm += bell(h + 0.125, sc.rise, sc.set);
    const out = [];
    for (let t = Date.parse(sc.nowIso); t < Date.parse(sc.endIso); t += Q) {
        const loc = new Date(t + 3_600_000);
        const lh = loc.getUTCHours() + loc.getUTCMinutes() / 60;
        out.push({
            startIso: new Date(t).toISOString(),
            endIso: new Date(t + Q).toISOString(),
            pv: (bell(lh + 0.125, sc.rise, sc.set) / norm) * sc.pvDayKwh,
            house: houseKw(Math.floor(lh)) / 4,
            ct: sc.price(loc.toISOString().slice(0, 10), Math.floor(lh)),
            forecast: t >= Date.parse(sc.publishedUntilIso),
        });
    }
    return out;
}
function plannerInput(sc) {
    const s = slots(sc);
    const base = (0, fixtures_1.golden002Input)();
    const sl = s.map((x) => ({ startIso: x.startIso, endIso: x.endIso }));
    return {
        ...base,
        time: { ...base.time, nowIso: sc.nowIso, horizonStartIso: sl[0].startIso, horizonEndIso: sl.at(-1).endIso, slots: sl },
        pv: {
            ...base.pv,
            uncertainty: { ...base.pv.uncertainty, confidencePct: sc.pvConfidencePct ?? 60 },
            slots: s.map((x) => ({ slot: { startIso: x.startIso, endIso: x.endIso }, energyKwh: x.pv, forecastPowerW: x.pv * 4000, observedPowerW: null })),
        },
        houseLoad: {
            ...base.houseLoad,
            slots: s.map((x) => ({ slot: { startIso: x.startIso, endIso: x.endIso }, energyKwh: x.house, forecastPowerW: x.house * 4000, observedPowerW: null })),
        },
        prices: {
            ...base.prices,
            source: "dynamic_tariff",
            slots: s.map((x) => ({
                slot: { startIso: x.startIso, endIso: x.endIso },
                importCtPerKwh: x.forecast ? null : x.ct,
                exportCtPerKwh: 8,
                gridImportAllowed: true,
            })),
        },
        battery: {
            ...base.battery,
            socPct: sc.socPct,
            usableCapacityKwh: 9.4,
            maxChargePowerW: 4200,
            minSocPct: 10,
            reserveSocPct: 10,
            maxSocPct: 100,
            nightReserveKwh: 3,
            wearCtPerKwh: 2,
            chargeEfficiency: 0.9,
            dischargeEfficiency: 0.9,
            requiredChargeEnergyKwh: null,
            endSocTargetPct: null,
        },
        wallbox: null,
    };
}
function plan(sc) {
    return (0, allocate_1.allocateUnifiedDayPlan)(plannerInput(sc));
}
function gridCharge(p) {
    return p.allocations.filter((a) => a.kind === "battery_charge" && (a.energySource === "grid" || a.energySource === "mixed"));
}
/** Entscheidung für eine Ortszeit (Winter: UTC+1). */
function actionAt(b, localIso) {
    const t = Date.parse(localIso + "+01:00");
    return b?.slotActions?.find((a) => Date.parse(a.startIso) <= t && t < Date.parse(a.endIso))?.action ?? "keine";
}
/**
 * Kernregel: Nach einer Netzladung wird nie zu einem Preis entladen, der unter den Kosten
 * der geladenen kWh liegt (Ladepreis ÷ Wirkungsgrad + Verschleiß).
 */
function assertNeverDischargesBelowChargeCost(sc, b) {
    const sl = slots(sc);
    const charge = b.slotActions.filter((a) => a.action === "grid_charge");
    strict_1.default.ok(charge.length > 0, "Netzladung geplant");
    const maxChargeCt = Math.max(...charge.map((a) => sl.find((x) => x.startIso === a.startIso).ct));
    const costCt = maxChargeCt / 0.81 + 2;
    const chargeEnd = Date.parse(charge.at(-1).endIso);
    // Bis zum Ende der teuren Phase, für die geladen wurde. Danach darf Restenergie (schon bezahlt)
    // verbraucht werden, wenn das mehr bringt als sie bis zur nächsten Nacht zu halten.
    const lastDear = Math.max(...sl.filter((x) => x.ct >= costCt).map((x) => Date.parse(x.startIso)));
    for (const a of b.slotActions) {
        const t = Date.parse(a.startIso);
        if (t < chargeEnd || t > lastDear || a.action !== "normal")
            continue;
        const s = sl.find((x) => x.startIso === a.startIso);
        if (s.pv * 0.6 >= s.house)
            continue; // PV-Überschuss: „normal“ = PV lädt
        strict_1.default.ok(s.ct >= costCt - 0.01, `entlädt um ${a.startIso} bei ${s.ct} ct, Ladung kostet ${costCt.toFixed(1)} ct`);
    }
}
const night = {
    endIso: "2026-12-18T23:00:00.000Z",
    // Ohne Energyforecast-Register im Test: alle Preise als veröffentlicht.
    publishedUntilIso: "2026-12-18T23:00:00.000Z",
    pvDayKwh: 2.5,
    rise: 8.5,
    set: 16,
    price: (d, h) => (d === "2026-12-16" ? 29.5 : d === "2026-12-17" ? D17[h] : D18[h]),
};
(0, node_test_1.describe)("Nacht 16./17.12.: Batterie hält bei Nachtpreis, lädt nicht unnötig", () => {
    (0, node_test_1.it)("00:15 Uhr, 23 %: keine Netzladung, Halten bis in den Vormittag", () => {
        const p = plan({ ...night, nowIso: "2026-12-16T23:15:00.000Z", socPct: 23 });
        const b = p.batteryPriceBridge;
        strict_1.default.ok(b?.usable, b?.reasonDe);
        strict_1.default.equal(gridCharge(p).length, 0, "keine Netzladung bei 28 ct (lohnt nach Verlust/Verschleiß nicht)");
        for (const t of ["2026-12-17T00:30", "2026-12-17T02:00", "2026-12-17T04:00", "2026-12-17T07:00", "2026-12-17T09:00"])
            strict_1.default.equal(actionAt(b, t), "hold", `hält um ${t}`);
        const until = (0, battery_price_bridge_1.priceHoldUntilIso)(b, Date.parse("2026-12-16T23:15:00.000Z"));
        strict_1.default.ok(until >= "2026-12-17T09:00:00.000Z", `Halten durchgehend bis Vormittag (bis ${until})`);
    });
    (0, node_test_1.it)("01:15 Uhr, 32 % (nach Ladung): hält die geladene Energie, entlädt erst in der teuren Phase", () => {
        const p = plan({ ...night, nowIso: "2026-12-17T00:15:00.000Z", socPct: 32 });
        const b = p.batteryPriceBridge;
        strict_1.default.ok(b?.usable, b?.reasonDe);
        strict_1.default.equal(gridCharge(p).length, 0);
        for (const t of ["2026-12-17T01:30", "2026-12-17T03:00", "2026-12-17T05:00"])
            strict_1.default.equal(actionAt(b, t), "hold", t);
        for (const t of ["2026-12-17T15:30", "2026-12-17T16:30", "2026-12-17T17:30"])
            strict_1.default.equal(actionAt(b, t), "normal", `entlädt in der teuren Phase ${t}`);
    });
    (0, node_test_1.it)("16:30 Uhr in der teuren Phase: kein Halten", () => {
        const b = plan({ ...night, nowIso: "2026-12-17T15:30:00.000Z", socPct: 25 }).batteryPriceBridge;
        strict_1.default.equal((0, battery_price_bridge_1.priceHoldUntilIso)(b, Date.parse("2026-12-17T15:30:00.000Z")), "");
    });
    (0, node_test_1.it)("Netzladung nur, wenn die Preisrechnung sie plant (23 % < gelernte Nachtreserve 3 kWh)", () => {
        const p = plan({ ...night, nowIso: "2026-12-16T23:15:00.000Z", socPct: 23 });
        strict_1.default.equal(gridCharge(p).length, 0);
    });
});
(0, node_test_1.describe)("Winter mit großem Preisabstand: laden, dann halten bis zur Spitze", () => {
    const wide = {
        ...night,
        nowIso: "2026-12-16T23:00:00.000Z",
        socPct: 15,
        price: (d, h) => (d === "2026-12-17" ? (h < 5 ? 22 : h >= 17 && h < 21 ? 52 : 38) : d === "2026-12-16" ? 30 : h >= 17 && h < 21 ? 50 : 36),
    };
    (0, node_test_1.it)("Netzladung nachts, danach kein Entladen bei günstigen Preisen", () => {
        const p = plan(wide);
        const b = p.batteryPriceBridge;
        strict_1.default.ok(b.usable, b.reasonDe);
        strict_1.default.ok(b.gridEnergyKwh > 1, `lohnende Netzladung (${b.gridEnergyKwh} kWh)`);
        strict_1.default.ok(gridCharge(p).length > 0, "Netzladung in der Allocation");
        assertNeverDischargesBelowChargeCost(wide, b);
        for (const t of ["2026-12-17T17:30", "2026-12-17T18:30"])
            strict_1.default.equal(actionAt(b, t), "normal", `entlädt in der Spitze ${t}`);
    });
});
(0, node_test_1.describe)("Wie live am 16./17.12.: Ladung bei 28 ct für einen teuren Folgetag", () => {
    const dear = {
        ...night,
        nowIso: "2026-12-16T23:15:00.000Z",
        socPct: 23,
        price: (d, h) => (d === "2026-12-16" ? 29.5 : d === "2026-12-17" ? D17[h] : h >= 16 && h < 21 ? 52 : D18[h]),
    };
    (0, node_test_1.it)("geladene Energie wird nicht bei Nachtpreis wieder verbraucht", () => {
        const p = plan(dear);
        const b = p.batteryPriceBridge;
        strict_1.default.ok(b.usable, b.reasonDe);
        strict_1.default.ok(b.gridEnergyKwh > 0.2, `Netzladung lohnt für 52 ct am Folgetag (${b.gridEnergyKwh} kWh)`);
        strict_1.default.ok(gridCharge(p).length > 0, "Netzladung auch in der Zuteilung");
        assertNeverDischargesBelowChargeCost(dear, b);
        // Nach dem Laden: halten in der Nacht.
        const after = Date.parse(b.chargeEndIso);
        const nightHold = b.slotActions.filter((a) => Date.parse(a.startIso) >= after && Date.parse(a.startIso) < Date.parse("2026-12-17T04:00:00.000Z"));
        strict_1.default.ok(nightHold.length > 0 && nightHold.every((a) => a.action === "hold"), "hält nach der Ladung bis zum Morgen");
    });
});
(0, node_test_1.describe)("Sommer: PV füllt die Batterie ohnehin — nachts entladen statt halten", () => {
    const pr = { 0: 29, 1: 28, 2: 28, 3: 28, 4: 29, 5: 31, 6: 34, 7: 36, 8: 30, 9: 22, 10: 16, 11: 13, 12: 12, 13: 13, 14: 16, 15: 22, 16: 28, 17: 34, 18: 38, 19: 40, 20: 38, 21: 35, 22: 32, 23: 30 };
    (0, node_test_1.it)("keine Netzladung, kein Halten in der Nacht", () => {
        const sc = {
            nowIso: "2027-06-14T21:00:00.000Z", // Sommerzeit wird hier als UTC+1 genähert; Preisform zählt
            endIso: "2027-06-16T21:00:00.000Z",
            publishedUntilIso: "2027-06-15T22:00:00.000Z",
            socPct: 60,
            pvDayKwh: 30,
            rise: 5.5,
            set: 21,
            pvConfidencePct: 80,
            price: (_d, h) => pr[h],
        };
        const p = plan(sc);
        strict_1.default.equal(gridCharge(p).length, 0);
        for (const t of ["2027-06-15T00:30", "2027-06-15T02:30", "2027-06-15T04:30"])
            strict_1.default.notEqual(actionAt(p.batteryPriceBridge, t), "hold", `kein Halten nachts ${t}`);
    });
});
(0, node_test_1.describe)("Fall 19.12.: PV ≈ Hausverbrauch — kein Hin und Her zwischen halten und normal", () => {
    (0, node_test_1.it)("Winter: in PV-Viertelstunden wird weiter gehalten (Puffer nachziehen), solange die Batterie nicht voll wird", () => {
        const sc = {
            ...night,
            nowIso: "2026-12-19T08:00:00.000Z",
            endIso: "2026-12-20T23:00:00.000Z",
            publishedUntilIso: "2026-12-20T23:00:00.000Z",
            socPct: 57,
            pvDayKwh: 3,
            // heute flach 29–35 ct, morgen ab 15 Uhr 40–42 ct
            price: (d, h) => (d === "2026-12-19" ? 29 + h * 0.25 : h >= 15 && h < 21 ? 42 : 34),
        };
        const b = plan(sc).batteryPriceBridge;
        strict_1.default.ok(b.usable, b.reasonDe);
        const today = b.slotActions.filter((a) => Date.parse(a.startIso) < Date.parse("2026-12-19T17:00:00.000Z"));
        strict_1.default.ok(today.length > 20);
        strict_1.default.ok(today.every((a) => a.action === "hold"), `heute durchgehend halten: ${today.filter((a) => a.action !== "hold").map((a) => a.startIso).join(", ")}`);
        strict_1.default.equal(actionAt(b, "2026-12-20T17:00"), "normal", "entlädt in der teuren Phase");
    });
    (0, node_test_1.it)("Sommer: wird die Batterie mittags ohnehin voll, kein Halten in PV-Viertelstunden", () => {
        const pr = { 0: 29, 1: 28, 2: 28, 3: 28, 4: 29, 5: 31, 6: 34, 7: 36, 8: 30, 9: 22, 10: 16, 11: 13, 12: 12, 13: 13, 14: 16, 15: 22, 16: 28, 17: 34, 18: 38, 19: 40, 20: 38, 21: 35, 22: 32, 23: 30 };
        const sc = {
            nowIso: "2027-06-15T04:00:00.000Z",
            endIso: "2027-06-16T21:00:00.000Z",
            publishedUntilIso: "2027-06-16T21:00:00.000Z",
            socPct: 40,
            pvDayKwh: 30,
            rise: 5.5,
            set: 21,
            pvConfidencePct: 80,
            price: (_d, h) => pr[h],
        };
        const b = plan(sc).batteryPriceBridge;
        for (const t of ["2027-06-15T11:00", "2027-06-15T12:30", "2027-06-15T14:00"])
            strict_1.default.notEqual(actionAt(b, t), "hold", `kein Halten mittags ${t}`);
    });
});
(0, node_test_1.describe)("priceHoldUntilIso", () => {
    const mk = (acts) => ({
        usable: true,
        targetSocPct: null,
        gridEnergyKwh: 0,
        chargeStartIso: null,
        chargeEndIso: null,
        peakStartIso: null,
        holdStartIso: null,
        holdEndIso: null,
        reasonDe: "",
        slotActions: acts.map((action, i) => ({
            startIso: new Date(Date.UTC(2026, 11, 17, 0, 15 * i)).toISOString(),
            endIso: new Date(Date.UTC(2026, 11, 17, 0, 15 * (i + 1))).toISOString(),
            action,
        })),
    });
    (0, node_test_1.it)("fasst aufeinanderfolgende Halte-Viertelstunden zusammen", () => {
        strict_1.default.equal((0, battery_price_bridge_1.priceHoldUntilIso)(mk(["hold", "hold", "hold", "normal"]), Date.UTC(2026, 11, 17, 0, 5)), "2026-12-17T00:45:00.000Z");
    });
    (0, node_test_1.it)("kein Halten, wenn die laufende Viertelstunde normal ist — auch wenn danach gehalten wird", () => {
        strict_1.default.equal((0, battery_price_bridge_1.priceHoldUntilIso)(mk(["normal", "hold"]), Date.UTC(2026, 11, 17, 0, 5)), "");
    });
    (0, node_test_1.it)("Halten beginnt mit dem Viertel, in dem es geplant ist", () => {
        strict_1.default.equal((0, battery_price_bridge_1.priceHoldUntilIso)(mk(["normal", "hold", "hold"]), Date.UTC(2026, 11, 17, 0, 15)), "2026-12-17T00:45:00.000Z");
    });
    (0, node_test_1.it)("Rundungsrest bei PV-Überschuss gilt nicht als Netzladung", () => {
        const b = (0, battery_price_bridge_1.planBatteryPriceBridge)({
            nowMs: Date.parse("2026-12-16T23:15:00.000Z"),
            socPct: 23,
            capacityKwh: 9.4,
            maxChargePowerW: 4200,
            minSocPct: 10,
            maxSocPct: 100,
            nightKwh: 3,
            pvConfidencePct: 60,
            chargeEfficiency: 0.9,
            dischargeEfficiency: 0.9,
            wearCtPerKwh: 2,
            priceSource: "dynamic_tariff",
            mode: "balanced",
            slots: slots({ ...night, nowIso: "2026-12-16T23:15:00.000Z", socPct: 23 }).map((x) => ({
                startIso: x.startIso,
                endIso: x.endIso,
                pvKwh: x.pv,
                houseKwh: x.house,
                committedKwh: 0,
                importCt: x.ct,
                forecast: x.forecast,
                gridAllowed: true,
            })),
        });
        strict_1.default.equal(b.gridEnergyKwh, 0);
        strict_1.default.equal(b.slotActions.filter((a) => a.action === "grid_charge").length, 0);
        strict_1.default.equal(b.holdStartIso, "2026-12-16T23:15:00.000Z", "Halten beginnt sofort, nicht erst mittags");
    });
});
(0, node_test_1.describe)("Sicherheitsabstand ohne doppelten Verschleiß (27.12.)", () => {
    (0, node_test_1.it)("Nacht 15,5 ct: Abstand 2,0 ct statt 2,9 ct (Verschleiß steht schon in den Kosten)", () => {
        const b = plan({
            nowIso: "2026-12-27T22:00:00.000Z", socPct: 27, endIso: "2026-12-28T23:00:00.000Z",
            publishedUntilIso: "2026-12-28T23:00:00.000Z", pvDayKwh: 2.5, rise: 8.5, set: 16,
            price: (d, h) => (d === "2026-12-27" ? 15.8 : h < 6 ? 15.5 : h >= 16 && h < 21 ? 24.3 : 18),
        }).batteryPriceBridge;
        strict_1.default.match(b?.reasonDe ?? "", /Sicherheitsmarge 2\.0 ct\/kWh/, b?.reasonDe);
    });
});

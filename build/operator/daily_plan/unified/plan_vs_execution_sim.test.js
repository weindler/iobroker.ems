"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Tagessimulation „Plan gegen Ausführung“ (nach den Fällen 23.–27.12.2026).
 *
 * Läuft wie im Betrieb: Planung (Preisrechnung + Zuteilung + Viertelstunden-Einfrieren) kurz vor jeder
 * Viertelstunde und zusätzlich mitten im Viertel; die Steuerung alle 30 s mit genau dem Code der Laufzeit
 * (Tagesplan-Auswertung → Geräte-Intent → decideDirectBattery). Dazu eine einfache Sonnen-Nachbildung.
 * Danach wird jede Viertelstunde verglichen: Was sagte der Plan, was ist passiert?
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const registry_1 = require("../../../addons/battery/profiles/registry");
const daily_plan_1 = require("../../../addons/battery/runtime/daily_plan");
const direct_decide_1 = require("../../../addons/battery/direct_decide");
const allocate_1 = require("./allocate");
const dispatch_bridge_1 = require("./dispatch_bridge");
const quarter_freeze_1 = require("./quarter_freeze");
const battery_price_bridge_1 = require("./battery_price_bridge");
const fixtures_1 = require("./fixtures");
const time_1 = require("../../time");
const TZ = "Europe/Berlin";
const Q = 900_000;
const H = 3_600_000;
const CAP = 9.4;
const MAX_W = 4200;
const ETA = 0.93;
const BUFFER = 10;
const PROFILE = (0, registry_1.getBatteryProfile)("sonnen_em");
const LIMITS = { maxChargeW: MAX_W, maxDischargeW: 4600, minSocPct: BUFFER, maxSocPct: 100, valid: true, issues: [] };
const QOK = { status: "valid", confidencePct: 70, reasonDe: "sim" };
function localHour(ms) {
    return Number(new Date(ms).toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false })) % 24;
}
function houseW(ms) {
    const h = localHour(ms);
    return h < 6 ? 260 : h < 17 ? 420 : h < 22 ? 750 : 350;
}
function plannerInput(sc, nowMs, socPct) {
    const start = Math.floor(nowMs / Q) * Q;
    const end = Date.parse(sc.endIso) + 14 * H;
    const slots = (0, fixtures_1.buildSlots)(new Date(start).toISOString(), Math.round((end - start) / H));
    const fresh = { observedAtIso: new Date(nowMs).toISOString(), ageSec: 0, quality: QOK };
    const pv = (ms) => sc.pvW?.(ms) ?? 0;
    return {
        schemaVersion: 1,
        planIntent: "unified_day",
        time: {
            nowIso: new Date(nowMs).toISOString(), timezone: TZ,
            horizonStartIso: slots[0].startIso, horizonEndIso: slots.at(-1).endIso, slotMinutes: 15, slots, freshness: fresh,
        },
        pv: {
            slots: slots.map(s => { const w = pv(Date.parse(s.startIso)); return { slot: s, forecastPowerW: w, observedPowerW: null, energyKwh: w / 4000 }; }),
            expectedDayEnergyKwh: null, previousExpectedDayEnergyKwh: null, biasCorrected: true, biasPct: 0, uncertainty: QOK, freshness: fresh,
        },
        prices: {
            slots: slots.map(s => ({ slot: s, importCtPerKwh: sc.price(Date.parse(s.startIso)), exportCtPerKwh: 7, gridImportAllowed: true })),
            uncertainty: QOK, freshness: fresh, source: "dynamic_tariff",
        },
        houseLoad: {
            slots: slots.map(s => { const w = houseW(Date.parse(s.startIso)); return { slot: s, forecastPowerW: w, observedPowerW: null, energyKwh: w / 4000 }; }),
            expectedDayEnergyKwh: null, uncertainty: QOK, freshness: fresh,
        },
        battery: {
            socPct, usableCapacityKwh: CAP, minSocPct: BUFFER, maxSocPct: 100,
            maxChargePowerW: MAX_W, maxDischargePowerW: 4600, chargeEfficiency: ETA, dischargeEfficiency: ETA,
            allowedModes: ["charge", "idle"], reserveSocPct: BUFFER, nightReserveKwh: 2.7, profileId: "sonnen_em",
            dischargeLiveSupported: false, passiveBatteryEnergyAvailable: true, requiredChargeEnergyKwh: null,
            endSocTargetPct: null, chargeDeadlineIso: null, gridChargeAllowed: true, uncertainty: QOK, freshness: fresh,
            wearCtPerKwh: 2, gentleGridCharge: true, cheapTopOff: sc.cheapTopOff ?? null,
        },
        wallbox: null,
        thermal: null,
        climate: null,
        otherFlex: [],
        contributionRevision: 1,
        globalMode: "balanced",
    };
}
let lastTicks = [];
function simulate(sc) {
    const ticks = [];
    lastTicks = ticks;
    const etaReal = sc.realEta ?? ETA;
    (0, daily_plan_1.resetBatteryDailyPlanCache)();
    let trueKwh = CAP * sc.socPct / 100;
    let atTopSince = null;
    const reported = (ms) => {
        const pct = trueKwh / CAP * 100;
        if (pct < 99)
            return Math.floor(pct);
        atTopSince ??= ms;
        return ms - atTopSince >= (sc.bmsHangMin ?? 0) * 60_000 && pct >= 99.95 ? 100 : 99;
    };
    let plan = null;
    let planAtMs = null;
    let dp = { holdUntil: "", topOffUntil: "", stop: null, target: null, beat: "" };
    let latch = null;
    let topOffLatched = false;
    let holdSinceMs = null;
    let lastMode = "normal";
    let entriesCache = null;
    const logs = new Map();
    const t0 = Date.parse(sc.startIso);
    const t1 = Date.parse(sc.endIso);
    const replan = (now) => {
        const next = (0, allocate_1.allocateUnifiedDayPlan)(plannerInput(sc, now, reported(now)));
        const frozen = (0, quarter_freeze_1.freezeCurrentQuarterAllocations)({
            previous: plan, previousCreatedAtMs: planAtMs, next, nowMs: now, vehicleConnected: null, unfreeze: false,
        }).plan;
        plan = frozen;
        planAtMs = now;
        entriesCache = null;
        const b = frozen.batteryPriceBridge;
        dp = {
            holdUntil: (0, battery_price_bridge_1.priceHoldUntilIso)(b, now),
            topOffUntil: (0, battery_price_bridge_1.priceTopOffUntilIso)(b, now),
            stop: (0, battery_price_bridge_1.priceChargeStopSocPct)(b, now),
            target: b?.usable && b.gridEnergyKwh > 0 ? b.targetSocPct : null,
            beat: new Date(now).toISOString(),
        };
    };
    for (let now = t0 - 120_000; now < t1; now += 30_000) {
        // Planung wie im Betrieb: 90 s vor jeder Viertelstunde und zusätzlich ein Zwischen-Replan mitten im Viertel.
        const inQ = ((now % Q) + Q) % Q;
        if (plan === null || inQ === Q - 90_000 || inQ === 6 * 60_000)
            replan(now);
        const soc = reported(now);
        entriesCache ??= (0, dispatch_bridge_1.buildUnifiedDispatchPublish)(plan).batteryEntries;
        const entries = entriesCache;
        const fresh = (0, direct_decide_1.pricePlanFresh)(dp.beat, now);
        const ctx = (0, daily_plan_1.resolveBatteryDailyPlanFromData)({
            now: new Date(now), timezone: TZ,
            meta: { status: "ready", date: (0, time_1.localDateKeyInTimezone)(new Date(planAtMs), TZ), revision: 1, validUntil: null, timezone: TZ },
            entries, dischargePresent: false, profile: PROFILE, limits: LIMITS, socPct: soc, topOffActive: false,
            targetSocFromIntent: fresh && dp.target != null && dp.target > 0 ? dp.target : null, governanceEnabled: true,
        });
        let intent;
        if ((0, direct_decide_1.priceHoldActiveNow)({ holdUntilIso: dp.holdUntil, heartbeatIso: dp.beat }, now) && !ctx.chargingAllowed && !ctx.legacyFallbackActive) {
            intent = (0, direct_decide_1.priceHoldIntent)(dp.holdUntil, dp.beat);
        }
        else {
            intent = (0, daily_plan_1.deviceIntentFromDailyPlan)(ctx, now);
        }
        const evW = sc.ev && now >= Date.parse(sc.ev.fromIso) && now < Date.parse(sc.ev.toIso) ? sc.ev.powerW : 0;
        const d = (0, direct_decide_1.decideDirectBattery)({
            nowMs: now, socPct: soc, intent, currentlyCharging: lastMode === "charge", planFresh: fresh,
            manual: { charge: false, statusDe: "Aus." }, topOffUntilIso: dp.topOffUntil, topOffLatched,
            chargeStopSocPct: dp.stop, planLatch: latch, holdSinceMs, evHold: evW >= 1000,
            holdSignals: { constraintHoldFresh: false, evChargeHold: false, holdPlanned: intent.action === "hold" && intent.source !== "price_bridge" },
            maxSocPct: 100, maxChargeW: MAX_W, gentle: true, ev: { powerW: evW, gridLimitW: sc.gridLimitW ?? 30_000 },
        });
        latch = d.planLatch;
        topOffLatched = d.topOffLatched;
        holdSinceMs = d.holdSinceMs;
        lastMode = d.mode;
        if (now >= t0) {
            const qs = Math.floor(now / Q) * Q;
            const act = plan.batteryPriceBridge?.usable ? plan.batteryPriceBridge.slotActions?.find(a => Date.parse(a.startIso) === qs) : undefined;
            let L = logs.get(qs);
            if (!L) {
                L = {
                    startMs: qs, local: new Date(qs).toLocaleTimeString("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }),
                    action: act?.action ?? "-", socEndPlan: act?.socEndPct ?? null, actions: new Set(), socEndsPlan: new Set(),
                    socStart: trueKwh / CAP * 100, socEnd: 0, gridKwh: 0, dischargeKwh: 0, modes: new Set(), topOff: false, reasons: new Set(), maxGridW: 0, ev: false,
                };
                logs.set(qs, L);
            }
            ticks.push({ ms: now, action: act?.action ?? "-", mode: d.mode, socPct: trueKwh / CAP * 100 });
            L.actions.add(act?.action ?? "-");
            L.socEndsPlan.add(act?.socEndPct ?? null);
            L.modes.add(d.mode);
            L.reasons.add(d.reasonDe.slice(0, 60));
            if (topOffLatched || dp.topOffUntil)
                L.topOff = true;
            // Sonnen-Nachbildung für 30 s
            const dtH = 30 / 3600;
            const pvKwh = (sc.pvW?.(now) ?? 0) / 1000 * dtH;
            const houseKwh = houseW(now) / 1000 * dtH;
            if (d.mode === "charge" && reported(now) < 100) {
                const stored = Math.min(d.chargeW / 1000 * dtH * etaReal, CAP - trueKwh);
                trueKwh += stored;
                L.gridKwh += stored / etaReal;
            }
            else {
                const net = houseKwh - pvKwh;
                if (net < 0)
                    trueKwh = Math.min(CAP, trueKwh - net * ETA);
                else if (d.mode === "normal" && trueKwh > CAP * BUFFER / 100) {
                    const out = Math.min(net / ETA, trueKwh - CAP * BUFFER / 100);
                    trueKwh -= out;
                    L.dischargeKwh += out * ETA;
                }
            }
            L.socEnd = trueKwh / CAP * 100;
            const batGridW = d.mode === "charge" ? d.chargeW : 0;
            const houseFromGridW = d.mode === "normal" && trueKwh > CAP * BUFFER / 100 ? 0 : Math.max(0, houseW(now) - (sc.pvW?.(now) ?? 0));
            L.maxGridW = Math.max(L.maxGridW, evW + batGridW + houseFromGridW);
            if (evW > 0)
                L.ev = true;
        }
    }
    return [...logs.values()].sort((a, b) => a.startMs - b.startMs);
}
function trace(logs) {
    return logs.map(l => `${l.local} plan=${[...l.actions].join("/")}${l.socEndPlan != null ? `→${l.socEndPlan}%` : ""} ist=${[...l.modes].join("/")} ${l.socStart.toFixed(1)}→${l.socEnd.toFixed(1)}% netz=${l.gridKwh.toFixed(2)} ent=${l.dischargeKwh.toFixed(2)}${l.ev ? ` auto netz max=${(l.maxGridW / 1000).toFixed(1)} kW` : ""}${process.env.SIM_DEBUG ? " | " + [...l.reasons].join(" ; ") : ""}`).join("\n");
}
/** Abweichungen Plan ↔ Ausführung je Viertelstunde. */
function mismatches(logs, tolHigh = 2, tolLow = 3) {
    const out = [];
    for (const l of logs) {
        const tag = `${l.local} (${l.action}${l.socEndPlan != null ? ` → ${l.socEndPlan} %` : ""})`;
        // „keine Preisrechnung“ (-) und „normal“ bedeuten beide Eigenverbrauch.
        const kinds = new Set([...l.actions].map(a => (a === "-" ? "normal" : a)));
        if (kinds.size > 1)
            out.push(`${tag}: Plan wechselt innerhalb der Viertelstunde (${[...l.actions].join("/")})`);
        if (l.topOff)
            continue; // Pflege-Volladung lädt bewusst durch — eigene Prüfung
        if (l.action === "grid_charge") {
            if (l.gridKwh < 0.02)
                out.push(`${tag}: Netzladen geplant, aber nicht geladen`);
            else if (l.socEndPlan != null && l.socEnd > l.socEndPlan + tolHigh)
                out.push(`${tag}: über das Ziel geladen (${l.socEnd.toFixed(1)} %)`);
            else if (l.socEndPlan != null && l.socEnd < l.socEndPlan - tolLow && l.socEndPlan < 99)
                out.push(`${tag}: Ziel deutlich verfehlt (${l.socEnd.toFixed(1)} %)`);
            if (l.dischargeKwh > 0.01)
                out.push(`${tag}: entladen trotz Netzladen`);
        }
        else if (l.action === "hold") {
            if (l.gridKwh > 0.02)
                out.push(`${tag}: geladen statt gehalten (${l.gridKwh.toFixed(2)} kWh)`);
            if (l.dischargeKwh > 0.01)
                out.push(`${tag}: entladen statt gehalten (${l.dischargeKwh.toFixed(2)} kWh)`);
        }
        else if (l.action === "normal") {
            if (l.gridKwh > 0.02)
                out.push(`${tag}: aus dem Netz geladen, obwohl nicht geplant (${l.gridKwh.toFixed(2)} kWh)`);
        }
    }
    return out;
}
/**
 * Aussetzer im Ladeblock: Innerhalb geplanter, zusammenhängender Netzlade-Viertelstunden darf die Steuerung nicht
 * „laden → etwas anderes → laden“ schalten (jeder Wechsel = Moduswechsel Manuell ↔ Eigenverbrauch an der Sonnen).
 */
function chargeGaps(ticks) {
    const out = [];
    let i = 0;
    while (i < ticks.length) {
        if (ticks[i].action !== "grid_charge") {
            i++;
            continue;
        }
        let j = i;
        while (j + 1 < ticks.length && ticks[j + 1].action === "grid_charge")
            j++;
        const block = ticks.slice(i, j + 1);
        const first = block.findIndex(t => t.mode === "charge");
        const last = block.map(t => t.mode).lastIndexOf("charge");
        if (first >= 0) {
            for (let k = first; k <= last; k++) {
                if (block[k].mode !== "charge") {
                    const at = new Date(block[k].ms).toLocaleTimeString("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
                    out.push(`${at}: Aussetzer im Ladeblock (${block[k].mode} bei ${block[k].socPct.toFixed(1)} %)`);
                    while (k <= last && block[k].mode !== "charge")
                        k++;
                }
            }
        }
        i = j + 1;
    }
    return out;
}
/** Hin- und Herschalten: Halten → Eigenverbrauch → Halten innerhalb einer Viertelstunde. */
function flapping(ticks) {
    const out = [];
    const byQ = new Map();
    for (const t of ticks) {
        const q = Math.floor(t.ms / Q);
        (byQ.get(q) ?? byQ.set(q, []).get(q)).push(t);
    }
    for (const [q, ts] of byQ) {
        let changes = 0;
        for (let i = 1; i < ts.length; i++)
            if (ts[i].mode !== ts[i - 1].mode)
                changes++;
        const holdToNormal = ts.some((t, i) => i > 0 && ts[i - 1].mode === "hold" && t.mode === "normal");
        if (changes > 1 && holdToNormal) {
            out.push(`${new Date(q * Q).toLocaleTimeString("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })}: ${changes} Moduswechsel in einer Viertelstunde (${ts.map(t => t.mode[0]).join("")})`);
        }
    }
    return out;
}
const day = (iso) => Date.parse(iso);
/** 27.12.: Nacht ~15,5–16 ct, Tag 19–25 ct, 28.12. sehr günstig (Akkudoktor 13–14 ct). */
const price2627 = (ms) => {
    const h = localHour(ms);
    const q = Math.floor((ms % H) / Q);
    if (ms < day("2026-12-27T05:00:00Z"))
        return 15.6 + [0.3, -0.1, 0.1, -0.2][q];
    if (ms < day("2026-12-27T23:00:00Z"))
        return h < 13 ? 19.5 + q * 0.1 : h < 19 ? 25.5 : 21;
    return h < 15 ? 13.5 + q * 0.1 : 22;
};
/** Typischer Wintertag: Nacht 16 ct, Morgenspitze 28 ct, Mittag 24 ct, Abend 33 ct. */
const priceWinter = (ms) => {
    const h = localHour(ms);
    const q = Math.floor((ms % H) / Q);
    const base = h < 5 ? 16 : h < 6 ? 18 : h < 9 ? 28 : h < 16 ? 24 : h < 21 ? 33 : 22;
    return base + [0, 0.2, -0.1, 0.1][q];
};
/** 24.12.: sehr günstige Nacht (15,6–17 ct) → Pflege-Volladung vorziehen. */
const HOURLY_24 = [17.2, 16.6, 15.8, 15.7, 15.6, 16.1, 15.9, 17.8, 23.8, 26.4, 26.2, 25.9, 26.5, 27.5, 28.7, 30.8, 32.0, 32.5, 32.0, 31.7, 31.8, 31.6, 31.8, 31.1];
const price24 = (ms) => {
    const h = localHour(ms);
    if (ms >= day("2026-12-23T23:00:00Z") && ms < day("2026-12-24T23:00:00Z"))
        return HOURLY_24[h] + [0, 0.1, -0.1, 0.2][Math.floor((ms % H) / Q)];
    return h < 7 ? 20 : 28;
};
const pvWinter = (ms) => {
    const h = localHour(ms);
    return h >= 10 && h < 15 ? 600 : 0;
};
const SCENARIOS = [
    { name: "Nacht 26./27.12.: kleine Nachladung, Montag billig", startIso: "2026-12-26T23:00:00Z", endIso: "2026-12-27T16:00:00Z", socPct: 9.5, price: price2627, pvW: pvWinter },
    { name: "27.12. ab 07:00 Uhr (18 %, Nachladung auf 22 %)", startIso: "2026-12-27T06:00:00Z", endIso: "2026-12-27T16:00:00Z", socPct: 18.4, price: price2627, pvW: pvWinter },
    { name: "Wintertag: Nachtladung für die Abendspitze", startIso: "2026-12-28T21:00:00Z", endIso: "2026-12-29T21:00:00Z", socPct: 20, price: priceWinter, pvW: pvWinter },
    { name: "Wintertag halb voll: halten bis zur Spitze", startIso: "2026-12-29T03:00:00Z", endIso: "2026-12-29T21:00:00Z", socPct: 60, price: priceWinter, pvW: pvWinter },
];
(0, node_test_1.describe)("Tagessimulation: Plan und Ausführung stimmen je Viertelstunde überein", () => {
    (0, node_test_1.beforeEach)(() => (0, daily_plan_1.resetBatteryDailyPlanCache)());
    for (const sc of SCENARIOS) {
        (0, node_test_1.it)(sc.name, () => {
            const logs = simulate(sc);
            const bad = [...mismatches(logs), ...chargeGaps(lastTicks), ...flapping(lastTicks)];
            strict_1.default.deepEqual(bad, [], `${bad.join("\n")}\n--- Verlauf ---\n${trace(logs)}`);
        });
    }
    (0, node_test_1.it)("Pflege-Volladung 24.12.: ein Ladeblock bis 100 %, danach halten (BMS hängt 110 min bei 99 %)", () => {
        const sc = {
            name: "topoff", startIso: "2026-12-24T00:45:00Z", endIso: "2026-12-24T09:00:00Z", socPct: 10,
            price: price24, cheapTopOff: { daysRemaining: 7, intervalDays: 20 }, bmsHangMin: 110,
        };
        const logs = simulate(sc);
        const t = trace(logs);
        // Hauptblock in der billigen Nacht (bis 06:00 Uhr); ein kleines Nachladen danach ist eine eigene Entscheidung.
        const night = logs.filter(l => l.startMs < day("2026-12-24T05:00:00Z"));
        const charging = night.map(l => l.gridKwh > 0.02);
        const first = charging.indexOf(true);
        const last = charging.lastIndexOf(true);
        strict_1.default.ok(first >= 0, `lädt überhaupt:\n${t}`);
        strict_1.default.ok(charging.slice(first, last + 1).every(Boolean), `ohne Lücke:\n${t}`);
        strict_1.default.ok(night[last].socEnd >= 99.9, `bis 100 %:\n${t}`);
        const afterStart = night.slice(first);
        strict_1.default.ok(afterStart.every(l => l.dischargeKwh < 0.01), `kein Entladen bei billigem Strom nach Ladebeginn:\n${t}`);
        strict_1.default.deepEqual(mismatches(logs), [], t);
    });
    // Auto lädt in der Nacht aus dem Netz (Grid Rewards / Sofortladen), Batterie soll laut Plan laden.
    const evNight = { fromIso: "2026-12-28T23:30:00Z", toIso: "2026-12-29T03:30:00Z" };
    for (const c of [
        { powerW: 11_000, limitW: 30_000, name: "Auto 11 kW, Hausanschluss 30 kW" },
        { powerW: 22_000, limitW: 30_000, name: "Auto 22 kW, Hausanschluss 30 kW" },
        { powerW: 11_000, limitW: 14_000, name: "Auto 11 kW, knappe Grenze 14 kW" },
        { powerW: 13_500, limitW: 14_000, name: "Auto 13,5 kW, Grenze 14 kW (kein Platz für die Batterie)" },
    ]) {
        (0, node_test_1.it)(`Auto und Batterie laden gleichzeitig: ${c.name} — Grenze nie überschritten`, () => {
            const logs = simulate({
                name: c.name, startIso: "2026-12-28T21:00:00Z", endIso: "2026-12-29T16:00:00Z", socPct: 20,
                price: priceWinter, pvW: pvWinter, ev: { ...evNight, powerW: c.powerW }, gridLimitW: c.limitW,
            });
            const t = trace(logs);
            if (process.env.SIM_DEBUG)
                console.log(`### ${c.name}\n${t}`);
            const over = logs.filter(l => l.maxGridW > c.limitW);
            strict_1.default.deepEqual(over.map(l => `${l.local}: ${(l.maxGridW / 1000).toFixed(1)} kW`), [], `Hausanschluss überschritten:\n${t}`);
            // Während das Auto lädt, entlädt die Hausbatterie nie ins Netz-Laden des Autos.
            const evDischarge = logs.filter(l => l.ev && l.dischargeKwh > 0.01);
            strict_1.default.deepEqual(evDischarge.map(l => l.local), [], `Batterie entlädt, während das Auto lädt:\n${t}`);
            // Wenn genug Platz ist: Batterie lädt trotzdem wie geplant (Abweichungsprüfung wie oben).
            if (c.limitW - c.powerW - 1500 >= MAX_W)
                strict_1.default.deepEqual(mismatches(logs), [], t);
            else
                strict_1.default.ok(logs.filter(l => l.ev).every(l => !l.modes.has("normal")), `nie Eigenverbrauch, solange das Auto lädt:\n${t}`);
        });
    }
    // Echte Batterie lädt besser/schlechter als gerechnet (Nacht 27./28.12.: Aussetzer an jedem Viertelwechsel).
    for (const realEta of [0.97, 0.88]) {
        for (const sc of SCENARIOS) {
            (0, node_test_1.it)(`Ladeblock ohne Aussetzer, Batterie-Wirkungsgrad ${realEta} statt ${ETA}: ${sc.name}`, () => {
                const logs = simulate({ ...sc, realEta });
                const gaps = chargeGaps(lastTicks);
                strict_1.default.deepEqual(gaps, [], `${gaps.join("\n")}\n--- Verlauf ---\n${trace(logs)}`);
                // Nichts entladen in Lade-/Halte-Vierteln, nichts ungeplant laden (Ziel-Toleranz größer, weil die Batterie abweicht).
                const bad = mismatches(logs, 4, 8).filter(m => !/Ziel deutlich verfehlt|über das Ziel/.test(m) || /über das Ziel/.test(m));
                strict_1.default.deepEqual(bad, [], `${bad.join("\n")}\n${trace(logs)}`);
            });
        }
    }
    (0, node_test_1.it)("Nacht 27./28.12. nachgestellt: 8 kWh am Stück, Batterie lädt besser als gerechnet", () => {
        const logs = simulate({
            name: "28.12.", startIso: "2026-12-28T00:00:00Z", endIso: "2026-12-28T08:00:00Z", socPct: 14,
            price: (ms) => { const h = localHour(ms); return h < 7 ? 15.3 + (h < 2 ? 0.3 : 0) : h < 16 ? 18 : 24.3; },
            pvW: pvWinter, realEta: 0.97,
        });
        const gaps = chargeGaps(lastTicks);
        strict_1.default.deepEqual(gaps, [], `${gaps.join("\n")}\n${trace(logs)}`);
    });
    for (const realEta of [0.97, 0.88]) {
        (0, node_test_1.it)(`Pflege-Volladung lädt bis 100 % durch, Batterie-Wirkungsgrad ${realEta} (BMS hängt 110 min bei 99 %)`, () => {
            const logs = simulate({
                name: "topoff", startIso: "2026-12-24T00:45:00Z", endIso: "2026-12-24T09:00:00Z", socPct: 10,
                price: price24, cheapTopOff: { daysRemaining: 7, intervalDays: 20 }, bmsHangMin: 110, realEta,
            });
            const t = trace(logs);
            const night = logs.filter(l => l.startMs < day("2026-12-24T05:00:00Z"));
            const charging = night.map(l => l.gridKwh > 0.02);
            const first = charging.indexOf(true);
            const last = charging.lastIndexOf(true);
            strict_1.default.ok(first >= 0 && charging.slice(first, last + 1).every(Boolean), `ein Block ohne Lücke:\n${t}`);
            strict_1.default.ok(night[last].socEnd >= 99.9, `bis 100 %:\n${t}`);
            strict_1.default.deepEqual(chargeGaps(lastTicks), [], t);
        });
    }
    (0, node_test_1.it)("Tageswechsel um Mitternacht: Halten bleibt, kein Rückfall auf Eigenverbrauch (29./30.12.)", () => {
        const logs = simulate({
            name: "Mitternacht", startIso: "2026-12-29T21:00:00Z", endIso: "2026-12-30T02:00:00Z", socPct: 71,
            // abends teuer, ab Mitternacht günstig, am nächsten Abend wieder teuer → halten über Mitternacht
            price: (ms) => { const h = localHour(ms); return h >= 22 || h < 7 ? 16 + (Math.floor((ms % H) / Q) % 2) * 0.1 : 30; },
            pvW: pvWinter,
        });
        const midnight = logs.filter(l => l.startMs >= day("2026-12-29T23:00:00Z") && l.startMs < day("2026-12-29T23:30:00Z"));
        const t = trace(logs);
        strict_1.default.ok(midnight.every(l => l.dischargeKwh < 0.01), `entlädt nach Mitternacht:\n${t}`);
        strict_1.default.ok(midnight.every(l => !l.reasons.has("Daily Plan Datum")), t);
    });
});

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CHARGE_TARGET_TOLERANCE_PCT = void 0;
exports.pricePlanFresh = pricePlanFresh;
exports.priceHoldActiveNow = priceHoldActiveNow;
exports.priceHoldIntent = priceHoldIntent;
exports.decideDirectBattery = decideDirectBattery;
const evcc_output_1 = require("./evcc_output");
const direct_output_1 = require("./direct_output");
/** Preisrechnung frisch (Herzschlag < 30 min)? */
function pricePlanFresh(heartbeatIso, nowMs) {
    const beat = Date.parse(heartbeatIso ?? "");
    return Number.isFinite(beat) && beat <= nowMs && nowMs - beat < 30 * 60_000;
}
/** Halten laut Preisrechnung aktiv (Halte-Ende in der Zukunft, Plan frisch)? */
function priceHoldActiveNow(s, nowMs) {
    const end = Date.parse(s.holdUntilIso ?? "");
    return Number.isFinite(end) && nowMs < end && pricePlanFresh(s.heartbeatIso, nowMs);
}
/** Halte-Absicht der Preisrechnung als Geräte-Intent (wie in der Laufzeit). */
function priceHoldIntent(holdUntilIso, heartbeatIso) {
    return {
        requestId: `price-bridge-${holdUntilIso}`, action: "hold", targetSocPct: null, maxChargeW: 0, maxDischargeW: 0,
        energySource: "any", validFrom: null, validUntil: holdUntilIso,
        issuedAt: heartbeatIso, reason: "Preisbrücke: Entladung bis zur Hochpreisphase aussetzen",
        source: "price_bridge",
    };
}
/**
 * Während einer laufenden Netzladung darf der Ladestand das Ziel um so viel überschreiten, bevor gestoppt wird.
 * Ob am Ende 94, 95 oder 96 % stehen, ist egal — ein Stopp mitten im Block heißt dagegen jedes Mal Moduswechsel
 * Manuell ↔ Eigenverbrauch an der Sonnen (Nacht 27./28.12.). Die Menge je Viertelstunde begrenzt die Ladeleistung.
 */
exports.CHARGE_TARGET_TOLERANCE_PCT = 2;
function decideDirectBattery(rawInput) {
    const charging = rawInput.currentlyCharging;
    const tol = (v) => (v == null ? (v ?? null) : Math.min(100, v + (charging ? exports.CHARGE_TARGET_TOLERANCE_PCT : 0)));
    const input = {
        ...rawInput,
        chargeStopSocPct: tol(rawInput.chargeStopSocPct),
        intent: { ...rawInput.intent, targetSocPct: tol(rawInput.intent.targetSocPct) },
    };
    const soc = input.socPct;
    let planLatch = input.planLatch;
    let mode = "normal";
    let reasonDe;
    let evChargeShareLimited = false;
    const planWantsCharge = (0, evcc_output_1.decideEvccBatteryMode)({ intent: input.intent, externalAuthority: false, socPct: soc, currentlyCharging: input.currentlyCharging }).mode === "charge";
    const topOff = (0, direct_output_1.topOffChargeThrough)({
        untilIso: input.topOffUntilIso,
        planFresh: input.planFresh,
        nowMs: input.nowMs,
        socPct: soc,
        planWantsCharge,
        latched: input.topOffLatched,
    });
    const holdReason = (0, direct_output_1.planHoldReasonDe)(input.holdSignals);
    if (input.manual.charge) {
        mode = "charge";
        reasonDe = `Manuelles Netzladen (VIS): ${input.manual.statusDe}`;
        planLatch = null;
    }
    else if (topOff.charge && !input.evHold) {
        planLatch = null;
        mode = "charge";
        reasonDe = topOff.reasonDe;
    }
    else if ((input.evHold || holdReason !== null) && (planWantsCharge || topOff.charge)) {
        // Auto lädt/wartet UND der Plan will die Batterie aus dem Netz laden: beides gleichzeitig.
        // Hold sperrt nur das Entladen — Laden bleibt erlaubt (Leistung begrenzt durch Hausanschluss).
        planLatch = null;
        mode = "charge";
        evChargeShareLimited = input.evHold;
        reasonDe = input.evHold
            ? "Auto lädt, Batterie wird laut Plan trotzdem aus dem Netz geladen."
            : topOff.charge ? topOff.reasonDe : "Netzladen laut Plan (Halten sperrt nur das Entladen).";
    }
    else if (input.evHold) {
        planLatch = null;
        mode = "hold";
        reasonDe = "Auto lädt aus dem Netz — Hausbatterie wird gehalten.";
    }
    else if (holdReason !== null) {
        planLatch = null;
        mode = "hold";
        reasonDe = holdReason;
    }
    else {
        const d = (0, evcc_output_1.decideEvccBatteryMode)({
            intent: input.intent,
            externalAuthority: false,
            socPct: soc,
            currentlyCharging: input.currentlyCharging,
        });
        // Netzladen geplant, Ladeziel aber schon erreicht: halten, nicht entladen — die Viertelstunde ist
        // zum Laden bei billigem Strom gedacht (Tagessimulation: sonst kurz Eigenverbrauch bei 15 ct).
        const gridChargeIntent = input.intent.action === "grid_charge" ||
            (input.intent.action === "charge" && input.intent.energySource === "grid");
        const targetReachedHold = d.mode === null && gridChargeIntent;
        const planMode = d.mode === "charge" ? "charge" : d.mode === "hold" || targetReachedHold ? "hold" : "normal";
        const planReason = targetReachedHold
            ? `${d.reasonDe.replace(/ — evcc-Modus „[^“]*“\.?/, "")} — Batterie wird gehalten.`
            : d.reasonDe.replace(/ — evcc-Modus „[^“]*“\.?/, ".").replace("evcc und Batterie laufen", "Batterie läuft");
        const latched = (0, direct_output_1.latchPlanMode)(planLatch, input.nowMs, { mode: planMode, reasonDe: planReason });
        planLatch = latched.latch;
        mode = latched.mode;
        reasonDe = latched.reasonDe;
    }
    if (mode === "charge" && !input.manual.charge && !topOff.charge &&
        (0, direct_output_1.planChargeStopReached)({ stopSocPct: input.chargeStopSocPct, socPct: soc, planFresh: input.planFresh })) {
        mode = "hold";
        planLatch = null;
        reasonDe = `Ladeziel erreicht (${Math.round(rawInput.chargeStopSocPct)} %) — Netzladen beendet, Batterie wird gehalten.`;
    }
    if (mode === "charge" && soc != null && soc >= input.maxSocPct) {
        mode = "normal";
        reasonDe = `Obergrenze ${Math.round(input.maxSocPct)} % erreicht — kein Netzladen.`;
    }
    let chargeW = mode === "charge"
        ? (0, direct_output_1.plannedChargeW)({
            curveW: (0, direct_output_1.directChargePowerW)({ maxChargeW: input.maxChargeW, socPct: soc, gentle: input.gentle }),
            plannedW: input.intent.maxChargeW ?? null,
            fromPlan: !input.manual.charge && !topOff.charge,
        })
        : 0;
    if (mode === "charge" && evChargeShareLimited) {
        chargeW = (0, direct_output_1.chargeWithEvW)({ chargeW, evPowerW: input.ev.powerW, gridLimitW: input.ev.gridLimitW });
        if (chargeW <= 0) {
            mode = "hold";
            reasonDe = "Auto lädt, für die Batterie bleibt am Hausanschluss nichts übrig — Hausbatterie wird gehalten.";
        }
    }
    if (mode === "charge" && chargeW <= 0) {
        mode = "normal";
        reasonDe = "Keine maximale Ladeleistung eingestellt — kein Netzladen.";
    }
    // Halten → Eigenverbrauch höchstens an der Viertelstundengrenze: Wurde in dieser Viertelstunde auf Halten
    // geschaltet, bleibt es bis zu ihrem Ende dabei (30.12., 08:46–08:58: fünfmal Puffer 82 % ↔ 10 %).
    // Halten sperrt nur das Entladen — Wechsel ins Halten und ins Laden bleiben jederzeit möglich.
    const q = (ms) => Math.floor(ms / 900_000);
    const holdSince = rawInput.holdSinceMs ?? null;
    if (mode === "normal" && holdSince != null && q(holdSince) === q(input.nowMs) && !input.manual.charge) {
        mode = "hold";
        reasonDe = "Halten bis zum Ende der Viertelstunde (kein Hin- und Herschalten).";
    }
    const holdSinceMs = mode === "hold" ? (holdSince ?? input.nowMs) : null;
    return { mode, chargeW, reasonDe, planLatch, topOffLatched: topOff.latched, holdSinceMs };
}

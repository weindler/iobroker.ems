"use strict";
/**
 * Schreibweg „Sonnen direkt“ für die Hausbatterie (ersetzt den evcc-Batteriemodus).
 *
 * - Laden aus dem Netz: erst EM_OperatingMode = Manuell, danach control.charge = Watt.
 *   Der Wert bleibt im Handbetrieb stehen, bis er geändert oder der Modus zurückgestellt wird.
 *   Mit „Schonendes Netzladen“ folgt die Leistung einer Ladekurve nach Ladestand.
 * - Halten: Eigenverbrauch (Modus 2) und Backup-Puffer (EM_USOC) = Ladestand. Steigt der Ladestand
 *   durch PV, wird der Puffer nachgezogen (nie nach unten) — die Batterie entlädt nicht, PV lädt weiter.
 * - Normal: Eigenverbrauch und Backup-Puffer = Normalwert (10 %).
 *
 * control.charge / control.discharge werden beim Zurückstellen bewusst NICHT auf 0 gesetzt:
 * im Eigenverbrauch verfällt der Wert ohnehin, ein zusätzlicher Write wäre unnötig.
 * Alles wird über Rücklesen abgeglichen: weicht das Gerät ab (z. B. nach dem täglichen
 * Neustart der Sonnen), wird der Sollzustand erneut geschrieben — mit Mindestabstand.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PLANNED_CHARGE_MIN_W = exports.PLAN_MODE_SLOT_MS = exports.DIRECT_OUTPUT_INITIAL = exports.BACKUP_BUFFER_MIN_PCT = exports.DIRECT_SYNC_MAX_AGE_MS = exports.DIRECT_RECONNECT_GRACE_MS = exports.DIRECT_REWRITE_MIN_MS = void 0;
exports.gentleChargeFactor = gentleChargeFactor;
exports.directChargePowerW = directChargePowerW;
exports.estimateChargeMinutes = estimateChargeMinutes;
exports.planDirectOutputStep = planDirectOutputStep;
exports.evGridChargeNeedsHold = evGridChargeNeedsHold;
exports.planHoldReasonDe = planHoldReasonDe;
exports.chargeWithEvW = chargeWithEvW;
exports.sonnenPrefixFromStateId = sonnenPrefixFromStateId;
exports.sonnenDeviceFault = sonnenDeviceFault;
exports.latchPlanMode = latchPlanMode;
exports.topOffChargeThrough = topOffChargeThrough;
exports.plannedChargeW = plannedChargeW;
exports.planChargeStopReached = planChargeStopReached;
/** Mindestabstand zwischen zwei Writes auf denselben Datenpunkt. */
exports.DIRECT_REWRITE_MIN_MS = 30_000;
/** Nach dem Wiederverbinden der Sonnen erst kurz abwarten, bis die Werte wieder stimmen. */
exports.DIRECT_RECONNECT_GRACE_MS = 45_000;
/** Ältere Sonnen-Daten gelten als „nicht erreichbar“. */
exports.DIRECT_SYNC_MAX_AGE_MS = 120_000;
/** Untergrenze für den Backup-Puffer — EMS schreibt nie weniger. */
exports.BACKUP_BUFFER_MIN_PCT = 10;
/**
 * Ladekurve „Schonendes Netzladen“ (Anteil der maximalen Ladeleistung je Ladestand).
 * 0–5 % → 20 %, 5–10 % → 50 %, 10–90 % → 100 %, 90–95 % → 50 %, 95–98 % → 30 %, 98–100 % → 20 %.
 */
function gentleChargeFactor(socPct) {
    if (socPct == null || !Number.isFinite(socPct))
        return 0.5;
    if (socPct < 5)
        return 0.2;
    if (socPct < 10)
        return 0.5;
    if (socPct < 90)
        return 1;
    if (socPct < 95)
        return 0.5;
    if (socPct < 98)
        return 0.3;
    return 0.2;
}
/** Ladeleistung (W) für den Ladestand; die maximale Ladeleistung aus dem Admin ist harte Obergrenze. */
function directChargePowerW(input) {
    const max = Math.max(0, Math.round(input.maxChargeW));
    if (max <= 0)
        return 0;
    const factor = input.gentle ? gentleChargeFactor(input.socPct) : 1;
    return Math.min(max, Math.max(100, Math.round((max * factor) / 10) * 10));
}
/**
 * Ladedauer (Minuten) von socFrom bis socTo mit Ladekurve, bei nutzbarer Kapazität capacityKwh.
 * Rechnet in 1-%-Schritten; Wirkungsgrad optional (Netzseite → Batterie).
 */
function estimateChargeMinutes(input) {
    const from = Math.max(0, Math.min(100, input.socFromPct));
    const to = Math.max(0, Math.min(100, input.socToPct));
    if (to <= from || input.capacityKwh <= 0 || input.maxChargeW <= 0)
        return 0;
    const eff = input.efficiency && input.efficiency > 0 && input.efficiency <= 1 ? input.efficiency : 1;
    const kwhPerPct = input.capacityKwh / 100;
    let minutes = 0;
    for (let s = Math.floor(from); s < Math.ceil(to); s++) {
        const w = directChargePowerW({ maxChargeW: input.maxChargeW, socPct: s, gentle: input.gentle });
        minutes += ((kwhPerPct / eff) / (w / 1000)) * 60;
    }
    return Math.round(minutes);
}
exports.DIRECT_OUTPUT_INITIAL = {
    holdBufferPct: null,
    lastWriteMs: {},
    liveOwned: false,
    lastMode: "normal",
    offlineSinceMs: null,
    reconnectedAtMs: null,
};
function clampBuffer(p, normal) {
    return Math.max(Math.max(exports.BACKUP_BUFFER_MIN_PCT, 0), Math.min(100, Math.round(Number.isFinite(p) ? p : normal)));
}
/**
 * Reine Ablaufentscheidung: welcher Write ist jetzt nötig, damit das Gerät dem Sollzustand entspricht?
 * Pro Aufruf höchstens ein Write — Reihenfolge immer erst Modus, dann Wert.
 */
function planDirectOutputStep(desiredIn, actual, cfg, state, nowMs) {
    const next = { ...state, lastWriteMs: { ...state.lastWriteMs } };
    let restartEpisode = null;
    // Erreichbarkeit / Neustart der Sonnen.
    if (!actual.reachable) {
        if (next.offlineSinceMs == null)
            next.offlineSinceMs = nowMs;
        return { writes: [], next, noteDe: "Sonnen nicht erreichbar (z. B. täglicher Neustart) — EMS schreibt nichts.", restartEpisode };
    }
    if (next.offlineSinceMs != null) {
        restartEpisode = { startMs: next.offlineSinceMs, endMs: nowMs };
        next.offlineSinceMs = null;
        next.reconnectedAtMs = nowMs;
    }
    if (next.reconnectedAtMs != null && nowMs - next.reconnectedAtMs < exports.DIRECT_RECONNECT_GRACE_MS) {
        return { writes: [], next, noteDe: "Sonnen wieder erreichbar — kurze Wartezeit, dann Abgleich.", restartEpisode };
    }
    const normalBuffer = clampBuffer(cfg.normalBackupBufferPct, exports.BACKUP_BUFFER_MIN_PCT);
    // Bei Störung nur noch zurück in den Eigenverbrauch, kein Laden, kein Halten.
    const desired = actual.deviceFault
        ? { mode: "normal", chargeW: 0, reasonDe: "Störung an der Batterie — nur Eigenverbrauch." }
        : desiredIn;
    // Halte-Puffer beim Eintritt festlegen, beim Verlassen vergessen.
    if (desired.mode === "hold") {
        // Abgerundet: Der Puffer darf nie über dem Ladestand liegen, sonst lädt die Sonnen bis dahin aus dem Netz.
        const socBuf = clampBuffer(actual.socPct != null ? Math.floor(actual.socPct) : normalBuffer, normalBuffer);
        if (next.holdBufferPct == null || state.lastMode !== "hold") {
            next.holdBufferPct = socBuf;
        }
        else if (actual.socPct != null && socBuf > next.holdBufferPct) {
            // Puffer nachziehen: lädt PV die Batterie beim Halten weiter, wird auch die neue Energie gehalten.
            next.holdBufferPct = socBuf;
        }
        else if (actual.socPct != null && socBuf < next.holdBufferPct) {
            /*
             * Ladestand liegt unter dem Halte-Puffer (z. B. entladen, bevor der Puffer bestätigt war):
             * Puffer auf den Ladestand senken. Das gibt keine Entladung frei (Puffer = Ladestand),
             * verhindert aber, dass die Sonnen bis zum alten Puffer aus dem Netz nachlädt (Fall 19.12.: 57 % bei 55 %).
             */
            next.holdBufferPct = socBuf;
        }
    }
    else {
        next.holdBufferPct = null;
    }
    next.lastMode = desired.mode;
    const canWrite = (kind) => {
        const last = next.lastWriteMs[kind];
        return last == null || nowMs - last >= exports.DIRECT_REWRITE_MIN_MS;
    };
    const write = (kind, value, noteDe) => {
        next.lastWriteMs[kind] = nowMs;
        return { writes: [{ kind, value }], next, noteDe, restartEpisode };
    };
    const wait = (noteDe) => ({ writes: [], next, noteDe, restartEpisode });
    if (desired.mode === "charge") {
        if (actual.modeValue !== cfg.manualModeValue) {
            return canWrite("operating_mode")
                ? write("operating_mode", cfg.manualModeValue, "Netzladen: Sonnen auf Handbetrieb stellen.")
                : wait("Netzladen: warte auf Bestätigung Handbetrieb.");
        }
        const w = Math.max(0, Math.round(desired.chargeW));
        // `control.charge` ist ein Befehl, kein Messwert. Er gilt nur, wenn er NACH dem letzten Moduswechsel
        // bzw. Sonnen-Neustart gesendet wurde — sonst ist der stehende Wert (z. B. 4200 W von gestern) alt.
        const cmdAt = actual.chargeSetpointAtMs ?? null;
        const newerThan = Math.max(actual.modeChangedMs ?? 0, next.reconnectedAtMs ?? 0);
        const commandStale = cmdAt != null && cmdAt < newerThan;
        if (actual.chargeSetpointW == null || Math.abs(actual.chargeSetpointW - w) >= 1 || commandStale) {
            return canWrite("charge_power")
                ? write("charge_power", w, `Netzladen mit ${w} W.`)
                : wait(`Netzladen: warte auf Bestätigung ${w} W.`);
        }
        return wait(`Netzladen läuft mit ${w} W.`);
    }
    // hold / normal: immer Eigenverbrauch.
    if (actual.modeValue !== cfg.selfModeValue) {
        return canWrite("operating_mode")
            ? write("operating_mode", cfg.selfModeValue, "Sonnen zurück auf Eigenverbrauch.")
            : wait("Warte auf Bestätigung Eigenverbrauch.");
    }
    const buffer = desired.mode === "hold" ? (next.holdBufferPct ?? normalBuffer) : normalBuffer;
    if (actual.backupBufferPct == null || Math.round(actual.backupBufferPct) !== buffer) {
        return canWrite("backup_buffer")
            ? write("backup_buffer", buffer, desired.mode === "hold" ? `Halten: Backup-Puffer auf ${buffer} %.` : `Backup-Puffer zurück auf ${buffer} %.`)
            : wait(`Warte auf Bestätigung Backup-Puffer ${buffer} %.`);
    }
    return wait(desired.mode === "hold" ? `Batterie wird gehalten (Puffer ${buffer} %).` : "Normalbetrieb (Eigenverbrauch).");
}
/**
 * Soll die Batterie wegen Schnellladens des Autos aus dem Netz gehalten werden?
 * Nur wenn das Auto wirklich lädt und der Konflikt Netzladen betrifft (jetzt-Modus, Boost,
 * Tibber Grid Rewards / externe Steuerung, EMS-Netzladen) — PV-Überschussladen bleibt frei.
 */
function evGridChargeNeedsHold(input) {
    if (!input.evConflict)
        return false;
    const p = input.evChargePowerW ?? 0;
    return input.evCharging || p >= 1000;
}
/**
 * Sagt Planung oder Wallbox „Batterie halten“ (Constraint, Wallbox-Hold für EV-Laden wie
 * Tibber Grid Rewards, Hold-Absicht), muss die direkte Steuerung das auch schreiben — unabhängig
 * davon, ob das Auto schon lädt. Liefert den Grund oder null (kein Hold).
 */
function planHoldReasonDe(input) {
    if (input.evChargeHold)
        return "Fahrzeugladung (z. B. Tibber Grid Rewards) vorgesehen — Hausbatterie wird gehalten.";
    if (input.constraintHoldFresh)
        return "Plan: Batterie halten — Hausbatterie wird gehalten.";
    if (input.holdPlanned)
        return "Plan: Batterie halten — Hausbatterie wird gehalten.";
    return null;
}
/**
 * Ladeleistung der Batterie, wenn gleichzeitig das Auto aus dem Netz lädt: begrenzt auf das, was
 * der Hausanschluss nach Auto und Haus-Reserve noch hergibt. Ohne bekannte Grenze keine Kürzung.
 * Unter 300 W lohnt sich Laden nicht → 0.
 */
function chargeWithEvW(input) {
    if (input.gridLimitW == null || input.gridLimitW <= 0)
        return Math.max(0, Math.round(input.chargeW));
    const free = input.gridLimitW - Math.max(0, input.evPowerW ?? 0) - (input.houseReserveW ?? 1500);
    const w = Math.min(input.chargeW, Math.floor(free / 10) * 10);
    return w < 300 ? 0 : Math.max(0, w);
}
/** Sonnen-Instanz (z. B. „sonnen.0“) aus einem gemappten Datenpunkt ableiten. */
function sonnenPrefixFromStateId(stateId) {
    const parts = String(stateId ?? "").trim().split(".");
    return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : "";
}
/** Störung aus den Sonnen-Datenpunkten ableiten (unbekannt = keine Störung). */
function sonnenDeviceFault(input) {
    const dc = typeof input.dcShutdownReason === "string" ? input.dcShutdownReason.trim() : "";
    const sys = typeof input.systemStatus === "string" ? input.systemStatus.trim() : "";
    if (dc && dc.toLowerCase() !== "running")
        return true;
    if (sys && sys.toLowerCase() !== "ongrid")
        return true;
    return false;
}
/** Tibber-Preise wechseln viertelstündlich — Halten/Normal soll höchstens einmal je Viertelstunde wechseln. */
exports.PLAN_MODE_SLOT_MS = 15 * 60_000;
/**
 * Höchstens ein Wechsel zwischen „hold“ und „normal“ je Viertelstunde (Tibber-Raster). Der erste
 * Wechsel in einer Viertelstunde gilt sofort — auch wenn der Plan ihn erst ein paar Minuten nach
 * Viertelstunden-Beginn meldet. Erst ein zweiter Wechsel in derselben Viertelstunde wird bis zur
 * nächsten aufgeschoben. Laden beginnt oder endet sofort (Ziel-SOC, Obergrenze).
 */
function latchPlanMode(prev, nowMs, wanted) {
    const slot = Math.floor(nowMs / exports.PLAN_MODE_SLOT_MS);
    const holdNormal = (m) => m === "hold" || m === "normal";
    if (!prev) {
        return { mode: wanted.mode, reasonDe: wanted.reasonDe, latch: { ...wanted, changedSlot: -1 } };
    }
    if (prev.mode === wanted.mode) {
        return { mode: wanted.mode, reasonDe: wanted.reasonDe, latch: { ...wanted, changedSlot: prev.changedSlot } };
    }
    // Sperre nur gegen Hin-und-her zwischen halten und normal — nicht nach dem Ende einer Ladung:
    // Endet das Laden zur vollen Viertelstunde und die erste Entscheidung danach war „normal“, darf „halten“
    // noch in derselben Viertelstunde folgen (sonst entlädt die Batterie 15 Minuten bei billigem Strom).
    const flapGuard = prev.changedFrom === undefined || holdNormal(prev.changedFrom);
    if (flapGuard && holdNormal(prev.mode) && holdNormal(wanted.mode) && prev.changedSlot === slot) {
        const nextMs = (slot + 1) * exports.PLAN_MODE_SLOT_MS;
        const hm = new Date(nextMs).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
        return {
            mode: prev.mode,
            reasonDe: `${prev.reasonDe} Wechsel erst zur nächsten Viertelstunde (${hm} Uhr).`,
            latch: prev,
        };
    }
    return { mode: wanted.mode, reasonDe: wanted.reasonDe, latch: { ...wanted, changedSlot: slot, changedFrom: prev.mode } };
}
/**
 * Pflege-Volladung: Ab der ersten geplanten Ladeviertelstunde ohne Unterbrechung durchladen, bis das BMS
 * 100 % meldet (es steht oft lange bei 99 % und gleicht die Zellen aus) oder die Frist der Preisrechnung
 * endet. Sonst entstünden Lücken (Rechnung legt den Rest in die billigste spätere Viertelstunde) und die
 * Batterie entlüde in der Pause bei billigem Strom (Fall 24.12.).
 */
function topOffChargeThrough(input) {
    const until = Date.parse(input.untilIso ?? "");
    const soc = input.socPct;
    if (!input.planFresh || !Number.isFinite(until) || input.nowMs >= until || soc == null || !Number.isFinite(soc) || soc >= 100) {
        return { charge: false, latched: false, reasonDe: "" };
    }
    if (!input.planWantsCharge && !input.latched)
        return { charge: false, latched: false, reasonDe: "" };
    const hhmm = new Date(until).toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
    return {
        charge: true,
        latched: true,
        reasonDe: `Pflege-Volladung: lädt ohne Unterbrechung bis 100 % (längstens bis ${hhmm} Uhr).`,
    };
}
/**
 * Ladeleistung bei geplantem Netzladen: so viel, wie der Plan für diese Viertelstunde vorsieht (höchstens die
 * Ladekurve). Vorher wurde immer mit voller Leistung geladen — plante die Rechnung 0,4 kWh, kamen 1,05 kWh
 * (Fall 27.12., 07:15: Ziel 22 %, geladen weiter Richtung 30 %). Pflege-Volladung und manuelles Laden
 * laden weiter mit voller Leistung nach Ladekurve.
 */
function plannedChargeW(input) {
    if (!input.fromPlan || input.plannedW == null || !Number.isFinite(input.plannedW) || input.plannedW <= 0)
        return input.curveW;
    return Math.min(input.curveW, Math.max(exports.PLANNED_CHARGE_MIN_W, Math.round(input.plannedW)));
}
/** Untergrenze, damit die Sonnen nicht mit Kleinstleistung „lädt“. */
exports.PLANNED_CHARGE_MIN_W = 300;
/**
 * Geplantes Netzladen beenden, sobald der Ladestand erreicht ist, den die Rechnung für diese Viertelstunde
 * vorsieht (Fall 27.12., 07:15: Plan „bis 22 %“, Batterie lud weiter). Danach wird gehalten — nicht entladen —
 * bis die nächste Viertelstunde neu entscheidet. Pflege-Volladung und manuelles Laden sind ausgenommen.
 */
function planChargeStopReached(input) {
    if (!input.planFresh || input.stopSocPct == null || input.socPct == null)
        return false;
    return input.socPct >= Math.min(100, input.stopSocPct) - 0.5;
}

"use strict";
/**
 * Viertelstunden-Takt für Batterie und Wallbox.
 *
 * Preise ändern sich nur alle 15 Minuten. Deshalb gilt:
 * - Kurz vor jeder Viertelstunde (ab hh:mm−90 s) wird einmal neu geplant.
 * - Innerhalb einer laufenden Viertelstunde bleibt die Zuteilung von Batterie und
 *   Wallbox für genau dieses Viertel eingefroren. Zwischen-Replans (Heizstab, Klima,
 *   Preisnachträge …) dürfen sie nicht mehr ändern.
 * - Ausnahmen: Auto abgesteckt (Wallbox-Zuteilung fällt weg), manueller Eingriff oder
 *   Wechsel der Ausführungsart (dann gilt der neue Plan sofort).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.QUARTER_PLAN_LEAD_MS = exports.QUARTER_MS = void 0;
exports.quarterStartMs = quarterStartMs;
exports.planCoversQuarter = planCoversQuarter;
exports.quarterReplanDue = quarterReplanDue;
exports.freezeCurrentQuarterAllocations = freezeCurrentQuarterAllocations;
exports.QUARTER_MS = 15 * 60_000;
/** Ein Plan ab 90 s vor Viertelbeginn gilt als Plan für dieses Viertel (Tick ≈ 60 s). */
exports.QUARTER_PLAN_LEAD_MS = 90_000;
const FROZEN_KINDS = new Set(["battery_charge", "battery_discharge", "wallbox"]);
function quarterStartMs(nowMs) {
    return Math.floor(nowMs / exports.QUARTER_MS) * exports.QUARTER_MS;
}
/** Wurde der Plan (Zeitpunkt createdAtMs) für das Viertel ab qStartMs gerechnet? */
function planCoversQuarter(createdAtMs, qStartMs) {
    return createdAtMs != null && Number.isFinite(createdAtMs) && createdAtMs >= qStartMs - exports.QUARTER_PLAN_LEAD_MS;
}
/**
 * Ist ein Viertelstunden-Replan fällig?
 * - kurz vor dem nächsten Viertel (letzte 90 s), wenn dafür noch nicht geplant wurde
 * - oder das laufende Viertel hat noch gar keinen eigenen Plan (Tick verpasst)
 */
function quarterReplanDue(lastReplanAtMs, nowMs) {
    if (lastReplanAtMs == null)
        return false;
    const q = quarterStartMs(nowMs);
    if (!planCoversQuarter(lastReplanAtMs, q))
        return true;
    const next = q + exports.QUARTER_MS;
    return nowMs >= next - exports.QUARTER_PLAN_LEAD_MS && lastReplanAtMs < next - exports.QUARTER_PLAN_LEAD_MS;
}
function cellInQuarter(cell, qStartMs) {
    const s = Date.parse(cell.slot.startIso);
    return Number.isFinite(s) && s >= qStartMs && s < qStartMs + exports.QUARTER_MS;
}
/**
 * Übernimmt für das laufende Viertel die Batterie-/Wallbox-Zuteilung aus dem Vorplan,
 * wenn der Vorplan für dieses Viertel gerechnet wurde.
 */
function freezeCurrentQuarterAllocations(args) {
    const { previous, next, nowMs } = args;
    const q = quarterStartMs(nowMs);
    if (!previous)
        return { plan: next, frozen: false, reasonDe: "Kein Vorplan – neuer Plan gilt." };
    if (args.unfreeze)
        return { plan: next, frozen: false, reasonDe: "Manueller Eingriff – neuer Plan gilt sofort." };
    if (!planCoversQuarter(args.previousCreatedAtMs, q)) {
        return { plan: next, frozen: false, reasonDe: "Viertelstunden-Plan – Zuteilung neu festgelegt." };
    }
    const keepFromPrev = previous.allocations.filter((c) => {
        if (!FROZEN_KINDS.has(c.kind) || !cellInQuarter(c, q))
            return false;
        if (c.kind === "wallbox" && args.vehicleConnected === false)
            return false;
        return true;
    });
    const rest = next.allocations.filter((c) => {
        if (!FROZEN_KINDS.has(c.kind) || !cellInQuarter(c, q))
            return true;
        // Wallbox bei abgestecktem Auto: was der neue Plan sagt (normalerweise nichts).
        return c.kind === "wallbox" && args.vehicleConnected === false;
    });
    const allocations = [...rest, ...keepFromPrev].sort((a, b) => Date.parse(a.slot.startIso) - Date.parse(b.slot.startIso));
    // Halte-Entscheidung der Preisrechnung für das laufende Viertel ebenfalls einfrieren.
    let batteryPriceBridge = next.batteryPriceBridge;
    const prevBridgeAll = previous.batteryPriceBridge;
    if (!batteryPriceBridge?.usable && prevBridgeAll?.usable && prevBridgeAll.slotActions?.length) {
        // Zwischen-Replan ohne verwertbare Preisrechnung (z. B. „Vorteil zu klein“): Die Entscheidung für das
        // laufende Viertel bleibt trotzdem stehen — nur dieses Viertel, ab dem nächsten gilt der neue Plan.
        // Sonst kippte „halten“ mitten im Viertel auf Eigenverbrauch (Tagessimulation, 08:30 Uhr).
        const cur = prevBridgeAll.slotActions.filter((a) => {
            const t = Date.parse(a.startIso);
            return t >= q && t < q + exports.QUARTER_MS;
        });
        if (cur.length > 0) {
            return {
                plan: {
                    ...next,
                    allocations,
                    batteryPriceBridge: { ...prevBridgeAll, slotActions: cur, topOffFull: null, holdStartIso: null, holdEndIso: null },
                },
                frozen: true,
                reasonDe: "Laufendes Viertel: Batterie/Wallbox-Zuteilung bleibt wie zu Viertelbeginn geplant.",
            };
        }
    }
    const nextActs = batteryPriceBridge?.usable ? batteryPriceBridge.slotActions : undefined;
    if (batteryPriceBridge && nextActs && nextActs.length > 0) {
        const prevBridge = previous.batteryPriceBridge;
        const prevActs = prevBridge?.usable ? prevBridge.slotActions ?? [] : [];
        // Die ganze Entscheidung des Viertels einfrieren (Aktion, Netz-kWh, Ziel-Ladestand) — sonst
        // gilt z. B. „laden“ aus dem Vorplan mit dem Ziel-Ladestand des neuen Plans (Stopp zu früh/zu spät).
        const frozenActs = nextActs.map((a) => {
            const t = Date.parse(a.startIso);
            if (!(t >= q && t < q + exports.QUARTER_MS))
                return a;
            if (!prevBridge?.usable)
                return { ...a, action: "normal", gridKwh: 0 };
            const prev = prevActs.find((p) => p.startIso === a.startIso);
            // Vorplan ohne Entscheidung für dieses Viertel (z. B. nur das vorige Viertel eingefroren): Eigenverbrauch.
            return prev ? { ...prev } : { ...a, action: "normal", gridKwh: 0 };
        });
        batteryPriceBridge = { ...batteryPriceBridge, slotActions: frozenActs };
    }
    return {
        plan: { ...next, allocations, batteryPriceBridge },
        frozen: true,
        reasonDe: "Laufendes Viertel: Batterie/Wallbox-Zuteilung bleibt wie zu Viertelbeginn geplant.",
    };
}

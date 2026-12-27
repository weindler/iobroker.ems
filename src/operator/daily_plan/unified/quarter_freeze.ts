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

import type { UnifiedAllocationCell, UnifiedDayPlan } from "./types";

export const QUARTER_MS = 15 * 60_000;
/** Ein Plan ab 90 s vor Viertelbeginn gilt als Plan für dieses Viertel (Tick ≈ 60 s). */
export const QUARTER_PLAN_LEAD_MS = 90_000;

const FROZEN_KINDS = new Set<UnifiedAllocationCell["kind"]>(["battery_charge", "battery_discharge", "wallbox"]);

export function quarterStartMs(nowMs: number): number {
	return Math.floor(nowMs / QUARTER_MS) * QUARTER_MS;
}

/** Wurde der Plan (Zeitpunkt createdAtMs) für das Viertel ab qStartMs gerechnet? */
export function planCoversQuarter(createdAtMs: number | null, qStartMs: number): boolean {
	return createdAtMs != null && Number.isFinite(createdAtMs) && createdAtMs >= qStartMs - QUARTER_PLAN_LEAD_MS;
}

/**
 * Ist ein Viertelstunden-Replan fällig?
 * - kurz vor dem nächsten Viertel (letzte 90 s), wenn dafür noch nicht geplant wurde
 * - oder das laufende Viertel hat noch gar keinen eigenen Plan (Tick verpasst)
 */
export function quarterReplanDue(lastReplanAtMs: number | null, nowMs: number): boolean {
	if (lastReplanAtMs == null) return false;
	const q = quarterStartMs(nowMs);
	if (!planCoversQuarter(lastReplanAtMs, q)) return true;
	const next = q + QUARTER_MS;
	return nowMs >= next - QUARTER_PLAN_LEAD_MS && lastReplanAtMs < next - QUARTER_PLAN_LEAD_MS;
}

function cellInQuarter(cell: UnifiedAllocationCell, qStartMs: number): boolean {
	const s = Date.parse(cell.slot.startIso);
	return Number.isFinite(s) && s >= qStartMs && s < qStartMs + QUARTER_MS;
}

export type QuarterFreezeResult = {
	plan: UnifiedDayPlan;
	/** true = Zuteilung des laufenden Viertels aus dem Vorplan übernommen. */
	frozen: boolean;
	/** Kurzer deutscher Grund für Diagnose. */
	reasonDe: string;
};

/**
 * Übernimmt für das laufende Viertel die Batterie-/Wallbox-Zuteilung aus dem Vorplan,
 * wenn der Vorplan für dieses Viertel gerechnet wurde.
 */
export function freezeCurrentQuarterAllocations(args: {
	previous: UnifiedDayPlan | null;
	previousCreatedAtMs: number | null;
	next: UnifiedDayPlan;
	nowMs: number;
	vehicleConnected: boolean | null;
	/** Manueller Eingriff / Ausführungsart geändert → neuer Plan gilt sofort. */
	unfreeze: boolean;
}): QuarterFreezeResult {
	const { previous, next, nowMs } = args;
	const q = quarterStartMs(nowMs);
	if (!previous) return { plan: next, frozen: false, reasonDe: "Kein Vorplan – neuer Plan gilt." };
	if (args.unfreeze) return { plan: next, frozen: false, reasonDe: "Manueller Eingriff – neuer Plan gilt sofort." };
	if (!planCoversQuarter(args.previousCreatedAtMs, q)) {
		return { plan: next, frozen: false, reasonDe: "Viertelstunden-Plan – Zuteilung neu festgelegt." };
	}

	const keepFromPrev = previous.allocations.filter((c) => {
		if (!FROZEN_KINDS.has(c.kind) || !cellInQuarter(c, q)) return false;
		if (c.kind === "wallbox" && args.vehicleConnected === false) return false;
		return true;
	});
	const rest = next.allocations.filter((c) => {
		if (!FROZEN_KINDS.has(c.kind) || !cellInQuarter(c, q)) return true;
		// Wallbox bei abgestecktem Auto: was der neue Plan sagt (normalerweise nichts).
		return c.kind === "wallbox" && args.vehicleConnected === false;
	});
	const allocations = [...rest, ...keepFromPrev].sort(
		(a, b) => Date.parse(a.slot.startIso) - Date.parse(b.slot.startIso),
	);
	// Halte-Entscheidung der Preisrechnung für das laufende Viertel ebenfalls einfrieren.
	let batteryPriceBridge = next.batteryPriceBridge;
	const prevBridgeAll = previous.batteryPriceBridge;
	if (!batteryPriceBridge?.usable && prevBridgeAll?.usable && prevBridgeAll.slotActions?.length) {
		// Zwischen-Replan ohne verwertbare Preisrechnung (z. B. „Vorteil zu klein“): Die Entscheidung für das
		// laufende Viertel bleibt trotzdem stehen — nur dieses Viertel, ab dem nächsten gilt der neue Plan.
		// Sonst kippte „halten“ mitten im Viertel auf Eigenverbrauch (Tagessimulation, 08:30 Uhr).
		const cur = prevBridgeAll.slotActions.filter((a) => {
			const t = Date.parse(a.startIso);
			return t >= q && t < q + QUARTER_MS;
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
			if (!(t >= q && t < q + QUARTER_MS)) return a;
			if (!prevBridge?.usable) return { ...a, action: "normal" as const, gridKwh: 0 };
			const prev = prevActs.find((p) => p.startIso === a.startIso);
			// Vorplan ohne Entscheidung für dieses Viertel (z. B. nur das vorige Viertel eingefroren): Eigenverbrauch.
			return prev ? { ...prev } : { ...a, action: "normal" as const, gridKwh: 0 };
		});
		batteryPriceBridge = { ...batteryPriceBridge, slotActions: frozenActs };
	}
	return {
		plan: { ...next, allocations, batteryPriceBridge },
		frozen: true,
		reasonDe: "Laufendes Viertel: Batterie/Wallbox-Zuteilung bleibt wie zu Viertelbeginn geplant.",
	};
}

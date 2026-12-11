/**
 * Schreibweg „evcc“ für die Hausbatterie.
 *
 * Statt die Sonnen direkt zu schalten, setzt EMS den evcc-Batteriemodus
 * (hass.0…select.evcc_battery_mode.select_option): `hold` hält die Batterie,
 * `charge` lädt sie aus dem Netz, `normal` gibt frei. evcc setzt den Modus nach ca. 60 s
 * selbst zurück — deshalb erneuert EMS ihn regelmäßig, solange er gelten soll. Fällt EMS aus,
 * springt die Batterie von allein auf normal zurück.
 */
import type { BatteryDeviceIntent } from "./core/types";
import { writeForeignIfChanged, type DeviceWriteHost } from "../../device_write";

export type EvccBatteryMode = "normal" | "hold" | "charge";

/** Erneuerung deutlich unter dem 60-s-Auto-Reset von evcc. */
export const EVCC_MODE_KEEPALIVE_MS = 25_000;

export interface EvccModeDecisionInput {
	intent: Pick<BatteryDeviceIntent, "action" | "energySource"> & { targetSocPct?: number | null };
	/** Aktueller Ladestand (%); null = unbekannt. */
	socPct?: number | null;
	/** evcc-Modus „charge“ wurde zuletzt vom EMS geschrieben (Hysterese beim Wiedereinschalten). */
	currentlyCharging?: boolean;
	/** evcc/Tibber/externer Anbieter steuert die Batterie gerade selbst → nicht eingreifen. */
	externalAuthority: boolean;
}

export interface EvccModeDecision {
	/** null = nichts anfordern (Normalbetrieb). */
	mode: EvccBatteryMode | null;
	reasonDe: string;
}

export function decideEvccBatteryMode(input: EvccModeDecisionInput): EvccModeDecision {
	if (input.externalAuthority) {
		return { mode: null, reasonDe: "evcc/Tibber steuert die Batterie selbst — EMS schreibt nichts." };
	}
	const action = input.intent.action;
	if (action === "grid_charge" || (action === "charge" && input.intent.energySource === "grid")) {
		const target = input.intent.targetSocPct ?? null;
		const soc = input.socPct ?? null;
		if (target != null && soc != null) {
			// Ziel-SOC einhalten: bei Erreichen stoppen, Neustart erst 2 Prozentpunkte darunter (kein Flattern).
			if (soc >= target || (!input.currentlyCharging && soc > target - 2)) {
				return { mode: null, reasonDe: `Ladeziel ${Math.round(target)} % erreicht (Batterie ${Math.round(soc)} %) — evcc-Modus „normal“.` };
			}
		}
		return { mode: "charge", reasonDe: "Geplantes Netzladen — evcc-Modus „laden“." };
	}
	if (action === "hold" || action === "protect_reserve") {
		return { mode: "hold", reasonDe: "Batterie soll gehalten werden — evcc-Modus „halten“." };
	}
	return { mode: null, reasonDe: "Normalbetrieb — EMS schreibt nichts, evcc und Batterie laufen im Eigenverbrauch." };
}

export interface EvccOutputState {
	lastWrittenMode: EvccBatteryMode | null;
	lastWriteMs: number;
}

export const EVCC_OUTPUT_INITIAL: EvccOutputState = { lastWrittenMode: null, lastWriteMs: 0 };

export interface EvccOutputStep {
	/** Was jetzt an evcc geschrieben werden soll (null = nichts). */
	write: EvccBatteryMode | null;
	next: EvccOutputState;
}

/** Reine Ablaufentscheidung: Änderung sofort, gleicher Modus nur als Keepalive, Freigabe einmalig explizit. */
export function planEvccOutputStep(
	desired: EvccBatteryMode | null,
	state: EvccOutputState,
	nowMs: number,
): EvccOutputStep {
	if (desired === null) {
		if (state.lastWrittenMode !== null && state.lastWrittenMode !== "normal") {
			return { write: "normal", next: { lastWrittenMode: "normal", lastWriteMs: nowMs } };
		}
		return { write: null, next: state };
	}
	if (state.lastWrittenMode !== desired || nowMs - state.lastWriteMs >= EVCC_MODE_KEEPALIVE_MS) {
		return { write: desired, next: { lastWrittenMode: desired, lastWriteMs: nowMs } };
	}
	return { write: null, next: state };
}

export interface EvccWriteParams {
	stateId: string;
	mode: EvccBatteryMode;
	/** false = nur simulieren (Trockenlauf). */
	live: boolean;
	reason: string;
}

/**
 * Wert, der tatsächlich an den evcc-Select geschrieben wird. Die Freigabe („normal“) hebt die externe
 * Vorgabe auf; ein stehengebliebenes „normal“ kann dem Optimizer Batteriesteuerung und Netzladen sperren.
 * Namen je nach ha-evcc-Version: neu `evccunknown` / `holddischarge` (evcc ≥ 0.320), alt `unknown` / `hold`.
 * Sind die Optionen des Selects bekannt, gilt der erste passende Name; sonst der neue.
 */
export function resolveEvccSelectValue(mode: EvccBatteryMode, options: string[] | null): string {
	const candidates: Record<EvccBatteryMode, string[]> = {
		normal: ["evccunknown", "unknown"],
		hold: ["holddischarge", "hold"],
		charge: ["charge"],
	};
	const list = candidates[mode];
	if (options && options.length > 0) {
		const lower = options.map((o) => o.toLowerCase());
		const hit = list.find((c) => lower.includes(c));
		if (hit) return hit;
	}
	return list[0]!;
}

/** Rückwärtskompatibel (Tests/Altaufrufer): ohne bekannte Optionen gelten die neuen Namen. */
export function evccSelectValueForMode(mode: EvccBatteryMode): string {
	return resolveEvccSelectValue(mode, null);
}

/** Optionen eines Selects aus dem ioBroker-Objekt (common.states) lesen; null = unbekannt. */
export function evccSelectOptionsFromObject(obj: unknown): string[] | null {
	const states = (obj as { common?: { states?: unknown } } | null | undefined)?.common?.states;
	if (!states) return null;
	const out: string[] = [];
	if (Array.isArray(states)) {
		for (const v of states) if (typeof v === "string") out.push(v);
	} else if (typeof states === "object") {
		for (const [k, v] of Object.entries(states as Record<string, unknown>)) {
			out.push(k);
			if (typeof v === "string") out.push(v);
		}
	} else if (typeof states === "string") {
		out.push(...states.split(/[;,]/).map((x) => x.split(":")[0]!.trim()));
	}
	return out.length > 0 ? out : null;
}

export interface EvccWriteResult {
	written: boolean;
	simulated: boolean;
	rejectCode: string | null;
}

/**
 * Hat EMS gerade real (live) einen Nicht-Normal-Modus an evcc geschrieben? Nur dann ist eine
 * Freigabe nötig — in Trockenlauf-Zeiten wurde nie etwas geschrieben.
 */
let evccLiveOwned = false;

export function isEvccLiveOwned(): boolean {
	return evccLiveOwned;
}

export function __resetEvccLiveOwnedForTest(): void {
	evccLiveOwned = false;
}

/**
 * Erzwungene Freigabe („unknown“) außerhalb des regulären Ablaufs: Adapter-Stopp, Live → Dryrun/Aus,
 * Failsafe. Schreibt nur, wenn EMS zuvor real einen Modus gesetzt hat.
 */
export async function releaseEvccBatteryModeIfOwned(
	host: DeviceWriteHost & { log: { debug: (m: string) => void; warn: (m: string) => void } },
	stateId: string,
	reason: string,
): Promise<boolean> {
	if (!evccLiveOwned || !stateId.trim()) return false;
	const r = await writeEvccBatteryMode(host, { stateId, mode: "normal", live: true, reason });
	return r.written;
}

export async function writeEvccBatteryMode(
	host: DeviceWriteHost & { log: { debug: (m: string) => void; warn: (m: string) => void } },
	params: EvccWriteParams,
): Promise<EvccWriteResult> {
	if (!params.stateId.trim()) return { written: false, simulated: false, rejectCode: "missing_mapping" };
	if (!params.live) {
		host.log.debug(`battery evcc dryrun would_write ${params.mode} → ${params.stateId} (${params.reason})`);
		return { written: false, simulated: true, rejectCode: null };
	}
	try {
		let options: string[] | null = null;
		try {
			const getObj = (host as unknown as { getForeignObjectAsync?: (id: string) => Promise<unknown> })
				.getForeignObjectAsync;
			if (typeof getObj === "function") {
				options = evccSelectOptionsFromObject(await getObj.call(host, params.stateId));
			}
		} catch {
			options = null;
		}
		const value = resolveEvccSelectValue(params.mode, options);
		// force: der Modus ist kurzlebig; der gelesene Zustand kann nach dem Auto-Reset veraltet sein.
		const r = await writeForeignIfChanged(host, {
			stateId: params.stateId,
			value,
			reason: `battery evcc mode: ${params.reason}`,
			force: true,
		});
		if (r.blocked) return { written: false, simulated: false, rejectCode: r.blockReason ?? "blocked" };
		if (r.written) evccLiveOwned = params.mode !== "normal";
		return { written: r.written, simulated: false, rejectCode: null };
	} catch (e) {
		host.log.warn(`battery evcc mode write failed ${params.stateId}: ${String(e)}`);
		return { written: false, simulated: false, rejectCode: "write_failed" };
	}
}

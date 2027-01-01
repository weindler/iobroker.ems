/**
 * Read-only VIS price board: reshape existing grid-supply prices + Daily-Plan
 * allocations. No second optimiser, no invented prices, no planner math.
 */

import { CONTRIBUTION_IDS } from "../contribution_ids";
import { localDateKeyInTimezone } from "../time";
import { RUNNABLE_ALLOCATION_FLOOR_W } from "../daily_plan/addon_plan_publish";

export const VIS_PRICE_TIMELINE_STATE_ID = "operator.vis.price_timeline_json";

/** So weit zurück bleiben Viertelstunden einzeln; Älteres wird zu Stundenmitteln verdichtet. */
export const VIS_PRICE_LOOKBACK_HOURS = 6;
/** So weit zurück reicht der Rückblick der Preisachse (gespeicherte echte Preise + frühere Prognose). */
export const VIS_PRICE_HISTORY_HOURS = 48;
/** Mindestens so weit voraus zeigt die Preisachse (Tibber + Energyforecast, soweit vorhanden). */
export const VIS_PRICE_MIN_AHEAD_HOURS = 18;
/** Obergrenze der Preisachse (Energyforecast Business: bis 12 Tage). */
export const VIS_PRICE_MAX_AHEAD_HOURS = 14 * 24;
/** Ab dieser Entfernung werden Viertelstunden zu Stundenmittelwerten verdichtet (Größe des Datenpunkts). */
export const VIS_PRICE_QUARTER_AHEAD_HOURS = 48;
export const VIS_PRICE_TIMEZONE = "Europe/Berlin";

export type VisPriceActionKind = "battery_grid" | "ev" | "immersion" | "climate";

export interface VisPriceTimelineSlot {
	startIso: string;
	endIso: string;
	priceCt: number | null;
	/** Current 15-min slot. */
	current: boolean;
	/** All 15-min slots in the local current hour. */
	currentHour: boolean;
	/** true = nur Prognose (Energyforecast), noch kein veröffentlichter Tibber-Preis. */
	forecast?: boolean;
	/** Früher festgehaltene Energyforecast-Prognose für diese Zeit (nur wenn der echte Preis inzwischen feststeht). */
	forecastCt?: number;
	/** Früher festgehaltene Akkudoktor-Prognose (nur wenn der echte Preis feststeht). */
	forecastAkkCt?: number;
	/** Zukunft ohne veröffentlichten Preis: Energyforecast-Prognose. */
	efCt?: number;
	/** Zukunft ohne veröffentlichten Preis: Akkudoktor-Prognose und 80-%-Band. */
	akkCt?: number;
	akkLo?: number;
	akkHi?: number;
	/** Price ≥ GB min — allowance only, not an EMS action. */
	gbPriceOk: boolean;
	actions: VisPriceActionKind[];
	/** Batterie: gemessener Ladestand am Ende der Viertelstunde (Vergangenheit und jetzt). */
	soc?: number;
	/** Batterie: geplanter Ladestand am Ende der Viertelstunde (Zukunft, laut Preisrechnung). */
	socPlan?: number;
	/** Batterie laut Plan: c = Netzladen, h = Halten (sonst Eigenverbrauch). */
	bat?: "c" | "h";
}

export interface VisPriceExtreme {
	priceCt: number;
	startIso: string;
}

export interface VisPriceTimeline {
	generatedAt: string;
	source: "grid_supply+allocation";
	nowIso: string;
	timezone: string;
	currentPriceCt: number | null;
	gbMinPriceCt: number | null;
	gbPriceAllowed: boolean | null;
	dayMin: VisPriceExtreme | null;
	dayMax: VisPriceExtreme | null;
	windowStartIso: string;
	windowEndIso: string;
	/** Welche Prognose die Planung nutzt (null = keine Prognose im Spiel). */
	forecastSource?: "energyforecast" | "akkudoktor" | null;
	/** Mischgewichte, wenn die Planung beide Prognosen mischt (dann ist die Prognoselinie die Mischung). */
	forecastBlend?: { ef: number; akk: number } | null;
	slots: VisPriceTimelineSlot[];
}

export interface VisPriceGridSlot {
	startIso?: string;
	endIso?: string;
	priceCtPerKwh?: number | null;
}

export interface VisPriceAllocEntry {
	contributionId?: string;
	allocatedPowerW?: number | null;
	gridPowerW?: number | null;
	energySource?: string | null;
	slot?: { startIso?: string; endIso?: string } | null;
}

export interface BuildVisPriceTimelineInput {
	now: Date;
	generatedAt?: string;
	timezone?: string;
	currentPriceCt: number | null;
	gbMinPriceCt: number | null;
	gbPriceAllowed: boolean | null;
	gridSlots: VisPriceGridSlot[];
	/** Startzeiten (ms) von Preisslots, die nur aus der Prognose stammen. */
	forecastStartsMs?: ReadonlySet<number>;
	/** Startzeit (ms) → früher festgehaltene Energyforecast-Prognose (ct/kWh). */
	frozenForecastCt?: ReadonlyMap<number, number>;
	/** Startzeit (ms) → früher festgehaltene Akkudoktor-Prognose (ct/kWh). */
	frozenAkkCt?: ReadonlyMap<number, number>;
	/** Startzeit (ms) → Energyforecast-Prognose (Zukunft). */
	efForecastCt?: ReadonlyMap<number, number>;
	/** Startzeit (ms) → Akkudoktor-Prognose mit Band (Zukunft). */
	akkForecast?: ReadonlyMap<number, { ct: number; lo: number | null; hi: number | null }>;
	forecastSource?: "energyforecast" | "akkudoktor" | null;
	forecastBlend?: { ef: number; akk: number } | null;
	batteryAlloc: VisPriceAllocEntry[];
	/** Gemessene Ladestände [ms, %] (Batterie-Bericht), aufsteigend. */
	socHistory?: ReadonlyArray<readonly [number, number]>;
	/** Ladestand jetzt (%). */
	socNow?: number | null;
	/** Batterie-Plan der Preisrechnung je Viertelstunde. */
	batteryPlan?: ReadonlyArray<{ startIso: string; action: "grid_charge" | "hold" | "normal"; socEndPct: number | null }>;
	wallboxAlloc: VisPriceAllocEntry[];
	immersionAlloc: VisPriceAllocEntry[];
	climateAlloc: VisPriceAllocEntry[];
}

function finitePrice(v: unknown): number | null {
	if (v === null || v === undefined || v === "") return null;
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : null;
}

function parseIsoMs(iso: string | undefined | null): number | null {
	if (!iso || typeof iso !== "string") return null;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : null;
}

function hourKeyLocal(ms: number, timezone: string): string {
	const d = new Date(ms);
	const key = localDateKeyInTimezone(d, timezone);
	const hour = new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		hour: "2-digit",
		hour12: false,
	}).format(d);
	return `${key}T${hour}`;
}

function isRunnable(entry: VisPriceAllocEntry): boolean {
	const w = finitePrice(entry.allocatedPowerW);
	return w !== null && w >= RUNNABLE_ALLOCATION_FLOOR_W;
}

function isBatteryGridCharge(entry: VisPriceAllocEntry): boolean {
	if (!isRunnable(entry)) return false;
	const cid = String(entry.contributionId ?? "");
	if (cid !== CONTRIBUTION_IDS.BATTERY_CHARGE && !cid.startsWith("battery.charge")) return false;
	if (entry.energySource === "grid") return true;
	const gridW = finitePrice(entry.gridPowerW) ?? 0;
	return gridW >= RUNNABLE_ALLOCATION_FLOOR_W;
}

function classifyAlloc(entry: VisPriceAllocEntry): VisPriceActionKind | null {
	if (!isRunnable(entry)) return null;
	const cid = String(entry.contributionId ?? "");
	if (cid.startsWith("wallbox.") || cid === CONTRIBUTION_IDS.WALLBOX_EV_SESSION) return "ev";
	if (cid.startsWith("immersion_heater.") || cid === CONTRIBUTION_IDS.IMMERSION_MANDATORY || cid === CONTRIBUTION_IDS.IMMERSION_FLEXIBLE) {
		return "immersion";
	}
	if (cid.startsWith("air_conditioning.")) return "climate";
	if (isBatteryGridCharge(entry)) return "battery_grid";
	return null;
}

function actionStarts(entries: VisPriceAllocEntry[], kind: VisPriceActionKind): Set<string> {
	const out = new Set<string>();
	for (const entry of entries) {
		if (classifyAlloc(entry) !== kind) continue;
		const start = entry.slot?.startIso;
		if (start) out.add(start);
	}
	return out;
}

function pickExtreme(slots: Array<{ startIso: string; priceCt: number }>, which: "min" | "max"): VisPriceExtreme | null {
	if (!slots.length) return null;
	let best = slots[0];
	for (const s of slots) {
		if (which === "min" ? s.priceCt < best.priceCt : s.priceCt > best.priceCt) best = s;
	}
	return { priceCt: best.priceCt, startIso: best.startIso };
}

export function emptyVisPriceTimeline(now: Date, timezone = VIS_PRICE_TIMEZONE): VisPriceTimeline {
	const nowIso = now.toISOString();
	return {
		generatedAt: nowIso,
		source: "grid_supply+allocation",
		nowIso,
		timezone,
		currentPriceCt: null,
		gbMinPriceCt: null,
		gbPriceAllowed: null,
		dayMin: null,
		dayMax: null,
		windowStartIso: nowIso,
		windowEndIso: nowIso,
		slots: [],
	};
}

type AvgKey = "forecastCt" | "forecastAkkCt" | "efCt" | "akkCt" | "akkLo" | "akkHi";

/** Stundenmittel: Ladestand am Ende der Stunde, Modus wenn er überwiegt. */
function lastBat(bucket: VisPriceTimelineSlot[]): Partial<VisPriceTimelineSlot> {
	const out: Partial<VisPriceTimelineSlot> = {};
	for (let i = bucket.length - 1; i >= 0; i--) if (out.soc === undefined && bucket[i]!.soc !== undefined) out.soc = bucket[i]!.soc;
	for (let i = bucket.length - 1; i >= 0; i--) if (out.socPlan === undefined && bucket[i]!.socPlan !== undefined) out.socPlan = bucket[i]!.socPlan;
	const c = bucket.filter((b) => b.bat === "c").length;
	const h = bucket.filter((b) => b.bat === "h").length;
	if (c * 2 >= bucket.length && c > 0) out.bat = "c";
	else if (h * 2 >= bucket.length && h > 0) out.bat = "h";
	return out;
}

function avgField(bucket: VisPriceTimelineSlot[], key: AvgKey): number | null {
	const vals = bucket.map((b) => b[key]).filter((v): v is number => typeof v === "number");
	return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null;
}

function akkFields(
	a: { ct: number; lo: number | null; hi: number | null },
	r2: (v: number) => number,
): Pick<VisPriceTimelineSlot, "akkCt" | "akkLo" | "akkHi"> {
	return {
		akkCt: r2(a.ct),
		...(a.lo === null ? {} : { akkLo: r2(a.lo) }),
		...(a.hi === null ? {} : { akkHi: r2(a.hi) }),
	};
}

/** Compact VIS payload from already-published prices + allocations. */
export function buildVisPriceTimeline(input: BuildVisPriceTimelineInput): VisPriceTimeline {
	const timezone = input.timezone?.trim() || VIS_PRICE_TIMEZONE;
	const nowMs = input.now.getTime();
	const nowIso = input.now.toISOString();
	const pastCompactBeforeMs = nowMs - VIS_PRICE_LOOKBACK_HOURS * 3600_000;
	const maxAheadMs = VIS_PRICE_MAX_AHEAD_HOURS * 3600_000;
	const quarterAheadMs = VIS_PRICE_QUARTER_AHEAD_HOURS * 3600_000;
	const forecastStarts = input.forecastStartsMs ?? new Set<number>();
	const frozen = input.frozenForecastCt ?? new Map<number, number>();
	const frozenAkk = input.frozenAkkCt ?? new Map<number, number>();
	const efFc = input.efForecastCt ?? new Map<number, number>();
	const akkFc = input.akkForecast ?? new Map<number, { ct: number; lo: number | null; hi: number | null }>();
	const r2 = (v: number): number => Math.round(v * 100) / 100;

	const priced: Array<{ startIso: string; endIso: string; startMs: number; endMs: number; priceCt: number | null }> = [];
	for (const raw of input.gridSlots) {
		const startIso = typeof raw.startIso === "string" ? raw.startIso : "";
		const startMs = parseIsoMs(startIso);
		if (startMs === null) continue;
		const endIso =
			typeof raw.endIso === "string" && parseIsoMs(raw.endIso) !== null
				? raw.endIso
				: new Date(startMs + 15 * 60_000).toISOString();
		const endMs = parseIsoMs(endIso) ?? startMs + 15 * 60_000;
		priced.push({
			startIso,
			endIso,
			startMs,
			endMs,
			priceCt: finitePrice(raw.priceCtPerKwh),
		});
	}
	priced.sort((a, b) => a.startMs - b.startMs);

	const windowStartMs = nowMs - VIS_PRICE_HISTORY_HOURS * 3600_000;
	const lastPricedEndMs = priced.length ? priced[priced.length - 1].endMs : nowMs;
	const windowEndMs = Math.min(
		Math.max(lastPricedEndMs, nowMs + VIS_PRICE_MIN_AHEAD_HOURS * 3600_000),
		nowMs + maxAheadMs,
	);

	const todayKey = localDateKeyInTimezone(input.now, timezone);
	const nowHourKey = hourKeyLocal(nowMs, timezone);
	const gbMin = finitePrice(input.gbMinPriceCt);

	const batStarts = actionStarts(input.batteryAlloc, "battery_grid");
	const evStarts = actionStarts(input.wallboxAlloc, "ev");
	const ihStarts = actionStarts(input.immersionAlloc, "immersion");
	const acStarts = actionStarts(input.climateAlloc, "climate");

	const dayPriced: Array<{ startIso: string; priceCt: number }> = [];
	const slots: VisPriceTimelineSlot[] = [];
	const batPlan = new Map<number, { action: string; socEndPct: number | null }>();
	for (const b of input.batteryPlan ?? []) {
		const ms = parseIsoMs(b.startIso);
		if (ms !== null) batPlan.set(ms, b);
	}
	const socHist = [...(input.socHistory ?? [])].filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
	/** Letzter gemessener Ladestand bis zu diesem Zeitpunkt (höchstens 40 min alt). */
	const socAt = (ms: number): number | null => {
		let lo = 0, hi = socHist.length - 1, best = -1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (socHist[mid]![0] <= ms) { best = mid; lo = mid + 1; } else hi = mid - 1;
		}
		return best >= 0 && ms - socHist[best]![0] <= 40 * 60_000 ? socHist[best]![1] : null;
	};
	const socNow = typeof input.socNow === "number" && Number.isFinite(input.socNow) ? input.socNow : null;

	for (const s of priced) {
		if (s.priceCt !== null && localDateKeyInTimezone(new Date(s.startMs), timezone) === todayKey) {
			dayPriced.push({ startIso: s.startIso, priceCt: s.priceCt });
		}
		if (s.endMs <= windowStartMs || s.startMs >= windowEndMs) continue;
		const actions: VisPriceActionKind[] = [];
		if (batStarts.has(s.startIso)) actions.push("battery_grid");
		if (evStarts.has(s.startIso)) actions.push("ev");
		if (ihStarts.has(s.startIso)) actions.push("immersion");
		if (acStarts.has(s.startIso)) actions.push("climate");
		const gbPriceOk = gbMin !== null && s.priceCt !== null && s.priceCt >= gbMin;
		const isCurrent = nowMs >= s.startMs && nowMs < s.endMs;
		const bp = batPlan.get(s.startMs);
		const socPast = isCurrent ? socNow : s.endMs <= nowMs ? socAt(s.endMs) : null;
		const batFields: Partial<VisPriceTimelineSlot> = {};
		if (socPast !== null) batFields.soc = Math.round(socPast);
		if (s.startMs >= nowMs - 15 * 60_000 && bp && bp.socEndPct !== null) batFields.socPlan = Math.round(bp.socEndPct * 10) / 10;
		if (bp?.action === "grid_charge") batFields.bat = "c";
		else if (bp?.action === "hold") batFields.bat = "h";
		slots.push({
			startIso: s.startIso,
			endIso: s.endIso,
			priceCt: s.priceCt,
			current: isCurrent,
			currentHour: hourKeyLocal(s.startMs, timezone) === nowHourKey,
			gbPriceOk,
			actions,
			...(forecastStarts.has(s.startMs) ? { forecast: true } : {}),
			...(!forecastStarts.has(s.startMs) && s.priceCt !== null && frozen.has(s.startMs)
				? { forecastCt: Math.round((frozen.get(s.startMs) as number) * 100) / 100 }
				: {}),
			...(!forecastStarts.has(s.startMs) && s.priceCt !== null && frozenAkk.has(s.startMs)
				? { forecastAkkCt: r2(frozenAkk.get(s.startMs) as number) }
				: {}),
			...(forecastStarts.has(s.startMs) && efFc.has(s.startMs) ? { efCt: r2(efFc.get(s.startMs) as number) } : {}),
			...(forecastStarts.has(s.startMs) && akkFc.has(s.startMs) ? akkFields(akkFc.get(s.startMs)!, r2) : {}),
			...batFields,
		});
	}

	// Weit in der Zukunft: Stundenmittel statt Viertelstunden, damit der Datenpunkt klein bleibt.
	const compact: VisPriceTimelineSlot[] = [];
	const farFrom = nowMs + quarterAheadMs;
	let bucket: VisPriceTimelineSlot[] = [];
	const flush = (): void => {
		if (!bucket.length) return;
		const priceSlots = bucket.filter((b) => b.priceCt !== null);
		const fcAvg = avgField(bucket, "forecastCt");
		const extra: Partial<VisPriceTimelineSlot> = {};
		for (const k of ["forecastAkkCt", "efCt", "akkCt", "akkLo", "akkHi"] as const) {
			const v = avgField(bucket, k);
			if (v !== null) extra[k] = v;
		}
		const avg = priceSlots.length ? priceSlots.reduce((sum, b) => sum + (b.priceCt as number), 0) / priceSlots.length : null;
		compact.push({
			startIso: bucket[0].startIso,
			endIso: bucket[bucket.length - 1].endIso,
			priceCt: avg === null ? null : Math.round(avg * 100) / 100,
			current: false,
			currentHour: false,
			gbPriceOk: gbMin !== null && avg !== null && avg >= gbMin,
			actions: [],
			...(bucket.every((b) => b.forecast) ? { forecast: true } : {}),
			...(fcAvg === null ? {} : { forecastCt: fcAvg }),
			...extra,
			...lastBat(bucket),
		});
		bucket = [];
	};
	for (const slot of slots) {
		const slotStart = Date.parse(slot.startIso);
		if (slotStart >= pastCompactBeforeMs && slotStart < farFrom) {
			flush();
			compact.push(slot);
			continue;
		}
		if (bucket.length && hourKeyLocal(Date.parse(bucket[0].startIso), timezone) !== hourKeyLocal(Date.parse(slot.startIso), timezone)) flush();
		bucket.push(slot);
	}
	flush();

	return {
		generatedAt: input.generatedAt ?? nowIso,
		source: "grid_supply+allocation",
		nowIso,
		timezone,
		currentPriceCt: finitePrice(input.currentPriceCt),
		gbMinPriceCt: gbMin,
		gbPriceAllowed: input.gbPriceAllowed,
		dayMin: pickExtreme(dayPriced, "min"),
		dayMax: pickExtreme(dayPriced, "max"),
		windowStartIso: new Date(windowStartMs).toISOString(),
		windowEndIso: new Date(windowEndMs).toISOString(),
		forecastSource: input.forecastSource ?? null,
		forecastBlend: input.forecastSource ? (input.forecastBlend ?? null) : null,
		slots: compact,
	};
}

/**
 * Akkudoktor-Preisprognose abrufen, Tibber-Aufschlag lernen und als Prognose-Slots bereitstellen.
 * Welche Prognose die Planung nutzt (Energyforecast oder Akkudoktor), entscheidet `price_forecast_source`
 * im Admin; „auto“ nimmt die Quelle mit dem kleineren Fehler der letzten 14 Tage.
 */
import { promises as fs } from "node:fs";
import * as path from "node:path";
import type { StateHost } from "../../ems_light/state_util";
import type { Price15MinSlot } from "../price_forecast/tibber_parse";
import {
	AKK_FORECAST_URL,
	AKK_REVIEW_URL,
	akkAccuracyFromReview,
	learnAkkOffsetCt,
	parseAkkForecast,
	type AkkAccuracy,
	type AkkForecast,
} from "./parse";

/** Deutsche MwSt auf den Börsenpreis; der Rest des Endpreises steckt im gelernten Aufschlag. */
export const AKK_VAT_FACTOR = 1.19;
export const AKK_FORECAST_INTERVAL_MS = 60 * 60_000;
export const AKK_REVIEW_INTERVAL_MS = 6 * 3_600_000;
export const AKK_RETRY_MS = 30 * 60_000;
/** Mindestens so viele verglichene Tage, bevor „auto“ Akkudoktor wählt. */
export const AKK_AUTO_MIN_DAYS = 7;

export type PriceForecastSource = "auto" | "energyforecast" | "akkudoktor";

export function priceForecastSourceFromConfig(config: unknown): PriceForecastSource {
	const v = config && typeof config === "object" ? (config as Record<string, unknown>).price_forecast_source : undefined;
	return v === "energyforecast" || v === "akkudoktor" ? v : "auto";
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

type AkkCache = {
	version: 1;
	forecast: AkkForecast | null;
	forecastAtMs: number;
	reviewAtMs: number;
	accuracy: AkkAccuracy | null;
	offsetCt: number | null;
	offsetAtMs: number;
	lastAttemptMs: number;
	lastError: string | null;
	/** Stundenstart (ms) → letzte Akkudoktor-Prognose (Endpreis ct/kWh), bevor der echte Preis feststand. */
	frozen?: Record<string, number>;
};

const EMPTY: AkkCache = {
	version: 1,
	forecast: null,
	forecastAtMs: 0,
	reviewAtMs: 0,
	accuracy: null,
	offsetCt: null,
	offsetAtMs: 0,
	lastAttemptMs: 0,
	lastError: null,
};

let memory: AkkCache = { ...EMPTY };
/** Welche Quelle die Planung gerade nutzt (für Anzeige/Tests). */
let activeSource: "energyforecast" | "akkudoktor" = "energyforecast";
/** Aktuelle Mischgewichte (null = keine Mischung, eine Quelle allein). */
let blendWeightsNow: { ef: number; akk: number } | null = null;

export function setPriceBlendWeights(w: { ef: number; akk: number } | null): void {
	blendWeightsNow = w;
}
export function getPriceBlendWeights(): { ef: number; akk: number } | null {
	return blendWeightsNow;
}

async function readCache(dir: string): Promise<AkkCache> {
	try {
		const raw = JSON.parse(await fs.readFile(path.join(dir, "cache.json"), "utf8")) as AkkCache;
		return raw && raw.version === 1 ? { ...EMPTY, ...raw } : { ...EMPTY };
	} catch {
		return { ...EMPTY };
	}
}

async function writeCache(dir: string, c: AkkCache): Promise<void> {
	await fs.mkdir(dir, { recursive: true });
	await fs.writeFile(path.join(dir, "cache.json"), JSON.stringify(c), "utf8");
}

async function fetchJson(url: string, fetchFn: FetchLike): Promise<unknown> {
	const r = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return r.json();
}

export type AkkudoktorHost = StateHost & {
	config: unknown;
	getAbsolutePath?: (category?: string) => string;
	log: { warn: (m: string) => void; debug?: (m: string) => void };
};

/**
 * Ein Lauf: bei Bedarf Prognose (stündlich) und Archiv (alle 6 h) holen, Aufschlag lernen.
 * `tibberActual`: echte Tibber-Endpreise je Viertelstunde (ct/kWh).
 */
export async function runAkkudoktor(
	host: AkkudoktorHost,
	tibberActual: ReadonlyMap<number, number>,
	nowMs = Date.now(),
	fetchFn: FetchLike = fetch,
): Promise<void> {
	const source = priceForecastSourceFromConfig(host.config);
	if (source === "energyforecast") {
		memory = { ...EMPTY };
		await host.setStateAsync("learning.energyforecast.akkudoktor_status_de", {
			val: "Akkudoktor nicht genutzt (Prognosequelle: Energyforecast).",
			ack: true,
		});
		return;
	}
	if (typeof host.getAbsolutePath !== "function") return;
	const dir = host.getAbsolutePath("learning/akkudoktor");
	if (memory.forecastAtMs === 0 && memory.lastAttemptMs === 0) memory = await readCache(dir);
	let changed = false;
	const retryOk = !memory.lastError || nowMs - memory.lastAttemptMs >= AKK_RETRY_MS;
	if (retryOk && nowMs - memory.forecastAtMs >= AKK_FORECAST_INTERVAL_MS) {
		memory.lastAttemptMs = nowMs;
		try {
			const f = parseAkkForecast(await fetchJson(AKK_FORECAST_URL, fetchFn));
			if (!f) throw new Error("Antwort ohne gültige Prognose");
			memory.forecast = f;
			memory.forecastAtMs = nowMs;
			memory.lastError = null;
		} catch (e) {
			memory.lastError = e instanceof Error ? e.message : String(e);
			host.log.warn(`Akkudoktor-Preisprognose: Abruf fehlgeschlagen (${memory.lastError})`);
		}
		changed = true;
	}
	if (retryOk && nowMs - memory.reviewAtMs >= AKK_REVIEW_INTERVAL_MS) {
		try {
			memory.accuracy = akkAccuracyFromReview(await fetchJson(AKK_REVIEW_URL, fetchFn), AKK_VAT_FACTOR);
			memory.reviewAtMs = nowMs;
		} catch (e) {
			host.log.debug?.(`Akkudoktor-Archiv: ${e instanceof Error ? e.message : String(e)}`);
			memory.reviewAtMs = nowMs - AKK_REVIEW_INTERVAL_MS + AKK_RETRY_MS;
		}
		changed = true;
	}
	if (memory.forecast) {
		const learned = learnAkkOffsetCt(memory.forecast.known, tibberActual, AKK_VAT_FACTOR);
		if (learned.offsetCt !== null && learned.offsetCt !== memory.offsetCt) {
			memory.offsetCt = learned.offsetCt;
			memory.offsetAtMs = nowMs;
			changed = true;
		}
	}
	if (freezeAkkForecast(nowMs)) changed = true;
	if (changed) await writeCache(dir, memory);
	await host.setStateAsync("learning.energyforecast.akkudoktor_status_de", { val: akkudoktorStatusDe(nowMs), ack: true });
}

export function akkudoktorStatusDe(nowMs = Date.now()): string {
	const m = memory;
	const parts: string[] = [];
	if (m.lastError) parts.push(`Abruf fehlgeschlagen: ${m.lastError}.`);
	if (m.forecast) {
		const lastH = m.forecast.hours.at(-1)!.startMs;
		parts.push(`Prognose bis ${new Date(lastH).toLocaleString("de-DE", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit" })} Uhr.`);
	} else parts.push("Noch keine Prognose abgerufen.");
	parts.push(m.offsetCt !== null ? `Tibber-Aufschlag gelernt: ${m.offsetCt.toFixed(2)} ct/kWh.` : "Tibber-Aufschlag noch nicht gelernt.");
	if (m.accuracy && m.accuracy.maeCt !== null)
		parts.push(`Fehler letzte ${m.accuracy.days} Tage: ${m.accuracy.maeCt.toFixed(2)} ct/kWh.`);
	parts.push(
		blendWeightsNow
			? `Planung nutzt: Mischung Energyforecast ${Math.round(blendWeightsNow.ef * 100)} % / Akkudoktor ${Math.round(blendWeightsNow.akk * 100)} % (nach Fehler über mehrere Wochen).`
			: `Planung nutzt: ${activeSource === "akkudoktor" ? "Akkudoktor" : "Energyforecast"}.`,
	);
	void nowMs;
	return parts.join(" ");
}

const AKK_FROZEN_KEEP_MS = 4 * 86_400_000;

function akkEndCt(netCt: number, offsetCt: number): number {
	return Math.round((netCt * AKK_VAT_FACTOR + offsetCt) * 100) / 100;
}

/** Letzte Prognose je noch nicht veröffentlichter Stunde merken (für den Rückblick in der Grafik). */
function freezeAkkForecast(nowMs: number): boolean {
	const f = memory.forecast;
	if (!f || memory.offsetCt === null) return false;
	const known = new Set(f.known.map((k) => k[0]));
	const frozen = { ...(memory.frozen ?? {}) };
	let changed = false;
	for (const h of f.hours) {
		if (known.has(h.startMs)) continue;
		const ct = akkEndCt(h.p, memory.offsetCt);
		if (frozen[String(h.startMs)] !== ct) {
			frozen[String(h.startMs)] = ct;
			changed = true;
		}
	}
	for (const k of Object.keys(frozen)) {
		if (nowMs - Number(k) > AKK_FROZEN_KEEP_MS) {
			delete frozen[k];
			changed = true;
		}
	}
	if (changed) memory.frozen = frozen;
	return changed;
}

/** Viertelstunde (ms) → früher festgehaltene Akkudoktor-Prognose (ct/kWh). */
export function getAkkudoktorFrozenForecast(): Map<number, number> {
	const out = new Map<number, number>();
	for (const [k, ct] of Object.entries(memory.frozen ?? {})) {
		const h = Number(k);
		if (!Number.isFinite(h) || typeof ct !== "number") continue;
		for (let i = 0; i < 4; i++) out.set(h + i * 900_000, ct);
	}
	return out;
}

export type AkkBandSlot = { ct: number; lo: number | null; hi: number | null };

/** Akkudoktor-Prognose mit 80-%-Band (Endpreis ct/kWh) je Viertelstunde ab `fromMs` — für die Vergleichsgrafik. */
export function getAkkudoktorForecastBand(fromMs: number): Map<number, AkkBandSlot> {
	const out = new Map<number, AkkBandSlot>();
	const f = memory.forecast;
	if (!f || memory.offsetCt === null) return out;
	const off = memory.offsetCt;
	for (const h of f.hours) {
		const slot: AkkBandSlot = {
			ct: akkEndCt(h.p, off),
			lo: h.lo === null ? null : akkEndCt(h.lo, off),
			hi: h.hi === null ? null : akkEndCt(h.hi, off),
		};
		for (let i = 0; i < 4; i++) {
			const start = h.startMs + i * 900_000;
			if (start >= fromMs) out.set(start, slot);
		}
	}
	return out;
}

/** Quelle, die die Planung zuletzt gewählt hat. */
export function getActivePriceForecastSource(): "energyforecast" | "akkudoktor" {
	return activeSource;
}

export function getAkkudoktorAccuracy(): AkkAccuracy | null {
	return memory.accuracy;
}

/**
 * Prognose-Slots (Endpreis ct/kWh) ab `fromMs`, nur Stunden nach den veröffentlichten Preisen.
 * Leer, solange keine Prognose oder kein gelernter Aufschlag da ist.
 */
export function getAkkudoktorPrice15MinSlots(fromMs: number): Price15MinSlot[] {
	const f = memory.forecast;
	if (!f || memory.offsetCt === null) return [];
	const out: Price15MinSlot[] = [];
	for (const h of f.hours) {
		const price = Math.round((h.p * AKK_VAT_FACTOR + memory.offsetCt) * 1000) / 1000;
		for (let i = 0; i < 4; i++) {
			const start = h.startMs + i * 900_000;
			if (start < fromMs) continue;
			out.push({ slotStartMs: start, priceCtPerKwh: price, origin: "forecast" } as Price15MinSlot);
		}
	}
	return out;
}

/**
 * Welche Prognose nutzt die Planung? Fest eingestellt oder „auto“: Akkudoktor, wenn genug Archivtage da sind
 * und der Fehler kleiner ist als der von Energyforecast (oder Energyforecast nichts liefert).
 */
export function chooseForecastSource(args: {
	source: PriceForecastSource;
	efMaeCt: number | null;
	efAvailable: boolean;
	akkAvailable: boolean;
}): "energyforecast" | "akkudoktor" {
	const acc = memory.accuracy;
	let pick: "energyforecast" | "akkudoktor";
	if (!args.akkAvailable) pick = "energyforecast";
	else if (args.source === "akkudoktor" || !args.efAvailable) pick = "akkudoktor";
	else if (args.source === "energyforecast") pick = "energyforecast";
	else if (acc && acc.days >= AKK_AUTO_MIN_DAYS && acc.maeCt !== null && (args.efMaeCt === null || acc.maeCt < args.efMaeCt))
		pick = "akkudoktor";
	else pick = "energyforecast";
	activeSource = pick;
	return pick;
}

/** Nur für Tests. */
export function setAkkudoktorStateForTests(c: Partial<AkkCache>): void {
	memory = { ...EMPTY, ...c };
}
export function resetAkkudoktorRunState(): void {
	memory = { ...EMPTY };
	activeSource = "energyforecast";
	blendWeightsNow = null;
}

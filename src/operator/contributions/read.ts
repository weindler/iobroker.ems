import { asNum } from "../../ems_light/state_util";
import type { StateHost } from "../../ems_light/state_util";
import { intentAdminConfigFromAdapter } from "../../intent/config";
import { weatherConfigFromAdapter } from "../../learning/weather/config";
import {
	WEATHER_HORIZON_DAY_INDEXES,
	weatherHorizonDayStatePrefix,
} from "../../learning/weather/horizon";
import { PV_HORIZON_EXTENDED_FIRST_DAY, PV_HORIZON_DAY_COUNT } from "../../learning/pv_horizon/constants";
import type { DayForecastJson } from "../../learning/house_load/types";
import type { GridSupplyForecast } from "../types";
import { addDaysToDateKey, isoAtTimezoneLocal, localDateKeyInTimezone } from "../time";
import { recentActualFromHistory, type ActualSample, type RecentActual } from "./pv_intraday";
import { pvBiasConfigFromAdapter } from "../../learning/pv_bias/config";
import { computeSiteFactors, type SiteFactorProfile } from "../../learning/pv_profile/site_factor";
import { readPowerHourlyPersist } from "../../learning/power_rollup/persist";
import { hourKeyToStartTs } from "../../learning/power_rollup/hour";
import { buildPvContribution, type PvContributionBuildInput, type PvHorizonDayInput, type PvShapeInput } from "./pv";
import type { PvShapeHourPoint } from "./pv_shape";
import { pvShapeConfigFromAdapter, pvShapeConfigReady } from "./pv_shape_config";
import { buildHouseLoadContribution } from "./house_load";
import {
	buildWeatherContribution,
	type WeatherHorizonDayDetail,
} from "./weather";
import { collectWeatherHourlyPoints } from "./weather_hourly";
import {
	buildGlobalConstraintsContribution,
	buildGridSupplyContribution,
	buildHouseMainFuseConstraintContribution,
	type ConstraintContributionBuildInput,
} from "./constraints";
import type { PlanContribution } from "../types";
import { collectGridSupplyBuildInput, type GridSupplyReadHost } from "../supply/grid_read";
import { buildGridSupplyForecast } from "../supply/grid";

export type ContributionsReadHost = GridSupplyReadHost &
	StateHost & {
		getForeignObjectAsync?: (id: string) => Promise<ioBroker.Object | null | undefined>;
	};

async function readNum(host: ContributionsReadHost, relId: string): Promise<number | null> {
	try {
		const st = await host.getStateAsync(relId);
		return asNum(st?.val);
	} catch {
		return null;
	}
}

async function readStr(host: ContributionsReadHost, relId: string): Promise<string | null> {
	try {
		const st = await host.getStateAsync(relId);
		if (st?.val == null || st.val === "") return null;
		return String(st.val);
	} catch {
		return null;
	}
}

async function readForeignNum(host: ContributionsReadHost, stateId: string): Promise<number | null> {
	if (!stateId.trim()) return null;
	try {
		const st = await host.getForeignStateAsync?.(stateId);
		return asNum(st?.val);
	} catch {
		return null;
	}
}

async function readForeignStr(host: ContributionsReadHost, stateId: string): Promise<string | null> {
	if (!stateId.trim()) return null;
	try {
		const st = await host.getForeignStateAsync?.(stateId);
		if (st?.val == null || st.val === "") return null;
		return String(st.val);
	} catch {
		return null;
	}
}

/**
 * `system.config.common.latitude/longitude` — kein erfundener Standort ohne diesen Eintrag.
 * Toleranter Zahlen-Parse (wie `asNum`): manche Systemeinstellungen speichern den Wert je nach
 * Float-Teilerzeichen als String mit Komma statt Punkt — ein reiner `typeof === "number"`-Check
 * würde diesen sonst gültigen Standort fälschlich verwerfen.
 */
async function readSystemLocation(
	host: ContributionsReadHost,
): Promise<{ lat: number | null; lon: number | null }> {
	try {
		const obj = await host.getForeignObjectAsync?.("system.config");
		const common = (obj as { common?: Record<string, unknown> } | null | undefined)?.common;
		const lat = asNum(common?.latitude);
		const lon = asNum(common?.longitude);
		return { lat, lon };
	} catch {
		return { lat: null, lon: null };
	}
}

/** Gemerkte Zählerstände (nur im Speicher) für den Ertrag der letzten Stunde. Nach Neustart leer. */
let actualHistory: ActualSample[] = [];

function rememberActualAndRecent(nowMs: number, kwh: number | null): RecentActual | null {
	if (kwh === null) return null;
	const last = actualHistory[actualHistory.length - 1];
	// Zähler zurückgesetzt (neuer Tag) → Verlauf verwerfen.
	if (last && kwh < last.kwh) actualHistory = [];
	const prev = actualHistory[actualHistory.length - 1];
	if (!prev || nowMs - prev.ts >= 60_000) actualHistory.push({ ts: nowMs, kwh });
	actualHistory = actualHistory.filter((s) => nowMs - s.ts <= 3 * 3_600_000);
	return recentActualFromHistory(actualHistory, nowMs, kwh);
}

/** Nur für Tests. */
export function __resetActualHistoryForTest(): void {
	actualHistory = [];
}

const PV_SHAPE_HOURLY_PROBE_COUNT = 24;

/**
 * Liest ein BrightSky-artiges rollierendes Stunden-Array (`prefix.NN.timestamp/.cloud_cover/.solar_estimate`).
 * Andere Wetteradapter mit abweichender Struktur liefern hier einfach keine Treffer (fail-closed, kein Fallback).
 *
 * Zeitbezug: Bright Sky/DWD-Stundenwerte (Einstrahlung, Sonnenscheindauer) beschreiben die Stunde
 * **vor** dem Zeitstempel. Der Zeitstempel T gehört also zum Intervall [T−1 h, T) — `hourStartIso`
 * ist hier der Intervallbeginn. Ohne diese Verschiebung läge der Tagesverlauf eine Stunde zu spät
 * (Spitze am Nachmittag, PV-Ertrag noch nach Sonnenuntergang).
 */
export async function readPvShapeHourlyPoints(
	host: ContributionsReadHost,
	prefix: string,
): Promise<PvShapeHourPoint[]> {
	if (!prefix.trim()) return [];
	const indices = Array.from({ length: PV_SHAPE_HOURLY_PROBE_COUNT }, (_, i) => String(i).padStart(2, "0"));
	const rows = await Promise.all(
		indices.map(async (idx) => {
			const base = `${prefix}.${idx}`;
			const [timestampRaw, cloudPct, solarEstimateKwh] = await Promise.all([
				readForeignStr(host, `${base}.timestamp`),
				readForeignNum(host, `${base}.cloud_cover`),
				readForeignNum(host, `${base}.solar_estimate`),
			]);
			if (!timestampRaw) return null;
			const ms = Date.parse(timestampRaw);
			if (!Number.isFinite(ms)) return null;
			const point: PvShapeHourPoint = { hourStartIso: new Date(ms - 3_600_000).toISOString(), cloudPct, solarEstimateKwh };
			return point;
		}),
	);
	return rows.filter((r): r is PvShapeHourPoint => r !== null);
}

/**
 * Ist-PV-Ertrag heute (kWh, DAY_ENERGY-Zähler aus dem PV-Bias-Setup). Nur gültig, wenn der Wert
 * heute geschrieben wurde — der Zähler setzt morgens zurück und zeigt davor noch den Vortag.
 */
async function readActualPvTodayKwh(host: ContributionsReadHost, now: Date, timezone: string): Promise<number | null> {
	const stateId = pvBiasConfigFromAdapter(host.config).historyActualStateId;
	if (!stateId.trim()) return null;
	try {
		const st = await host.getForeignStateAsync?.(stateId);
		const v = asNum(st?.val);
		if (v === null || v < 0 || typeof st?.ts !== "number") return null;
		const dayStartMs = Date.parse(isoAtTimezoneLocal(localDateKeyInTimezone(now, timezone), 0, 0, timezone));
		return Number.isFinite(dayStartMs) && st.ts >= dayStartMs ? v : null;
	} catch {
		return null;
	}
}

let siteProfileCache: { atMs: number; profile: SiteFactorProfile | null } | null = null;

async function readSiteProfile(
	host: ContributionsReadHost,
	timezone: string,
	lat: number | null,
	lon: number | null,
): Promise<SiteFactorProfile | null> {
	if (lat === null || lon === null) return null;
	const nowMs = Date.now();
	if (siteProfileCache && nowMs - siteProfileCache.atMs < 30 * 60_000) return siteProfileCache.profile;
	const inactive = (noteDe: string): SiteFactorProfile => ({
		factors: new Array<number>(24).fill(1),
		days: 0,
		active: false,
		noteDe,
	});
	let profile: SiteFactorProfile;
	try {
		const dir = (host as unknown as { getAbsolutePath?: (c?: string) => string }).getAbsolutePath?.("learning/power_rollup");
		if (!dir) {
			profile = inactive("PV-Profil: Speicherort der Stundenwerte nicht verfügbar.");
		} else {
			const persist = await readPowerHourlyPersist(dir);
			const source = persist.sources["battery.pv_ac_power_w"];
			if (!source) {
				profile = inactive("PV-Profil: keine gespeicherten Stundenwerte der PV-Leistung gefunden (Quelle battery.pv_ac_power_w).");
			} else {
				const points = Object.entries(source.hours)
					.map(([key, rec]) => ({ hourStartMs: hourKeyToStartTs(key), avgW: rec.avgPowerW ?? NaN }))
					.filter((p) => Number.isFinite(p.avgW));
				profile =
					points.length === 0
						? inactive("PV-Profil: Quelle vorhanden, aber ohne Stundenmittelwerte.")
						: computeSiteFactors(points, lat, lon, timezone, nowMs);
			}
		}
	} catch (e) {
		profile = inactive(`PV-Profil: Lesen der Stundenwerte fehlgeschlagen (${e instanceof Error ? e.message : String(e)}).`);
	}
	siteProfileCache = { atMs: nowMs, profile };
	return profile;
}

async function readPvShapeInput(
	host: ContributionsReadHost,
	timezone: string,
): Promise<PvShapeInput | null> {
	const cfg = pvShapeConfigFromAdapter(host.config);
	if (!pvShapeConfigReady(cfg)) return null;

	const [location, hourlyPoints, kwp1, kwp2] = await Promise.all([
		readSystemLocation(host),
		readPvShapeHourlyPoints(host, cfg.brightskyHourlyPrefix),
		readForeignNum(host, cfg.kwpState1),
		readForeignNum(host, cfg.kwpState2),
	]);

	const capW = kwp1 !== null || kwp2 !== null ? Math.round(((kwp1 ?? 0) + (kwp2 ?? 0)) * 1000) : null;

	return {
		timezone,
		latDeg: location.lat,
		lonDeg: location.lon,
		hourlyPoints,
		capW,
		siteProfile: await readSiteProfile(host, timezone, location.lat, location.lon),
	};
}

export function parseHouseLoadForecastJson(raw: string | null): DayForecastJson | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as DayForecastJson;
		if (!parsed || typeof parsed !== "object" || !parsed.segments) return null;
		return parsed;
	} catch {
		return null;
	}
}

export function parseHouseLoadForecastHorizonJson(raw: string | null): DayForecastJson[] | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return null;
		const days = parsed.filter(
			(d): d is DayForecastJson => !!d && typeof d === "object" && !!(d as DayForecastJson).segments,
		);
		return days.length > 0 ? days : null;
	} catch {
		return null;
	}
}

function pvHorizonDays(
	now: Date,
	timezone: string,
	horizonValues: Array<number | null>,
	horizonConfidence: Array<number | null>,
): PvHorizonDayInput[] {
	const todayKey = localDateKeyInTimezone(now, timezone);
	const days: PvHorizonDayInput[] = [
		{ dayIndex: 0, dateKey: todayKey, correctedKwh: null, confidencePct: null },
		{ dayIndex: 1, dateKey: addDaysToDateKey(todayKey, 1), correctedKwh: null, confidencePct: null },
	];
	for (let d = PV_HORIZON_EXTENDED_FIRST_DAY; d <= PV_HORIZON_DAY_COUNT; d++) {
		const idx = d - PV_HORIZON_EXTENDED_FIRST_DAY;
		days.push({
			dayIndex: d - 1,
			dateKey: addDaysToDateKey(todayKey, d - 1),
			correctedKwh: horizonValues[idx] ?? null,
			confidencePct: horizonConfidence[idx] ?? null,
		});
	}
	return days;
}

export interface CollectedContributions {
	now: Date;
	timezone: string;
	gridForecast: GridSupplyForecast;
	contributions: PlanContribution[];
	constraintInput: ConstraintContributionBuildInput;
}

export async function collectContributions(
	host: ContributionsReadHost,
	now: Date,
	gridForecast?: GridSupplyForecast,
): Promise<CollectedContributions> {
	const timezone = intentAdminConfigFromAdapter(host.config).timezone;
	const grid =
		gridForecast ?? buildGridSupplyForecast(await collectGridSupplyBuildInput(host, now));

	const [
		correctedTodayKwh,
		correctedTomorrowKwh,
		rawTodayKwh,
		rawTomorrowKwh,
		pvConfidence,
		pvStatus,
		pvLastUpdate,
		houseStatus,
		houseConfidence,
		forecastTodayRaw,
		forecastTomorrowRaw,
		forecastHorizonRaw,
		houseLastUpdate,
		weatherStatus,
		weatherHealth,
		weatherConfidence,
		weatherLastUpdate,
		globalMode,
	] = await Promise.all([
		readNum(host, "learning.pv_bias.corrected_today_kwh"),
		readNum(host, "learning.pv_bias.corrected_tomorrow_kwh"),
		readNum(host, "learning.pv_bias.raw_today_kwh"),
		readNum(host, "learning.pv_bias.raw_tomorrow_kwh"),
		readNum(host, "learning.pv_bias.confidence_pct"),
		readStr(host, "learning.pv_bias.status"),
		readStr(host, "learning.pv_bias.last_update_ts"),
		readStr(host, "learning.house_load.status"),
		readNum(host, "learning.house_load.confidence"),
		readStr(host, "learning.house_load.forecast_today_json"),
		readStr(host, "learning.house_load.forecast_tomorrow_json"),
		readStr(host, "learning.house_load.forecast_horizon_json"),
		readStr(host, "learning.house_load.last_update"),
		readStr(host, "learning.weather.status"),
		readStr(host, "learning.weather.health"),
		readNum(host, "learning.weather.confidence_pct"),
		readStr(host, "learning.weather.last_update"),
		readStr(host, "global_modes.active"),
	]);

	const horizonValues = await Promise.all(
		Array.from({ length: PV_HORIZON_DAY_COUNT - PV_HORIZON_EXTENDED_FIRST_DAY + 1 }, (_, i) =>
			readNum(host, `learning.pv_horizon.day${PV_HORIZON_EXTENDED_FIRST_DAY + i}.corrected_kwh`),
		),
	);
	const horizonConfidence = await Promise.all(
		Array.from({ length: PV_HORIZON_DAY_COUNT - PV_HORIZON_EXTENDED_FIRST_DAY + 1 }, (_, i) =>
			readNum(host, `learning.pv_horizon.day${PV_HORIZON_EXTENDED_FIRST_DAY + i}.confidence_pct`),
		),
	);

	const horizonDays = pvHorizonDays(now, timezone, horizonValues, horizonConfidence);
	horizonDays[0].correctedKwh = correctedTodayKwh;
	horizonDays[0].confidencePct = pvConfidence;
	horizonDays[1].correctedKwh = correctedTomorrowKwh;
	horizonDays[1].confidencePct = pvConfidence;

	const snowFactor = await readNum(host, "learning.pv_bias.snow_factor");
	const pvShape = await readPvShapeInput(host, timezone);
	const actualTodayKwh = await readActualPvTodayKwh(host, now, timezone);
	const actualRecent = rememberActualAndRecent(now.getTime(), actualTodayKwh);

	const pvInput: PvContributionBuildInput = {
		now,
		correctedTodayKwh,
		correctedTomorrowKwh,
		rawTodayKwh,
		rawTomorrowKwh,
		confidencePct: pvConfidence,
		status: pvStatus,
		lastUpdateTs: pvLastUpdate,
		source: "learning.pv_bias",
		horizonDays,
		shape: pvShape,
		actualTodayKwh,
		actualRecent,
		snowFactor,
	};

	const weatherCfg = weatherConfigFromAdapter(host.config);
	const tempMetric = weatherCfg.metrics.temp;
	const cloudMetric = weatherCfg.metrics.cloud;
	const [outdoorTempC, cloudPct] = await Promise.all([
		tempMetric
			? ((await readForeignNum(host, tempMetric.actualStateId)) ??
				(await readForeignNum(host, tempMetric.forecastStateId)))
			: null,
		cloudMetric
			? ((await readForeignNum(host, cloudMetric.actualStateId)) ??
				(await readForeignNum(host, cloudMetric.forecastStateId)))
			: null,
	]);

	const todayKey = localDateKeyInTimezone(now, timezone);
	const weatherHorizonDays: WeatherHorizonDayDetail[] = [];
	for (const dayIndex of WEATHER_HORIZON_DAY_INDEXES) {
		const prefix = weatherHorizonDayStatePrefix(dayIndex);
		const [minTempC, maxTempC, qualityRaw] = await Promise.all([
			readNum(host, `${prefix}.min_temp_c`),
			readNum(host, `${prefix}.max_temp_c`),
			readStr(host, `${prefix}.quality`),
		]);
		const quality =
			qualityRaw === "valid" || qualityRaw === "degraded" || qualityRaw === "missing"
				? qualityRaw
				: minTempC !== null || maxTempC !== null
					? "degraded"
					: "missing";
		weatherHorizonDays.push({
			dayIndex,
			dateKey: addDaysToDateKey(todayKey, dayIndex - 1),
			minTempC,
			maxTempC,
			quality,
		});
	}

	const day1 = weatherHorizonDays.find((d) => d.dayIndex === 1);
	const day2 = weatherHorizonDays.find((d) => d.dayIndex === 2);
	const todayMinTempC =
		day1 && day1.quality !== "missing" ? day1.minTempC : null;
	const todayMaxTempC =
		day1 && day1.quality !== "missing" ? day1.maxTempC : null;
	const tomorrowMinTempC =
		day2 && day2.quality !== "missing" ? day2.minTempC : null;
	const tomorrowMaxTempC =
		day2 && day2.quality !== "missing" ? day2.maxTempC : null;

	const farthestWeatherDay = weatherHorizonDays
		.filter((d) => d.minTempC !== null || d.maxTempC !== null)
		.map((d) => d.dateKey)
		.sort()
		.at(-1);
	const weatherHorizonEnd =
		(farthestWeatherDay ?? addDaysToDateKey(todayKey, 1)) + "T23:59:59.999Z";

	const hourlyPrefix = pvShapeConfigFromAdapter(host.config).brightskyHourlyPrefix;
	const hourlyPoints = await collectWeatherHourlyPoints(
		host,
		now,
		timezone,
		hourlyPrefix,
	);

	const constraintInput: ConstraintContributionBuildInput = {
		now,
		globalMode,
		configuredHouseFuseLimitW: grid.configuredHouseFuseLimitW,
		configuredMaxGridImportW: grid.configuredMaxGridImportW,
		effectiveMaxGridImportW: grid.effectiveMaxGridImportW,
		gridImportAllowed: grid.gridImportAllowed,
		gridSupplyQuality: grid.quality,
	};

	const contributions: PlanContribution[] = [
		buildPvContribution(pvInput),
		buildHouseLoadContribution({
			now,
			timezone,
			status: houseStatus,
			confidence: houseConfidence,
			forecastToday: parseHouseLoadForecastJson(forecastTodayRaw),
			forecastTomorrow: parseHouseLoadForecastJson(forecastTomorrowRaw),
			forecastHorizon: parseHouseLoadForecastHorizonJson(forecastHorizonRaw),
			lastUpdate: houseLastUpdate,
		}),
		buildWeatherContribution({
			now,
			learningStatus: weatherStatus,
			learningHealth: weatherHealth,
			confidencePct: weatherConfidence,
			lastUpdate: weatherLastUpdate,
			forecastSource: "",
			actualSource: "",
			outdoorTempC,
			cloudPct,
			hourlyPoints,
			todayMinTempC,
			todayMaxTempC,
			tomorrowMinTempC,
			tomorrowMaxTempC,
			horizonDays: weatherHorizonDays,
			forecastHorizonStart: now.toISOString(),
			forecastHorizonEnd: weatherHorizonEnd,
		}),
		buildGridSupplyContribution(grid),
		buildHouseMainFuseConstraintContribution(constraintInput),
		buildGlobalConstraintsContribution(constraintInput),
	];

	return { now, timezone, gridForecast: grid, contributions, constraintInput };
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStatisticsReport } from "../statistics/report";
import { emptyDayRecord } from "../statistics/persist";
import {
	buildCarNeedDe,
	buildDailyMessage,
	emptyMemory,
	evaluateNotifications,
	inQuietHours,
	parseHm,
	type NotifyConfig,
	type NotifySnapshot,
} from "./rules";

const cfg: NotifyConfig = {
	enabled: true,
	instance: "pushover.0",
	timezone: "Europe/Berlin",
	quietEnabled: true,
	quietFrom: "22:00",
	quietTo: "07:00",
	dailyEnabled: true,
	dailyTime: "07:30",
	batteryLowEnabled: true,
	batteryLowPct: 20,
	carEnabled: true,
	alertsEnabled: true,
};
const snap: NotifySnapshot = {
	pvTodayKwh: 7.4,
	pvTomorrowKwh: 5.7,
	batterySocPct: 39,
	priceNowCt: 31.4,
	batteryPlanDe: "",
	carConnected: true,
	carCharging: false,
	carSocPct: 35,
	carLimitPct: 65,
	wallboxFaultActive: false,
	wallboxFaultReasonDe: "",
	health: "ok",
};
// 15.11.2026 08:00 Berlin = 07:00 UTC
const at = (hhmmUtc: string): number => Date.parse(`2026-11-15T${hhmmUtc}:00Z`);

describe("notify rules", () => {
	it("parseHm und Ruhezeit über Mitternacht", () => {
		assert.equal(parseHm("07:30", 0), 450);
		assert.equal(parseHm("kaputt", 99), 99);
		assert.equal(inQuietHours(23 * 60, 22 * 60, 7 * 60), true);
		assert.equal(inQuietHours(3 * 60, 22 * 60, 7 * 60), true);
		assert.equal(inQuietHours(12 * 60, 22 * 60, 7 * 60), false);
	});
	it("Tagesausblick genau einmal pro Tag nach der Uhrzeit", () => {
		const early = evaluateNotifications(snap, cfg, emptyMemory(), at("06:00"));
		assert.equal(early.messages.length, 0);
		const first = evaluateNotifications(snap, cfg, emptyMemory(), at("07:00"));
		assert.equal(first.messages[0].kind, "daily");
		assert.match(first.messages[0].message, /heute 7,4 kWh, morgen 5,7 kWh/);
		const again = evaluateNotifications(snap, cfg, first.memory, at("08:00"));
		assert.equal(again.messages.length, 0);
	});
	it("nichts senden, wenn ausgeschaltet", () => {
		const r = evaluateNotifications(snap, { ...cfg, enabled: false }, emptyMemory(), at("07:00"));
		assert.equal(r.messages.length, 0);
	});
	it("Batterie niedrig: Text nennt die echte Entladegrenze, wenn sie unter der Warnschwelle liegt", () => {
		const m = evaluateNotifications({ ...snap, batterySocPct: 20, batteryMinSocPct: 10 }, cfg, emptyMemory(), at("12:00"))
			.messages.find((x) => x.kind === "battery_low");
		assert.ok(m && m.message.includes("entlädt noch bis 10 %") && !m.message.includes("jetzt aus dem Netz"));
		const m2 = evaluateNotifications({ ...snap, batterySocPct: 10, batteryMinSocPct: 10 }, cfg, emptyMemory(), at("12:00"))
			.messages.find((x) => x.kind === "battery_low");
		assert.ok(m2 && m2.message.includes("jetzt aus dem Netz"));
	});
	it("Batterie niedrig: einmal melden, nicht in Ruhezeit, wieder scharf nach Erholung", () => {
		const low = { ...snap, batterySocPct: 18 };
		const quiet = evaluateNotifications(low, cfg, emptyMemory(), at("22:30"));
		assert.equal(quiet.messages.filter((m) => m.kind === "battery_low").length, 0);
		const r1 = evaluateNotifications(low, cfg, emptyMemory(), at("12:00"));
		assert.equal(r1.messages.filter((m) => m.kind === "battery_low").length, 1);
		const r2 = evaluateNotifications(low, cfg, r1.memory, at("12:10"));
		assert.equal(r2.messages.filter((m) => m.kind === "battery_low").length, 0);
		const r3 = evaluateNotifications({ ...snap, batterySocPct: 40 }, cfg, r2.memory, at("14:00"));
		assert.equal(r3.memory.batteryLowArmed, true);
	});
	it("Auto: Start-Zustand wird nicht gemeldet, nur Wechsel", () => {
		const r0 = evaluateNotifications({ ...snap, carCharging: true }, cfg, emptyMemory(), at("12:00"));
		assert.equal(r0.messages.filter((m) => m.kind.startsWith("car")).length, 0);
		const r1 = evaluateNotifications({ ...snap, carCharging: false }, cfg, r0.memory, at("12:05"));
		assert.equal(r1.messages[0].kind, "car_finished");
		const r2 = evaluateNotifications({ ...snap, carCharging: true }, cfg, r1.memory, at("12:10"));
		assert.equal(r2.messages[0].kind, "car_started");
	});
	it("Störung kommt auch nachts, aber höchstens alle 6 Stunden", () => {
		const bad = { ...snap, wallboxFaultActive: true, wallboxFaultReasonDe: "Ladepunkt nicht erreichbar" };
		const r1 = evaluateNotifications(bad, cfg, emptyMemory(), at("23:30"));
		assert.equal(r1.messages.filter((m) => m.kind === "alert").length, 1);
		assert.equal(r1.messages.find((m) => m.kind === "alert")?.priority, 1);
		const r2 = evaluateNotifications(bad, cfg, r1.memory, at("23:40"));
		assert.equal(r2.messages.filter((m) => m.kind === "alert").length, 0);
	});
	it("Zustand „partial“ meldet erst nach 10 Minuten (Sonnen-Neustart ~1 Min. = kein Alarm)", () => {
		const bad = { ...snap, health: "partial", healthDetailDe: "Fehlend/leer: Batterie SOC (kein Wert)" };
		const r1 = evaluateNotifications(bad, cfg, emptyMemory(), at("23:12"));
		assert.equal(r1.messages.filter((m) => m.kind === "alert").length, 0);
		// eine Minute später wieder ok → Zähler zurück, kein Alarm
		const r2 = evaluateNotifications(snap, cfg, r1.memory, at("23:13"));
		assert.equal(r2.messages.filter((m) => m.kind === "alert").length, 0);
		const r3 = evaluateNotifications(bad, cfg, r2.memory, at("23:20"));
		assert.equal(r3.messages.filter((m) => m.kind === "alert").length, 0);
		// dauerhaft gestört: nach 10 Minuten kommt die Meldung mit Angabe, was fehlt
		const r4 = evaluateNotifications(bad, cfg, r3.memory, at("23:30"));
		const alert = r4.messages.find((m) => m.kind === "alert");
		assert.ok(alert);
		assert.match(alert!.message, /seit 10 Minuten/);
		assert.match(alert!.message, /Batterie SOC/);
	});
	it("Tagesausblick ohne Daten bleibt lesbar", () => {
		const m = buildDailyMessage({ ...snap, pvTodayKwh: null, pvTomorrowKwh: null, batterySocPct: null, priceNowCt: null, carConnected: false });
		assert.match(m.message, /noch keine Prognose/);
	});
});

describe("Tagesausblick Inhalt", () => {
	it("enthält keine technischen Planungstexte", () => {
		const m = buildDailyMessage({ ...snap, batteryPlanDe: "Unified plant Batterie-Ladung. Noch nicht berechenbar, es fehlt: Wirkungsgrad" });
		assert.equal(/Unified|berechenbar|Wirkungsgrad/.test(m.message), false);
		assert.match(m.message, /Batterie: 39 %/);
	});
});

describe("Anstecken-Tipp", () => {
	const cfg = {
		enabled: true, instance: "pushover.0", timezone: "Europe/Berlin", quietEnabled: true, quietFrom: "22:00", quietTo: "07:00",
		dailyEnabled: false, dailyTime: "07:30", batteryLowEnabled: false, batteryLowPct: 20, carEnabled: false, alertsEnabled: false,
		carTipEnabled: true, carTipTime: "18:00",
	};
	const snap = {
		pvTodayKwh: null, pvTomorrowKwh: null, batterySocPct: null, priceNowCt: null, batteryPlanDe: "", carConnected: false,
		carCharging: false, carSocPct: 35, carLimitPct: null, wallboxFaultActive: false, wallboxFaultReasonDe: "", health: "ok",
		carAdvice: { recommend: true, textDe: "Auto bei 35 % — bitte laden." },
	};
	// Sa 12.12.2026 18:30 lokal
	const t = Date.UTC(2026, 11, 12, 17, 30);
	it("einmal am Tag ab 18:00", () => {
		const r1 = evaluateNotifications(snap, cfg, emptyMemory(), t);
		assert.equal(r1.messages.filter((m) => m.kind === "car_tip").length, 1);
		const r2 = evaluateNotifications(snap, cfg, r1.memory, t + 600_000);
		assert.equal(r2.messages.filter((m) => m.kind === "car_tip").length, 0);
	});
	it("nicht vor 18:00 und nicht wenn angesteckt", () => {
		assert.equal(evaluateNotifications(snap, cfg, emptyMemory(), Date.UTC(2026, 11, 12, 15, 0)).messages.length, 0);
		assert.equal(evaluateNotifications({ ...snap, carConnected: true }, cfg, emptyMemory(), t).messages.length, 0);
	});
});

describe("Tagesbericht mit Auto und Statistik", () => {
	it("enthält Klartext, Auto-Bedarf und Statistik", () => {
		const d = emptyDayRecord("2026-12-12");
		d.mobility.homeGridKwh = 12;
		d.mobility.homePvKwh = 0;
		d.mobility.provisionalCostEur = 3.6;
		d.home.gridImportKwh = 18;
		d.home.dynamicCostEur = 6.3;
		d.home.gridExportKwh = 0.4;
		const report = buildStatisticsReport({ "2026-12-12": d }, "2026-12-13");
		const m = buildDailyMessage({
			pvTodayKwh: 2, pvTomorrowKwh: 3, batterySocPct: 50, priceNowCt: 30.5, batteryPlanDe: "",
			carConnected: false, carCharging: false, carSocPct: 48, carLimitPct: 80,
			wallboxFaultActive: false, wallboxFaultReasonDe: "", health: "ok",
			plainTextDe: "Heute 2 kWh Sonne erwartet.",
			carRemainingKwh: 18.5,
			carAdvice: { recommend: true, textDe: "", windowStartIso: "2026-12-13T02:45:00.000Z", windowEndIso: "2026-12-13T05:45:00.000Z", windowAvgCt: 28.2 },
			report,
			timezone: "Europe/Berlin",
		}, Date.parse("2026-12-12T20:00:00Z"));
		assert.equal(m.title, "EMS · Tagesbericht");
		assert.match(m.message, /Heute 2 kWh Sonne erwartet/);
		assert.match(m.message, /Auto bis 80 % \(evcc-Limit\): noch 18,5 kWh/);
		assert.match(m.message, /ca\. 5,22 €/);
		assert.match(m.message, /Bitte bis So\.? 03:45 Uhr anstecken/);
		assert.match(m.message, /Netzbezug: 18,0 kWh · 6,30 €/);
		assert.match(m.message, /Gestern: 12,0 kWh · 3,60 € · Ø 30,0 ct/);
		assert.match(m.message, /Monat Dezember: 12,0 kWh/);
		assert.match(m.message, /Jahr 2026/);
		assert.ok(m.message.length < 4096);
	});

	it("Fall 14.12.: kein Anstecken-Hinweis, wenn Laden nicht nötig oder das Fenster schon vorbei ist", () => {
		const base: NotifySnapshot = {
			...snap, carConnected: false, carSocPct: 75, carLimitPct: 80, carRemainingKwh: 4.5, timezone: "Europe/Berlin",
			carAdvice: { recommend: false, textDe: "", windowStartIso: "2026-12-15T01:15:00.000Z", windowEndIso: null, windowAvgCt: 32.8 },
		};
		const at0730 = Date.parse("2026-12-14T06:30:00Z");
		assert.doesNotMatch(buildCarNeedDe(base, at0730), /anstecken/);
		const past = { ...base, carAdvice: { ...base.carAdvice!, recommend: true, windowStartIso: "2026-12-14T01:15:00.000Z" } };
		assert.doesNotMatch(buildCarNeedDe(past, at0730), /anstecken/);
		const today = { ...base, carAdvice: { ...base.carAdvice!, recommend: true, windowStartIso: "2026-12-14T21:00:00.000Z" } };
		assert.match(buildCarNeedDe(today, at0730), /Bitte bis heute 22:00 Uhr anstecken/);
	});
});

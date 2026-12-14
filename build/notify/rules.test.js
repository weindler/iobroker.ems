"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const report_1 = require("../statistics/report");
const persist_1 = require("../statistics/persist");
const rules_1 = require("./rules");
const cfg = {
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
const snap = {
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
const at = (hhmmUtc) => Date.parse(`2026-11-15T${hhmmUtc}:00Z`);
(0, node_test_1.describe)("notify rules", () => {
    (0, node_test_1.it)("parseHm und Ruhezeit über Mitternacht", () => {
        strict_1.default.equal((0, rules_1.parseHm)("07:30", 0), 450);
        strict_1.default.equal((0, rules_1.parseHm)("kaputt", 99), 99);
        strict_1.default.equal((0, rules_1.inQuietHours)(23 * 60, 22 * 60, 7 * 60), true);
        strict_1.default.equal((0, rules_1.inQuietHours)(3 * 60, 22 * 60, 7 * 60), true);
        strict_1.default.equal((0, rules_1.inQuietHours)(12 * 60, 22 * 60, 7 * 60), false);
    });
    (0, node_test_1.it)("Tagesausblick genau einmal pro Tag nach der Uhrzeit", () => {
        const early = (0, rules_1.evaluateNotifications)(snap, cfg, (0, rules_1.emptyMemory)(), at("06:00"));
        strict_1.default.equal(early.messages.length, 0);
        const first = (0, rules_1.evaluateNotifications)(snap, cfg, (0, rules_1.emptyMemory)(), at("07:00"));
        strict_1.default.equal(first.messages[0].kind, "daily");
        strict_1.default.match(first.messages[0].message, /heute 7,4 kWh, morgen 5,7 kWh/);
        const again = (0, rules_1.evaluateNotifications)(snap, cfg, first.memory, at("08:00"));
        strict_1.default.equal(again.messages.length, 0);
    });
    (0, node_test_1.it)("nichts senden, wenn ausgeschaltet", () => {
        const r = (0, rules_1.evaluateNotifications)(snap, { ...cfg, enabled: false }, (0, rules_1.emptyMemory)(), at("07:00"));
        strict_1.default.equal(r.messages.length, 0);
    });
    (0, node_test_1.it)("Batterie niedrig: Text nennt die echte Entladegrenze, wenn sie unter der Warnschwelle liegt", () => {
        const m = (0, rules_1.evaluateNotifications)({ ...snap, batterySocPct: 20, batteryMinSocPct: 10 }, cfg, (0, rules_1.emptyMemory)(), at("12:00"))
            .messages.find((x) => x.kind === "battery_low");
        strict_1.default.ok(m && m.message.includes("entlädt noch bis 10 %") && !m.message.includes("jetzt aus dem Netz"));
        const m2 = (0, rules_1.evaluateNotifications)({ ...snap, batterySocPct: 10, batteryMinSocPct: 10 }, cfg, (0, rules_1.emptyMemory)(), at("12:00"))
            .messages.find((x) => x.kind === "battery_low");
        strict_1.default.ok(m2 && m2.message.includes("jetzt aus dem Netz"));
    });
    (0, node_test_1.it)("Batterie niedrig: einmal melden, nicht in Ruhezeit, wieder scharf nach Erholung", () => {
        const low = { ...snap, batterySocPct: 18 };
        const quiet = (0, rules_1.evaluateNotifications)(low, cfg, (0, rules_1.emptyMemory)(), at("22:30"));
        strict_1.default.equal(quiet.messages.filter((m) => m.kind === "battery_low").length, 0);
        const r1 = (0, rules_1.evaluateNotifications)(low, cfg, (0, rules_1.emptyMemory)(), at("12:00"));
        strict_1.default.equal(r1.messages.filter((m) => m.kind === "battery_low").length, 1);
        const r2 = (0, rules_1.evaluateNotifications)(low, cfg, r1.memory, at("12:10"));
        strict_1.default.equal(r2.messages.filter((m) => m.kind === "battery_low").length, 0);
        const r3 = (0, rules_1.evaluateNotifications)({ ...snap, batterySocPct: 40 }, cfg, r2.memory, at("14:00"));
        strict_1.default.equal(r3.memory.batteryLowArmed, true);
    });
    (0, node_test_1.it)("Auto: Start-Zustand wird nicht gemeldet, nur Wechsel", () => {
        const r0 = (0, rules_1.evaluateNotifications)({ ...snap, carCharging: true }, cfg, (0, rules_1.emptyMemory)(), at("12:00"));
        strict_1.default.equal(r0.messages.filter((m) => m.kind.startsWith("car")).length, 0);
        const r1 = (0, rules_1.evaluateNotifications)({ ...snap, carCharging: false }, cfg, r0.memory, at("12:05"));
        strict_1.default.equal(r1.messages[0].kind, "car_finished");
        const r2 = (0, rules_1.evaluateNotifications)({ ...snap, carCharging: true }, cfg, r1.memory, at("12:10"));
        strict_1.default.equal(r2.messages[0].kind, "car_started");
    });
    (0, node_test_1.it)("Störung kommt auch nachts, aber höchstens alle 6 Stunden", () => {
        const bad = { ...snap, wallboxFaultActive: true, wallboxFaultReasonDe: "Ladepunkt nicht erreichbar" };
        const r1 = (0, rules_1.evaluateNotifications)(bad, cfg, (0, rules_1.emptyMemory)(), at("23:30"));
        strict_1.default.equal(r1.messages.filter((m) => m.kind === "alert").length, 1);
        strict_1.default.equal(r1.messages.find((m) => m.kind === "alert")?.priority, 1);
        const r2 = (0, rules_1.evaluateNotifications)(bad, cfg, r1.memory, at("23:40"));
        strict_1.default.equal(r2.messages.filter((m) => m.kind === "alert").length, 0);
    });
    (0, node_test_1.it)("Zustand „partial“ meldet erst nach 10 Minuten (Sonnen-Neustart ~1 Min. = kein Alarm)", () => {
        const bad = { ...snap, health: "partial", healthDetailDe: "Fehlend/leer: Batterie SOC (kein Wert)" };
        const r1 = (0, rules_1.evaluateNotifications)(bad, cfg, (0, rules_1.emptyMemory)(), at("23:12"));
        strict_1.default.equal(r1.messages.filter((m) => m.kind === "alert").length, 0);
        // eine Minute später wieder ok → Zähler zurück, kein Alarm
        const r2 = (0, rules_1.evaluateNotifications)(snap, cfg, r1.memory, at("23:13"));
        strict_1.default.equal(r2.messages.filter((m) => m.kind === "alert").length, 0);
        const r3 = (0, rules_1.evaluateNotifications)(bad, cfg, r2.memory, at("23:20"));
        strict_1.default.equal(r3.messages.filter((m) => m.kind === "alert").length, 0);
        // dauerhaft gestört: nach 10 Minuten kommt die Meldung mit Angabe, was fehlt
        const r4 = (0, rules_1.evaluateNotifications)(bad, cfg, r3.memory, at("23:30"));
        const alert = r4.messages.find((m) => m.kind === "alert");
        strict_1.default.ok(alert);
        strict_1.default.match(alert.message, /seit 10 Minuten/);
        strict_1.default.match(alert.message, /Batterie SOC/);
    });
    (0, node_test_1.it)("Tagesausblick ohne Daten bleibt lesbar", () => {
        const m = (0, rules_1.buildDailyMessage)({ ...snap, pvTodayKwh: null, pvTomorrowKwh: null, batterySocPct: null, priceNowCt: null, carConnected: false });
        strict_1.default.match(m.message, /noch keine Prognose/);
    });
});
(0, node_test_1.describe)("Tagesausblick Inhalt", () => {
    (0, node_test_1.it)("enthält keine technischen Planungstexte", () => {
        const m = (0, rules_1.buildDailyMessage)({ ...snap, batteryPlanDe: "Unified plant Batterie-Ladung. Noch nicht berechenbar, es fehlt: Wirkungsgrad" });
        strict_1.default.equal(/Unified|berechenbar|Wirkungsgrad/.test(m.message), false);
        strict_1.default.match(m.message, /Batterie: 39 %/);
    });
});
(0, node_test_1.describe)("Anstecken-Tipp", () => {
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
    (0, node_test_1.it)("einmal am Tag ab 18:00", () => {
        const r1 = (0, rules_1.evaluateNotifications)(snap, cfg, (0, rules_1.emptyMemory)(), t);
        strict_1.default.equal(r1.messages.filter((m) => m.kind === "car_tip").length, 1);
        const r2 = (0, rules_1.evaluateNotifications)(snap, cfg, r1.memory, t + 600_000);
        strict_1.default.equal(r2.messages.filter((m) => m.kind === "car_tip").length, 0);
    });
    (0, node_test_1.it)("nicht vor 18:00 und nicht wenn angesteckt", () => {
        strict_1.default.equal((0, rules_1.evaluateNotifications)(snap, cfg, (0, rules_1.emptyMemory)(), Date.UTC(2026, 11, 12, 15, 0)).messages.length, 0);
        strict_1.default.equal((0, rules_1.evaluateNotifications)({ ...snap, carConnected: true }, cfg, (0, rules_1.emptyMemory)(), t).messages.length, 0);
    });
});
(0, node_test_1.describe)("Tagesbericht mit Auto und Statistik", () => {
    (0, node_test_1.it)("enthält Klartext, Auto-Bedarf und Statistik", () => {
        const d = (0, persist_1.emptyDayRecord)("2026-12-12");
        d.mobility.homeGridKwh = 12;
        d.mobility.homePvKwh = 0;
        d.mobility.provisionalCostEur = 3.6;
        d.home.gridImportKwh = 18;
        d.home.dynamicCostEur = 6.3;
        d.home.gridExportKwh = 0.4;
        const report = (0, report_1.buildStatisticsReport)({ "2026-12-12": d }, "2026-12-13");
        const m = (0, rules_1.buildDailyMessage)({
            pvTodayKwh: 2, pvTomorrowKwh: 3, batterySocPct: 50, priceNowCt: 30.5, batteryPlanDe: "",
            carConnected: false, carCharging: false, carSocPct: 48, carLimitPct: 80,
            wallboxFaultActive: false, wallboxFaultReasonDe: "", health: "ok",
            plainTextDe: "Heute 2 kWh Sonne erwartet.",
            carRemainingKwh: 18.5,
            carAdvice: { recommend: true, textDe: "", windowStartIso: "2026-12-13T02:45:00.000Z", windowEndIso: "2026-12-13T05:45:00.000Z", windowAvgCt: 28.2 },
            report,
            timezone: "Europe/Berlin",
        }, Date.parse("2026-12-12T20:00:00Z"));
        strict_1.default.equal(m.title, "EMS · Tagesbericht");
        strict_1.default.match(m.message, /Heute 2 kWh Sonne erwartet/);
        strict_1.default.match(m.message, /Auto bis 80 % \(evcc-Limit\): noch 18,5 kWh/);
        strict_1.default.match(m.message, /ca\. 5,22 €/);
        strict_1.default.match(m.message, /Bitte bis So\.? 03:45 Uhr anstecken/);
        strict_1.default.match(m.message, /Netzbezug: 18,0 kWh · 6,30 €/);
        strict_1.default.match(m.message, /Gestern: 12,0 kWh · 3,60 € · Ø 30,0 ct/);
        strict_1.default.match(m.message, /Monat Dezember: 12,0 kWh/);
        strict_1.default.match(m.message, /Jahr 2026/);
        strict_1.default.ok(m.message.length < 4096);
    });
    (0, node_test_1.it)("Fall 14.12.: kein Anstecken-Hinweis, wenn Laden nicht nötig oder das Fenster schon vorbei ist", () => {
        const base = {
            ...snap, carConnected: false, carSocPct: 75, carLimitPct: 80, carRemainingKwh: 4.5, timezone: "Europe/Berlin",
            carAdvice: { recommend: false, textDe: "", windowStartIso: "2026-12-15T01:15:00.000Z", windowEndIso: null, windowAvgCt: 32.8 },
        };
        const at0730 = Date.parse("2026-12-14T06:30:00Z");
        strict_1.default.doesNotMatch((0, rules_1.buildCarNeedDe)(base, at0730), /anstecken/);
        const past = { ...base, carAdvice: { ...base.carAdvice, recommend: true, windowStartIso: "2026-12-14T01:15:00.000Z" } };
        strict_1.default.doesNotMatch((0, rules_1.buildCarNeedDe)(past, at0730), /anstecken/);
        const today = { ...base, carAdvice: { ...base.carAdvice, recommend: true, windowStartIso: "2026-12-14T21:00:00.000Z" } };
        strict_1.default.match((0, rules_1.buildCarNeedDe)(today, at0730), /Bitte bis heute 22:00 Uhr anstecken/);
    });
});

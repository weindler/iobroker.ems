"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const plain_text_1 = require("./plain_text");
const TZ = "Europe/Berlin";
// Sa 12.12.2026 18:00 lokal = 17:00 UTC
const NOW = Date.UTC(2026, 11, 12, 17, 0);
function slots(fromMs, hours, price) {
    return Array.from({ length: hours }, (_, i) => ({ startMs: fromMs + i * 3_600_000, importCt: price(i) }));
}
(0, node_test_1.describe)("Kalender und Zeit", () => {
    (0, node_test_1.it)("Arbeitstag nur Mo–Fr ohne Urlaub/Feiertag", () => {
        strict_1.default.equal((0, plain_text_1.isWorkday)({ weekday: 1, vacation: false, holiday: false }), true);
        strict_1.default.equal((0, plain_text_1.isWorkday)({ weekday: 6, vacation: false, holiday: false }), false);
        strict_1.default.equal((0, plain_text_1.isWorkday)({ weekday: 3, vacation: true, holiday: false }), false);
        strict_1.default.equal((0, plain_text_1.isWorkday)({ weekday: 3, vacation: false, holiday: true }), false);
        strict_1.default.equal((0, plain_text_1.isWorkday)({ weekday: 3, vacation: null, holiday: null }), true);
    });
    (0, node_test_1.it)("lokale Uhrzeit morgen 05:15", () => {
        const t = (0, plain_text_1.localTimeMs)(NOW, 1, 5 * 60 + 15, TZ);
        strict_1.default.equal(new Date(t).toISOString(), "2026-12-13T04:15:00.000Z");
    });
});
(0, node_test_1.describe)("cheapestWindow", () => {
    (0, node_test_1.it)("findet das billigste 3-h-Fenster", () => {
        const s = slots(NOW, 24, (h) => (h >= 8 && h < 11 ? 20 : 35));
        const w = (0, plain_text_1.cheapestWindow)(s, NOW, NOW + 24 * 3_600_000, 3 * 3_600_000);
        strict_1.default.equal(w?.startMs, NOW + 8 * 3_600_000);
        strict_1.default.equal(w?.avgCt, 20);
    });
});
(0, node_test_1.describe)("buildCarAdvice", () => {
    const base = {
        nowMs: NOW,
        timezone: TZ,
        carConnected: false,
        carCharging: false,
        workdayToday: false,
        workdayTomorrow: false,
        departureMin: 345,
        bufferMin: 30,
        remindBelowPct: 40,
        minSpreadCt: 8,
        windowMin: 180,
    };
    (0, node_test_1.it)("unter 40 % immer erinnern", () => {
        const a = (0, plain_text_1.buildCarAdvice)({ ...base, carSocPct: 35, slots: slots(NOW, 24, () => 30) });
        strict_1.default.equal(a.recommend, true);
        strict_1.default.match(a.textDe, /bitte laden/);
    });
    (0, node_test_1.it)("über 40 % nur bei großem Preisvorteil", () => {
        const flat = (0, plain_text_1.buildCarAdvice)({ ...base, carSocPct: 60, slots: slots(NOW, 24, () => 30) });
        strict_1.default.equal(flat.recommend, false);
        const big = (0, plain_text_1.buildCarAdvice)({ ...base, carSocPct: 60, slots: slots(NOW, 24, (h) => (h >= 8 && h < 11 ? 15 : 35)) });
        strict_1.default.equal(big.recommend, true);
    });
    (0, node_test_1.it)("Arbeitstag morgen: Fenster endet vor 05:15", () => {
        // billigste Stunden morgen 06–09 Uhr lokal — liegen nach der Frist
        const s = slots(NOW, 24, (h) => (h >= 12 && h < 15 ? 10 : h >= 7 && h < 10 ? 20 : 35));
        const a = (0, plain_text_1.buildCarAdvice)({ ...base, workdayTomorrow: true, carSocPct: 30, slots: s });
        strict_1.default.ok(a.window && a.window.endMs <= Date.UTC(2026, 11, 13, 4, 15));
        strict_1.default.match(a.textDe, /Fertig bis morgen 05:15/);
    });
    (0, node_test_1.it)("ohne Ladestand kein Text", () => {
        strict_1.default.equal((0, plain_text_1.buildCarAdvice)({ ...base, carSocPct: null, slots: [] }).textDe, "");
    });
});
(0, node_test_1.describe)("buildPlainTextDe", () => {
    (0, node_test_1.it)("zeigt die Ersparnis des Plans (Wunsch 27.12.)", () => {
        const base = {
            nowMs: NOW, timezone: TZ, batterySocPct: 26, batteryEndSocPct: 40, pvTodayKwh: 1,
            controlPath: "direct", executionMode: "live", carText: "",
        };
        const t = (0, plain_text_1.buildPlainTextDe)({ ...base, gridCharge: { usable: true, energyKwh: 8.1, targetSocPct: 95, startIso: "2026-12-13T01:30:00Z", endIso: "2026-12-13T03:45:00Z", reasonDe: "", benefitCt: 58 } });
        strict_1.default.match(t, /Ersparnis durch diesen Plan gegenüber normalem Eigenverbrauch: rund 58 ct\./);
        const t2 = (0, plain_text_1.buildPlainTextDe)({ ...base, gridCharge: { usable: true, energyKwh: 8.1, targetSocPct: 95, startIso: null, endIso: null, reasonDe: "", benefitCt: 134 } });
        strict_1.default.match(t2, /rund 1,34 €\./);
    });
    (0, node_test_1.it)("kurzer Klartext mit Netzladen und Trockenlauf-Hinweis", () => {
        const t = (0, plain_text_1.buildPlainTextDe)({
            nowMs: NOW,
            timezone: TZ,
            batterySocPct: 68,
            batteryEndSocPct: 30,
            pvTodayKwh: 4.2,
            gridCharge: { usable: true, energyKwh: 2.1, targetSocPct: 45, startIso: "2026-12-13T01:00:00Z", endIso: "2026-12-13T02:00:00Z", reasonDe: "" },
            controlPath: "direct",
            executionMode: "dryrun",
            carText: "Auto bei 48 %.",
        });
        strict_1.default.match(t, /Heute 4,2 kWh Sonne/);
        strict_1.default.match(t, /Netzladen geplant: 2,1 kWh morgen 02:00–03:00 Uhr bis 45 %/);
        strict_1.default.match(t, /Trockenlauf/);
    });
    (0, node_test_1.it)("Halten mit Ende und PV mit bisher erzeugt", () => {
        const t = (0, plain_text_1.buildPlainTextDe)({
            nowMs: NOW,
            timezone: TZ,
            batterySocPct: 70,
            batteryEndSocPct: 48,
            pvTodayKwh: 2.7,
            pvActualKwh: 1.5,
            gridCharge: { usable: true, energyKwh: 0, targetSocPct: null, startIso: null, endIso: null, reasonDe: "", holdEndIso: "2026-12-13T14:30:00Z" },
            controlPath: "direct",
            executionMode: "live",
            carText: "",
        });
        strict_1.default.match(t, /2,7 kWh Sonne erwartet, davon 1,5 kWh schon erzeugt/);
        strict_1.default.match(t, /Kein Netzladen nötig/);
        strict_1.default.match(t, /bis morgen 15:30 Uhr gehalten/);
    });
    (0, node_test_1.it)("Halten erst später: sagt ab wann, behauptet kein Halten jetzt", () => {
        const base = {
            nowMs: NOW,
            timezone: TZ,
            batterySocPct: 75,
            batteryEndSocPct: 50,
            pvTodayKwh: 2.7,
            pvActualKwh: 2.3,
            controlPath: "direct",
            executionMode: "live",
            carText: "",
        };
        const later = (0, plain_text_1.buildPlainTextDe)({
            ...base,
            holdingNow: false,
            gridCharge: { usable: true, energyKwh: 0, targetSocPct: null, startIso: null, endIso: null, reasonDe: "",
                holdStartIso: new Date(NOW + 30 * 60_000).toISOString(), holdEndIso: new Date(NOW + 90 * 60_000).toISOString() },
        });
        strict_1.default.match(later, /Von .* bis .* Uhr wird die Batterie gehalten/);
        strict_1.default.match(later, /Bis dahin versorgt sie das Haus normal/);
        strict_1.default.doesNotMatch(later, /Sie entlädt nicht/);
        const notHolding = (0, plain_text_1.buildPlainTextDe)({
            ...base,
            holdingNow: false,
            gridCharge: { usable: true, energyKwh: 0, targetSocPct: null, startIso: null, endIso: null, reasonDe: "",
                holdStartIso: new Date(NOW - 30 * 60_000).toISOString(), holdEndIso: new Date(NOW + 90 * 60_000).toISOString() },
        });
        strict_1.default.match(notHolding, /Laut Plan soll die Batterie bis/);
        strict_1.default.doesNotMatch(notHolding, /Sie entlädt nicht/);
    });
});

"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const direct_output_1 = require("./direct_output");
const cfg = { manualModeValue: 1, selfModeValue: 2, normalBackupBufferPct: 10 };
const base = {
    modeValue: 2,
    chargeSetpointW: 2377,
    backupBufferPct: 10,
    socPct: 50,
    reachable: true,
    deviceFault: false,
};
(0, node_test_1.describe)("Ladekurve", () => {
    (0, node_test_1.it)("Stufen wie im alten Skript", () => {
        strict_1.default.deepEqual([0, 4, 5, 9, 10, 50, 89, 90, 94, 95, 97, 98, 100].map(direct_output_1.gentleChargeFactor), [0.2, 0.2, 0.5, 0.5, 1, 1, 1, 0.5, 0.5, 0.3, 0.3, 0.2, 0.2]);
    });
    (0, node_test_1.it)("maximale Ladeleistung ist harte Obergrenze", () => {
        strict_1.default.equal((0, direct_output_1.directChargePowerW)({ maxChargeW: 4200, socPct: 50, gentle: true }), 4200);
        strict_1.default.equal((0, direct_output_1.directChargePowerW)({ maxChargeW: 4200, socPct: 96, gentle: true }), 1260);
        strict_1.default.equal((0, direct_output_1.directChargePowerW)({ maxChargeW: 4200, socPct: 99, gentle: false }), 4200);
        strict_1.default.equal((0, direct_output_1.directChargePowerW)({ maxChargeW: 0, socPct: 50, gentle: true }), 0);
    });
    (0, node_test_1.it)("Ladedauer mit Kurve ist länger als ohne", () => {
        const a = (0, direct_output_1.estimateChargeMinutes)({ socFromPct: 10, socToPct: 100, capacityKwh: 9.4, maxChargeW: 4200, gentle: true });
        const b = (0, direct_output_1.estimateChargeMinutes)({ socFromPct: 10, socToPct: 100, capacityKwh: 9.4, maxChargeW: 4200, gentle: false });
        strict_1.default.ok(a > b, `${a} > ${b}`);
        strict_1.default.ok(b >= 115 && b <= 125, `ohne Kurve ~121 min, ist ${b}`);
    });
});
(0, node_test_1.describe)("planDirectOutputStep", () => {
    (0, node_test_1.it)("Laden: erst Modus, dann Wert", () => {
        const s1 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s1.writes, [{ kind: "operating_mode", value: 1 }]);
        const s2 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, { ...base, modeValue: 1 }, cfg, s1.next, 5000);
        strict_1.default.deepEqual(s2.writes, [{ kind: "charge_power", value: 4200 }]);
        const s3 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, { ...base, modeValue: 1, chargeSetpointW: 4200 }, cfg, s2.next, 9000);
        strict_1.default.deepEqual(s3.writes, []);
    });
    (0, node_test_1.it)("Modus wird nicht im Sekundentakt wiederholt", () => {
        const s1 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        const s2 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s1.next, 2000);
        strict_1.default.deepEqual(s2.writes, []);
        const s3 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s2.next, 1000 + direct_output_1.DIRECT_REWRITE_MIN_MS);
        strict_1.default.deepEqual(s3.writes, [{ kind: "operating_mode", value: 1 }]);
    });
    (0, node_test_1.it)("Halten: Puffer = Ladestand, wird nach oben nachgezogen und nie über dem Ladestand gelassen", () => {
        const s1 = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 68 }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s1.writes, [{ kind: "backup_buffer", value: 68 }]);
        // Ladestand steigt durch PV — Puffer wird nachgezogen.
        const s2 = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 72, backupBufferPct: 68 }, cfg, s1.next, 60_000);
        strict_1.default.deepEqual(s2.writes, [{ kind: "backup_buffer", value: 72 }]);
        // Ladestand liegt unter dem Puffer — Puffer auf den Ladestand senken, sonst lädt die Sonnen aus dem Netz nach.
        const s3 = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 71, backupBufferPct: 72 }, cfg, s2.next, 120_000);
        strict_1.default.deepEqual(s3.writes, [{ kind: "backup_buffer", value: 71 }]);
    });
    (0, node_test_1.it)("Fall 19.12.: Halte-Puffer 57 % bei Ladestand 55 % wird auf 55 % gesenkt (keine Netzladung durch den Puffer)", () => {
        const s1 = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 57 }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s1.writes, [{ kind: "backup_buffer", value: 57 }]);
        const s2 = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 55, backupBufferPct: 57 }, cfg, s1.next, 60_000);
        strict_1.default.deepEqual(s2.writes, [{ kind: "backup_buffer", value: 55 }]);
        strict_1.default.equal(s2.next.holdBufferPct, 55);
    });
    (0, node_test_1.it)("Halte-Puffer wird abgerundet (55,6 % → 55 %), nie aufgerundet über den Ladestand", () => {
        const s1 = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 55.6 }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s1.writes, [{ kind: "backup_buffer", value: 55 }]);
    });
    (0, node_test_1.it)("Halten aus Handbetrieb: erst zurück auf Eigenverbrauch", () => {
        const s = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, modeValue: 1 }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s.writes, [{ kind: "operating_mode", value: 2 }]);
    });
    (0, node_test_1.it)("Normal: Puffer zurück auf 10 %, Ladewert wird nicht angefasst", () => {
        const s = (0, direct_output_1.planDirectOutputStep)({ mode: "normal", chargeW: 0, reasonDe: "" }, { ...base, backupBufferPct: 68 }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s.writes, [{ kind: "backup_buffer", value: 10 }]);
        const ok = (0, direct_output_1.planDirectOutputStep)({ mode: "normal", chargeW: 0, reasonDe: "" }, base, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(ok.writes, []);
    });
    (0, node_test_1.it)("Puffer nie unter 10 %", () => {
        const s = (0, direct_output_1.planDirectOutputStep)({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 4, backupBufferPct: 50 }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s.writes, [{ kind: "backup_buffer", value: 10 }]);
    });
    (0, node_test_1.it)("Sonnen nicht erreichbar: nichts schreiben, danach Wartezeit, dann Abgleich", () => {
        const s1 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, { ...base, reachable: false }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s1.writes, []);
        const s2 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s1.next, 91_000);
        strict_1.default.deepEqual(s2.writes, []);
        strict_1.default.deepEqual(s2.restartEpisode, { startMs: 1000, endMs: 91_000 });
        const s3 = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s2.next, 91_000 + direct_output_1.DIRECT_RECONNECT_GRACE_MS);
        strict_1.default.deepEqual(s3.writes, [{ kind: "operating_mode", value: 1 }]);
    });
    (0, node_test_1.it)("Störung: kein Laden, zurück auf Eigenverbrauch", () => {
        const s = (0, direct_output_1.planDirectOutputStep)({ mode: "charge", chargeW: 4200, reasonDe: "" }, { ...base, modeValue: 1, deviceFault: true }, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 1000);
        strict_1.default.deepEqual(s.writes, [{ kind: "operating_mode", value: 2 }]);
    });
});
(0, node_test_1.describe)("Hilfsfunktionen", () => {
    (0, node_test_1.it)("Halten bei Schnellladen nur, wenn das Auto wirklich lädt", () => {
        strict_1.default.equal((0, direct_output_1.evGridChargeNeedsHold)({ evConflict: true, evCharging: true, evChargePowerW: 7000 }), true);
        strict_1.default.equal((0, direct_output_1.evGridChargeNeedsHold)({ evConflict: true, evCharging: false, evChargePowerW: 0 }), false);
        strict_1.default.equal((0, direct_output_1.evGridChargeNeedsHold)({ evConflict: false, evCharging: true, evChargePowerW: 7000 }), false);
    });
    (0, node_test_1.it)("Sonnen-Instanz und Störung", () => {
        strict_1.default.equal((0, direct_output_1.sonnenPrefixFromStateId)("sonnen.0.configurations.EM_OperatingMode"), "sonnen.0");
        strict_1.default.equal((0, direct_output_1.sonnenDeviceFault)({ dcShutdownReason: "Running", systemStatus: "OnGrid" }), false);
        strict_1.default.equal((0, direct_output_1.sonnenDeviceFault)({ dcShutdownReason: "Critical BMS Alarm", systemStatus: "OnGrid" }), true);
        strict_1.default.equal((0, direct_output_1.sonnenDeviceFault)({ dcShutdownReason: null, systemStatus: "OffGrid" }), true);
        strict_1.default.equal((0, direct_output_1.sonnenDeviceFault)({ dcShutdownReason: null, systemStatus: null }), false);
    });
});
(0, node_test_1.describe)("latchPlanMode (Viertelstunde)", () => {
    const Q = 15 * 60_000;
    const t0 = Date.UTC(2026, 11, 12, 14, 0); // 15:00 Ortszeit, Viertelstunden-Beginn
    (0, node_test_1.it)("erster Wechsel in der Viertelstunde gilt sofort, auch wenn der Plan ihn spät meldet", () => {
        const a = (0, direct_output_1.latchPlanMode)(null, t0 + 10_000, { mode: "normal", reasonDe: "Normal." });
        strict_1.default.equal(a.mode, "normal");
        // Plan meldet das Halten 15:00–15:15 erst um 15:02 → muss sofort halten.
        const b = (0, direct_output_1.latchPlanMode)(a.latch, t0 + 2 * 60_000, { mode: "hold", reasonDe: "Halten." });
        strict_1.default.equal(b.mode, "hold");
    });
    (0, node_test_1.it)("zweiter Wechsel in derselben Viertelstunde wird bis zur nächsten aufgeschoben", () => {
        const a = (0, direct_output_1.latchPlanMode)(null, t0 + 10_000, { mode: "normal", reasonDe: "Normal." });
        const b = (0, direct_output_1.latchPlanMode)(a.latch, t0 + 60_000, { mode: "hold", reasonDe: "Halten." });
        const c = (0, direct_output_1.latchPlanMode)(b.latch, t0 + 9 * 60_000, { mode: "normal", reasonDe: "Normal." });
        strict_1.default.equal(c.mode, "hold");
        strict_1.default.match(c.reasonDe, /nächsten Viertelstunde \(15:15 Uhr\)/);
        const d = (0, direct_output_1.latchPlanMode)(c.latch, t0 + Q + 5_000, { mode: "normal", reasonDe: "Normal." });
        strict_1.default.equal(d.mode, "normal");
    });
    (0, node_test_1.it)("Laden beginnt und endet sofort", () => {
        const a = (0, direct_output_1.latchPlanMode)(null, t0 + 60_000, { mode: "charge", reasonDe: "Laden." });
        const b = (0, direct_output_1.latchPlanMode)(a.latch, t0 + 2 * 60_000, { mode: "normal", reasonDe: "Ziel erreicht." });
        strict_1.default.equal(b.mode, "normal");
        const c = (0, direct_output_1.latchPlanMode)(b.latch, t0 + 3 * 60_000, { mode: "charge", reasonDe: "Laden." });
        strict_1.default.equal(c.mode, "charge");
    });
});
(0, node_test_1.describe)("planHoldReasonDe (Plan sagt Hold → wird geschrieben)", () => {
    (0, node_test_1.it)("jedes Hold-Signal der Planung führt zu Hold, auch wenn das Auto noch nicht lädt", () => {
        strict_1.default.match((0, direct_output_1.planHoldReasonDe)({ constraintHoldFresh: false, evChargeHold: true, holdPlanned: false }) ?? "", /Grid Rewards/);
        strict_1.default.match((0, direct_output_1.planHoldReasonDe)({ constraintHoldFresh: true, evChargeHold: false, holdPlanned: false }) ?? "", /Plan: Batterie halten/);
        strict_1.default.match((0, direct_output_1.planHoldReasonDe)({ constraintHoldFresh: false, evChargeHold: false, holdPlanned: true }) ?? "", /Plan: Batterie halten/);
    });
    (0, node_test_1.it)("ohne Hold-Signal kein Hold", () => {
        strict_1.default.equal((0, direct_output_1.planHoldReasonDe)({ constraintHoldFresh: false, evChargeHold: false, holdPlanned: false }), null);
    });
});
(0, node_test_1.describe)("chargeWithEvW (Auto + Batterie gleichzeitig am Hausanschluss)", () => {
    (0, node_test_1.it)("kürzt auf den Rest des Hausanschlusses", () => {
        strict_1.default.equal((0, direct_output_1.chargeWithEvW)({ chargeW: 4200, evPowerW: 7400, gridLimitW: 11000 }), 2100);
    });
    (0, node_test_1.it)("ohne Rest kein Laden", () => {
        strict_1.default.equal((0, direct_output_1.chargeWithEvW)({ chargeW: 4200, evPowerW: 9500, gridLimitW: 11000 }), 0);
    });
    (0, node_test_1.it)("ohne bekannte Grenze keine Kürzung", () => {
        strict_1.default.equal((0, direct_output_1.chargeWithEvW)({ chargeW: 3000, evPowerW: 7400, gridLimitW: null }), 3000);
    });
});
(0, node_test_1.describe)("Ladebefehl nur senden, wenn er älter als Moduswechsel/Neustart ist", () => {
    const manual = { ...base, modeValue: 1, chargeSetpointW: 4200 };
    const L = { mode: "charge", chargeW: 4200, reasonDe: "" };
    (0, node_test_1.it)("alter Wert von gestern, Modus danach gewechselt → senden", () => {
        const a = { ...manual, chargeSetpointAtMs: 1000, modeChangedMs: 5000 };
        const s = (0, direct_output_1.planDirectOutputStep)(L, a, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 9000);
        strict_1.default.deepEqual(s.writes, [{ kind: "charge_power", value: 4200 }]);
    });
    (0, node_test_1.it)("Befehl nach dem Moduswechsel gesendet → nicht erneut senden", () => {
        const a = { ...manual, chargeSetpointAtMs: 6000, modeChangedMs: 5000 };
        const s = (0, direct_output_1.planDirectOutputStep)(L, a, cfg, direct_output_1.DIRECT_OUTPUT_INITIAL, 9000);
        strict_1.default.deepEqual(s.writes, []);
    });
    (0, node_test_1.it)("Befehl älter als Sonnen-Neustart → senden", () => {
        const a = { ...manual, chargeSetpointAtMs: 6000, modeChangedMs: 5000 };
        const st = { ...direct_output_1.DIRECT_OUTPUT_INITIAL, reconnectedAtMs: 8000 };
        const s = (0, direct_output_1.planDirectOutputStep)(L, a, cfg, st, 8000 + direct_output_1.DIRECT_RECONNECT_GRACE_MS + 1);
        strict_1.default.deepEqual(s.writes, [{ kind: "charge_power", value: 4200 }]);
    });
});
(0, node_test_1.describe)("plannedChargeW (Fall 27.12. 07:15: 0,4 kWh geplant, voll geladen)", () => {
    (0, node_test_1.it)("lädt nur so viel wie die Viertelstunde vorsieht", () => {
        strict_1.default.equal((0, direct_output_1.plannedChargeW)({ curveW: 4200, plannedW: 1648, fromPlan: true }), 1648);
    });
    (0, node_test_1.it)("nie mehr als die Ladekurve", () => {
        strict_1.default.equal((0, direct_output_1.plannedChargeW)({ curveW: 2100, plannedW: 4164, fromPlan: true }), 2100);
    });
    (0, node_test_1.it)("Pflege-Volladung / manuell: volle Kurve", () => {
        strict_1.default.equal((0, direct_output_1.plannedChargeW)({ curveW: 4200, plannedW: 1648, fromPlan: false }), 4200);
    });
    (0, node_test_1.it)("ohne Planleistung: volle Kurve, Kleinstleistung angehoben", () => {
        strict_1.default.equal((0, direct_output_1.plannedChargeW)({ curveW: 4200, plannedW: null, fromPlan: true }), 4200);
        strict_1.default.equal((0, direct_output_1.plannedChargeW)({ curveW: 4200, plannedW: 80, fromPlan: true }), 300);
    });
});
(0, node_test_1.describe)("planChargeStopReached (Fall 27.12.: Ziel 22 %, lud weiter)", () => {
    (0, node_test_1.it)("stoppt bei Erreichen des Viertelstunden-Ziels", () => {
        strict_1.default.equal((0, direct_output_1.planChargeStopReached)({ stopSocPct: 21.8, socPct: 21, planFresh: true }), false);
        strict_1.default.equal((0, direct_output_1.planChargeStopReached)({ stopSocPct: 21.8, socPct: 22, planFresh: true }), true);
        strict_1.default.equal((0, direct_output_1.planChargeStopReached)({ stopSocPct: 22, socPct: 23, planFresh: true }), true);
    });
    (0, node_test_1.it)("kein Stopp ohne frischen Plan oder ohne Ziel", () => {
        strict_1.default.equal((0, direct_output_1.planChargeStopReached)({ stopSocPct: 22, socPct: 25, planFresh: false }), false);
        strict_1.default.equal((0, direct_output_1.planChargeStopReached)({ stopSocPct: null, socPct: 25, planFresh: true }), false);
    });
});
const direct_decide_1 = require("./direct_decide");
(0, node_test_1.describe)("decideDirectBattery: Ladeziel erreicht → halten statt entladen", () => {
    const base = {
        nowMs: Date.parse("2026-12-27T03:35:00Z"), currentlyCharging: true, planFresh: true,
        manual: { charge: false, statusDe: "Aus." }, topOffUntilIso: "", topOffLatched: false, chargeStopSocPct: null,
        planLatch: null, evHold: false, holdSignals: { constraintHoldFresh: false, evChargeHold: false, holdPlanned: false },
        maxSocPct: 100, maxChargeW: 4200, gentle: true, ev: { powerW: null, gridLimitW: 30000 },
    };
    const intent = (target, w) => ({
        requestId: "r", action: "grid_charge", targetSocPct: target, maxChargeW: w, maxDischargeW: null,
        energySource: "grid", validFrom: null, validUntil: null, issuedAt: null, reason: "", source: "daily_plan",
    });
    (0, node_test_1.it)("unter dem Ziel: laden mit Planleistung", () => {
        const d = (0, direct_decide_1.decideDirectBattery)({ ...base, socPct: 20, intent: intent(25, 1600) });
        strict_1.default.equal(d.mode, "charge");
        strict_1.default.equal(d.chargeW, 1600);
    });
    (0, node_test_1.it)("Ziel erreicht (mit 2 % Spielraum während des Ladens): halten", () => {
        strict_1.default.equal((0, direct_decide_1.decideDirectBattery)({ ...base, socPct: 26, intent: intent(25, 1600) }).mode, "charge");
        strict_1.default.equal((0, direct_decide_1.decideDirectBattery)({ ...base, socPct: 27, intent: intent(25, 1600) }).mode, "hold");
    });
    (0, node_test_1.it)("Blockziel erreicht: halten — knapp darunter weiterladen (kein Aussetzer)", () => {
        strict_1.default.equal((0, direct_decide_1.decideDirectBattery)({ ...base, socPct: 22, chargeStopSocPct: 22, intent: intent(92, 4200) }).mode, "charge");
        strict_1.default.equal((0, direct_decide_1.decideDirectBattery)({ ...base, socPct: 24, chargeStopSocPct: 22, intent: intent(92, 4200) }).mode, "hold");
    });
});
(0, node_test_1.describe)("decideDirectBattery: Halten → Eigenverbrauch erst an der Viertelstundengrenze (30.12. 08:46)", () => {
    const intentNormal = {
        requestId: "r", action: "self_consumption", targetSocPct: null, maxChargeW: 0, maxDischargeW: null,
        energySource: "any", validFrom: null, validUntil: null, issuedAt: null, reason: "", source: "daily_plan",
    };
    const base = {
        currentlyCharging: false, planFresh: true, socPct: 82, intent: intentNormal,
        manual: { charge: false, statusDe: "Aus." }, topOffUntilIso: "", topOffLatched: false, chargeStopSocPct: null,
        planLatch: null, evHold: false, holdSignals: { constraintHoldFresh: false, evChargeHold: false, holdPlanned: false },
        maxSocPct: 100, maxChargeW: 4200, gentle: true, ev: { powerW: null, gridLimitW: 30000 },
    };
    (0, node_test_1.it)("in derselben Viertelstunde bleibt Halten", () => {
        const d = (0, direct_decide_1.decideDirectBattery)({ ...base, nowMs: Date.parse("2026-12-30T07:50:00Z"), holdSinceMs: Date.parse("2026-12-30T07:46:40Z") });
        strict_1.default.equal(d.mode, "hold");
        strict_1.default.equal(d.holdSinceMs, Date.parse("2026-12-30T07:46:40Z"));
    });
    (0, node_test_1.it)("ab der nächsten Viertelstunde Eigenverbrauch", () => {
        const d = (0, direct_decide_1.decideDirectBattery)({ ...base, nowMs: Date.parse("2026-12-30T08:00:10Z"), holdSinceMs: Date.parse("2026-12-30T07:46:40Z") });
        strict_1.default.equal(d.mode, "normal");
        strict_1.default.equal(d.holdSinceMs, null);
    });
});

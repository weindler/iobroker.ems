import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	plannedChargeW,
	planChargeStopReached,
	DIRECT_OUTPUT_INITIAL,
	DIRECT_RECONNECT_GRACE_MS,
	DIRECT_REWRITE_MIN_MS,
	directChargePowerW,
	estimateChargeMinutes,
	evGridChargeNeedsHold,
	gentleChargeFactor,
	latchPlanMode,
	planHoldReasonDe,
	chargeWithEvW,
	planDirectOutputStep,
	sonnenDeviceFault,
	sonnenPrefixFromStateId,
	type DirectActual,
} from "./direct_output";

const cfg = { manualModeValue: 1, selfModeValue: 2, normalBackupBufferPct: 10 };
const base: DirectActual = {
	modeValue: 2,
	chargeSetpointW: 2377,
	backupBufferPct: 10,
	socPct: 50,
	reachable: true,
	deviceFault: false,
};

describe("Ladekurve", () => {
	it("Stufen wie im alten Skript", () => {
		assert.deepEqual(
			[0, 4, 5, 9, 10, 50, 89, 90, 94, 95, 97, 98, 100].map(gentleChargeFactor),
			[0.2, 0.2, 0.5, 0.5, 1, 1, 1, 0.5, 0.5, 0.3, 0.3, 0.2, 0.2],
		);
	});
	it("maximale Ladeleistung ist harte Obergrenze", () => {
		assert.equal(directChargePowerW({ maxChargeW: 4200, socPct: 50, gentle: true }), 4200);
		assert.equal(directChargePowerW({ maxChargeW: 4200, socPct: 96, gentle: true }), 1260);
		assert.equal(directChargePowerW({ maxChargeW: 4200, socPct: 99, gentle: false }), 4200);
		assert.equal(directChargePowerW({ maxChargeW: 0, socPct: 50, gentle: true }), 0);
	});
	it("Ladedauer mit Kurve ist länger als ohne", () => {
		const a = estimateChargeMinutes({ socFromPct: 10, socToPct: 100, capacityKwh: 9.4, maxChargeW: 4200, gentle: true });
		const b = estimateChargeMinutes({ socFromPct: 10, socToPct: 100, capacityKwh: 9.4, maxChargeW: 4200, gentle: false });
		assert.ok(a > b, `${a} > ${b}`);
		assert.ok(b >= 115 && b <= 125, `ohne Kurve ~121 min, ist ${b}`);
	});
});

describe("planDirectOutputStep", () => {
	it("Laden: erst Modus, dann Wert", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, [{ kind: "operating_mode", value: 1 }]);
		const s2 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			{ ...base, modeValue: 1 },
			cfg,
			s1.next,
			5000,
		);
		assert.deepEqual(s2.writes, [{ kind: "charge_power", value: 4200 }]);
		const s3 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			{ ...base, modeValue: 1, chargeSetpointW: 4200 },
			cfg,
			s2.next,
			9000,
		);
		assert.deepEqual(s3.writes, []);
	});
	it("Modus wird nicht im Sekundentakt wiederholt", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		const s2 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s1.next, 2000);
		assert.deepEqual(s2.writes, []);
		const s3 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			base,
			cfg,
			s2.next,
			1000 + DIRECT_REWRITE_MIN_MS,
		);
		assert.deepEqual(s3.writes, [{ kind: "operating_mode", value: 1 }]);
	});
	it("Halten: Puffer = Ladestand, wird nach oben nachgezogen und nie über dem Ladestand gelassen", () => {
		const s1 = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 68 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, [{ kind: "backup_buffer", value: 68 }]);
		// Ladestand steigt durch PV — Puffer wird nachgezogen.
		const s2 = planDirectOutputStep(
			{ mode: "hold", chargeW: 0, reasonDe: "" },
			{ ...base, socPct: 72, backupBufferPct: 68 },
			cfg,
			s1.next,
			60_000,
		);
		assert.deepEqual(s2.writes, [{ kind: "backup_buffer", value: 72 }]);
		// Ladestand liegt unter dem Puffer — Puffer auf den Ladestand senken, sonst lädt die Sonnen aus dem Netz nach.
		const s3 = planDirectOutputStep(
			{ mode: "hold", chargeW: 0, reasonDe: "" },
			{ ...base, socPct: 71, backupBufferPct: 72 },
			cfg,
			s2.next,
			120_000,
		);
		assert.deepEqual(s3.writes, [{ kind: "backup_buffer", value: 71 }]);
	});
	it("Fall 19.12.: Halte-Puffer 57 % bei Ladestand 55 % wird auf 55 % gesenkt (keine Netzladung durch den Puffer)", () => {
		const s1 = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 57 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, [{ kind: "backup_buffer", value: 57 }]);
		const s2 = planDirectOutputStep(
			{ mode: "hold", chargeW: 0, reasonDe: "" },
			{ ...base, socPct: 55, backupBufferPct: 57 },
			cfg,
			s1.next,
			60_000,
		);
		assert.deepEqual(s2.writes, [{ kind: "backup_buffer", value: 55 }]);
		assert.equal(s2.next.holdBufferPct, 55);
	});
	it("Halte-Puffer wird abgerundet (55,6 % → 55 %), nie aufgerundet über den Ladestand", () => {
		const s1 = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 55.6 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, [{ kind: "backup_buffer", value: 55 }]);
	});
	it("Halten aus Handbetrieb: erst zurück auf Eigenverbrauch", () => {
		const s = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, modeValue: 1 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s.writes, [{ kind: "operating_mode", value: 2 }]);
	});
	it("Normal: Puffer zurück auf 10 %, Ladewert wird nicht angefasst", () => {
		const s = planDirectOutputStep({ mode: "normal", chargeW: 0, reasonDe: "" }, { ...base, backupBufferPct: 68 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s.writes, [{ kind: "backup_buffer", value: 10 }]);
		const ok = planDirectOutputStep({ mode: "normal", chargeW: 0, reasonDe: "" }, base, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(ok.writes, []);
	});
	it("Puffer nie unter 10 %", () => {
		const s = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 4, backupBufferPct: 50 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s.writes, [{ kind: "backup_buffer", value: 10 }]);
	});
	it("Sonnen nicht erreichbar: nichts schreiben, danach Wartezeit, dann Abgleich", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, { ...base, reachable: false }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, []);
		const s2 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s1.next, 91_000);
		assert.deepEqual(s2.writes, []);
		assert.deepEqual(s2.restartEpisode, { startMs: 1000, endMs: 91_000 });
		const s3 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			base,
			cfg,
			s2.next,
			91_000 + DIRECT_RECONNECT_GRACE_MS,
		);
		assert.deepEqual(s3.writes, [{ kind: "operating_mode", value: 1 }]);
	});
	it("Störung: kein Laden, zurück auf Eigenverbrauch", () => {
		const s = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			{ ...base, modeValue: 1, deviceFault: true },
			cfg,
			DIRECT_OUTPUT_INITIAL,
			1000,
		);
		assert.deepEqual(s.writes, [{ kind: "operating_mode", value: 2 }]);
	});
});

describe("Hilfsfunktionen", () => {
	it("Halten bei Schnellladen nur, wenn das Auto wirklich lädt", () => {
		assert.equal(evGridChargeNeedsHold({ evConflict: true, evCharging: true, evChargePowerW: 7000 }), true);
		assert.equal(evGridChargeNeedsHold({ evConflict: true, evCharging: false, evChargePowerW: 0 }), false);
		assert.equal(evGridChargeNeedsHold({ evConflict: false, evCharging: true, evChargePowerW: 7000 }), false);
	});
	it("Sonnen-Instanz und Störung", () => {
		assert.equal(sonnenPrefixFromStateId("sonnen.0.configurations.EM_OperatingMode"), "sonnen.0");
		assert.equal(sonnenDeviceFault({ dcShutdownReason: "Running", systemStatus: "OnGrid" }), false);
		assert.equal(sonnenDeviceFault({ dcShutdownReason: "Critical BMS Alarm", systemStatus: "OnGrid" }), true);
		assert.equal(sonnenDeviceFault({ dcShutdownReason: null, systemStatus: "OffGrid" }), true);
		assert.equal(sonnenDeviceFault({ dcShutdownReason: null, systemStatus: null }), false);
	});
});

describe("latchPlanMode (Viertelstunde)", () => {
	const Q = 15 * 60_000;
	const t0 = Date.UTC(2026, 11, 12, 14, 0); // 15:00 Ortszeit, Viertelstunden-Beginn
	it("erster Wechsel in der Viertelstunde gilt sofort, auch wenn der Plan ihn spät meldet", () => {
		const a = latchPlanMode(null, t0 + 10_000, { mode: "normal", reasonDe: "Normal." });
		assert.equal(a.mode, "normal");
		// Plan meldet das Halten 15:00–15:15 erst um 15:02 → muss sofort halten.
		const b = latchPlanMode(a.latch, t0 + 2 * 60_000, { mode: "hold", reasonDe: "Halten." });
		assert.equal(b.mode, "hold");
	});
	it("zweiter Wechsel in derselben Viertelstunde wird bis zur nächsten aufgeschoben", () => {
		const a = latchPlanMode(null, t0 + 10_000, { mode: "normal", reasonDe: "Normal." });
		const b = latchPlanMode(a.latch, t0 + 60_000, { mode: "hold", reasonDe: "Halten." });
		const c = latchPlanMode(b.latch, t0 + 9 * 60_000, { mode: "normal", reasonDe: "Normal." });
		assert.equal(c.mode, "hold");
		assert.match(c.reasonDe, /nächsten Viertelstunde \(15:15 Uhr\)/);
		const d = latchPlanMode(c.latch, t0 + Q + 5_000, { mode: "normal", reasonDe: "Normal." });
		assert.equal(d.mode, "normal");
	});
	it("Laden beginnt und endet sofort", () => {
		const a = latchPlanMode(null, t0 + 60_000, { mode: "charge", reasonDe: "Laden." });
		const b = latchPlanMode(a.latch, t0 + 2 * 60_000, { mode: "normal", reasonDe: "Ziel erreicht." });
		assert.equal(b.mode, "normal");
		const c = latchPlanMode(b.latch, t0 + 3 * 60_000, { mode: "charge", reasonDe: "Laden." });
		assert.equal(c.mode, "charge");
	});
});

describe("planHoldReasonDe (Plan sagt Hold → wird geschrieben)", () => {
	it("jedes Hold-Signal der Planung führt zu Hold, auch wenn das Auto noch nicht lädt", () => {
		assert.match(planHoldReasonDe({ constraintHoldFresh: false, evChargeHold: true, holdPlanned: false }) ?? "", /Grid Rewards/);
		assert.match(planHoldReasonDe({ constraintHoldFresh: true, evChargeHold: false, holdPlanned: false }) ?? "", /Plan: Batterie halten/);
		assert.match(planHoldReasonDe({ constraintHoldFresh: false, evChargeHold: false, holdPlanned: true }) ?? "", /Plan: Batterie halten/);
	});
	it("ohne Hold-Signal kein Hold", () => {
		assert.equal(planHoldReasonDe({ constraintHoldFresh: false, evChargeHold: false, holdPlanned: false }), null);
	});
});

describe("chargeWithEvW (Auto + Batterie gleichzeitig am Hausanschluss)", () => {
	it("kürzt auf den Rest des Hausanschlusses", () => {
		assert.equal(chargeWithEvW({ chargeW: 4200, evPowerW: 7400, gridLimitW: 11000 }), 2100);
	});
	it("ohne Rest kein Laden", () => {
		assert.equal(chargeWithEvW({ chargeW: 4200, evPowerW: 9500, gridLimitW: 11000 }), 0);
	});
	it("ohne bekannte Grenze keine Kürzung", () => {
		assert.equal(chargeWithEvW({ chargeW: 3000, evPowerW: 7400, gridLimitW: null }), 3000);
	});
});

describe("Ladebefehl nur senden, wenn er älter als Moduswechsel/Neustart ist", () => {
	const manual: DirectActual = { ...base, modeValue: 1, chargeSetpointW: 4200 };
	const L = { mode: "charge" as const, chargeW: 4200, reasonDe: "" };
	it("alter Wert von gestern, Modus danach gewechselt → senden", () => {
		const a = { ...manual, chargeSetpointAtMs: 1000, modeChangedMs: 5000 };
		const s = planDirectOutputStep(L, a, cfg, DIRECT_OUTPUT_INITIAL, 9000);
		assert.deepEqual(s.writes, [{ kind: "charge_power", value: 4200 }]);
	});
	it("Befehl nach dem Moduswechsel gesendet → nicht erneut senden", () => {
		const a = { ...manual, chargeSetpointAtMs: 6000, modeChangedMs: 5000 };
		const s = planDirectOutputStep(L, a, cfg, DIRECT_OUTPUT_INITIAL, 9000);
		assert.deepEqual(s.writes, []);
	});
	it("Befehl älter als Sonnen-Neustart → senden", () => {
		const a = { ...manual, chargeSetpointAtMs: 6000, modeChangedMs: 5000 };
		const st = { ...DIRECT_OUTPUT_INITIAL, reconnectedAtMs: 8000 };
		const s = planDirectOutputStep(L, a, cfg, st, 8000 + DIRECT_RECONNECT_GRACE_MS + 1);
		assert.deepEqual(s.writes, [{ kind: "charge_power", value: 4200 }]);
	});
});

describe("plannedChargeW (Fall 27.12. 07:15: 0,4 kWh geplant, voll geladen)", () => {
	it("lädt nur so viel wie die Viertelstunde vorsieht", () => {
		assert.equal(plannedChargeW({ curveW: 4200, plannedW: 1648, fromPlan: true }), 1648);
	});
	it("nie mehr als die Ladekurve", () => {
		assert.equal(plannedChargeW({ curveW: 2100, plannedW: 4164, fromPlan: true }), 2100);
	});
	it("Pflege-Volladung / manuell: volle Kurve", () => {
		assert.equal(plannedChargeW({ curveW: 4200, plannedW: 1648, fromPlan: false }), 4200);
	});
	it("ohne Planleistung: volle Kurve, Kleinstleistung angehoben", () => {
		assert.equal(plannedChargeW({ curveW: 4200, plannedW: null, fromPlan: true }), 4200);
		assert.equal(plannedChargeW({ curveW: 4200, plannedW: 80, fromPlan: true }), 300);
	});
});

describe("planChargeStopReached (Fall 27.12.: Ziel 22 %, lud weiter)", () => {
	it("stoppt bei Erreichen des Viertelstunden-Ziels", () => {
		assert.equal(planChargeStopReached({ stopSocPct: 21.8, socPct: 21, planFresh: true }), false);
		assert.equal(planChargeStopReached({ stopSocPct: 21.8, socPct: 22, planFresh: true }), true);
		assert.equal(planChargeStopReached({ stopSocPct: 22, socPct: 23, planFresh: true }), true);
	});
	it("kein Stopp ohne frischen Plan oder ohne Ziel", () => {
		assert.equal(planChargeStopReached({ stopSocPct: 22, socPct: 25, planFresh: false }), false);
		assert.equal(planChargeStopReached({ stopSocPct: null, socPct: 25, planFresh: true }), false);
	});
});

import { decideDirectBattery } from "./direct_decide";

describe("decideDirectBattery: Ladeziel erreicht → halten statt entladen", () => {
	const base = {
		nowMs: Date.parse("2026-12-27T03:35:00Z"), currentlyCharging: true, planFresh: true,
		manual: { charge: false, statusDe: "Aus." }, topOffUntilIso: "", topOffLatched: false, chargeStopSocPct: null,
		planLatch: null, evHold: false, holdSignals: { constraintHoldFresh: false, evChargeHold: false, holdPlanned: false },
		maxSocPct: 100, maxChargeW: 4200, gentle: true, ev: { powerW: null, gridLimitW: 30000 },
	};
	const intent = (target: number, w: number) => ({
		requestId: "r", action: "grid_charge" as const, targetSocPct: target, maxChargeW: w, maxDischargeW: null,
		energySource: "grid" as const, validFrom: null, validUntil: null, issuedAt: null, reason: "", source: "daily_plan",
	});
	it("unter dem Ziel: laden mit Planleistung", () => {
		const d = decideDirectBattery({ ...base, socPct: 20, intent: intent(25, 1600) as never });
		assert.equal(d.mode, "charge");
		assert.equal(d.chargeW, 1600);
	});
	it("Ziel erreicht (mit 2 % Spielraum während des Ladens): halten", () => {
		assert.equal(decideDirectBattery({ ...base, socPct: 26, intent: intent(25, 1600) as never }).mode, "charge");
		assert.equal(decideDirectBattery({ ...base, socPct: 27, intent: intent(25, 1600) as never }).mode, "hold");
	});
	it("Blockziel erreicht: halten — knapp darunter weiterladen (kein Aussetzer)", () => {
		assert.equal(decideDirectBattery({ ...base, socPct: 22, chargeStopSocPct: 22, intent: intent(92, 4200) as never }).mode, "charge");
		assert.equal(decideDirectBattery({ ...base, socPct: 24, chargeStopSocPct: 22, intent: intent(92, 4200) as never }).mode, "hold");
	});
});

describe("decideDirectBattery: Halten → Eigenverbrauch erst an der Viertelstundengrenze (30.12. 08:46)", () => {
	const intentNormal = {
		requestId: "r", action: "self_consumption" as const, targetSocPct: null, maxChargeW: 0, maxDischargeW: null,
		energySource: "any" as const, validFrom: null, validUntil: null, issuedAt: null, reason: "", source: "daily_plan",
	};
	const base = {
		currentlyCharging: false, planFresh: true, socPct: 82, intent: intentNormal as never,
		manual: { charge: false, statusDe: "Aus." }, topOffUntilIso: "", topOffLatched: false, chargeStopSocPct: null,
		planLatch: null, evHold: false, holdSignals: { constraintHoldFresh: false, evChargeHold: false, holdPlanned: false },
		maxSocPct: 100, maxChargeW: 4200, gentle: true, ev: { powerW: null, gridLimitW: 30000 },
	};
	it("in derselben Viertelstunde bleibt Halten", () => {
		const d = decideDirectBattery({ ...base, nowMs: Date.parse("2026-12-30T07:50:00Z"), holdSinceMs: Date.parse("2026-12-30T07:46:40Z") });
		assert.equal(d.mode, "hold");
		assert.equal(d.holdSinceMs, Date.parse("2026-12-30T07:46:40Z"));
	});
	it("ab der nächsten Viertelstunde Eigenverbrauch", () => {
		const d = decideDirectBattery({ ...base, nowMs: Date.parse("2026-12-30T08:00:10Z"), holdSinceMs: Date.parse("2026-12-30T07:46:40Z") });
		assert.equal(d.mode, "normal");
		assert.equal(d.holdSinceMs, null);
	});
});

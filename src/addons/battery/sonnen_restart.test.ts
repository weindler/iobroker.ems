import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	emptyRestartMemory,
	inPredictedRestartWindow,
	noteReachability,
	parseRestartMemory,
	predictRestart,
	type RestartMemory,
} from "./sonnen_restart";

const TZ = "Europe/Berlin";
// 00:12 lokal (23:12 UTC am Vortag)
const day = (d: number, h: number, m: number, s = 0): number => Date.UTC(2026, 11, d, h, m, s);

function outage(mem: RestartMemory, start: number, durSec: number): RestartMemory {
	let r = noteReachability(mem, false, start, TZ).mem;
	r = noteReachability(r, true, start + durSec * 1000, TZ).mem;
	return r;
}

describe("Sonnen-Neustart", () => {
	it("Episode wird mit lokaler Uhrzeit und Dauer gelernt", () => {
		const m = outage(emptyRestartMemory(), day(9, 23, 12), 90);
		assert.equal(m.history.length, 1);
		assert.equal(m.history[0]!.minOfDay, 12);
		assert.equal(m.history[0]!.durSec, 90);
	});
	it("lange Ausfälle zählen nicht als Neustart", () => {
		const m = outage(emptyRestartMemory(), day(9, 10, 0), 3600);
		assert.equal(m.history.length, 0);
	});
	it("ab drei ähnlichen Uhrzeiten Vorhersage, Fenster mit Vorlauf", () => {
		let m = emptyRestartMemory();
		m = outage(m, day(8, 23, 13), 80);
		m = outage(m, day(9, 23, 12), 100);
		m = outage(m, day(10, 23, 14), 70);
		const p = predictRestart(m.history);
		assert.ok(p);
		assert.equal(p!.startMin, 12);
		assert.equal(p!.samples, 3);
		assert.equal(inPredictedRestartWindow(p, day(11, 23, 10), TZ), true);
		assert.equal(inPredictedRestartWindow(p, day(11, 23, 13), TZ), true);
		assert.equal(inPredictedRestartWindow(p, day(11, 23, 30), TZ), false);
		assert.equal(inPredictedRestartWindow(p, day(11, 12, 0), TZ), false);
	});
	it("Speichern und Laden", () => {
		const m = outage(emptyRestartMemory(), day(9, 23, 12), 90);
		assert.deepEqual(parseRestartMemory(JSON.stringify(m)), m);
		assert.deepEqual(parseRestartMemory("kaputt"), emptyRestartMemory());
	});
});

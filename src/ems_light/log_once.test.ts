import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resetWarnOnce, warnOnce } from "./log_once";

describe("warnOnce", () => {
	it("gleiche Warnung nur einmal je 24 h, neuer Text sofort", () => {
		resetWarnOnce();
		const w: string[] = [];
		const log = { warn: (m: string) => w.push(m), debug: () => undefined };
		warnOnce(log, "k", "a", 0);
		warnOnce(log, "k", "a", 3_600_000);
		warnOnce(log, "k", "b", 7_200_000);
		warnOnce(log, "k", "b", 7_200_000 + 25 * 3_600_000);
		assert.deepEqual(w, ["a", "b", "b"]);
	});
});

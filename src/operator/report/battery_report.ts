/**
 * Tagesbericht Batterie: sichert laufend, was das EMS geplant hat und was tatsächlich passiert ist,
 * damit sich Plan und Ergebnis auch später (vom Handy aus) vergleichen lassen. Der Plan wird ständig
 * neu berechnet; ohne diese Sicherung ist der Stand von gestern Nacht nicht mehr nachvollziehbar.
 * Reine Funktionen, keine I/O (das Lesen/Schreiben der States steht in battery_report_run.ts).
 */

export type ReportEntry = {
	/** Zeitpunkt (ISO, UTC). */
	t: string;
	soc: number | null;
	/** Tatsächlicher evcc-Batteriemodus (normal, charge, holddischarge, …). */
	evcc: string | null;
	/** EMS-Modus der Batterie (off, dryrun, live). */
	ems: string | null;
	/** Entscheidungsquelle im EMS (z. B. daily_plan_zero). */
	why: string | null;
	/** Strompreis jetzt (ct/kWh). */
	price: number | null;
	/** Geplante Netzladung ab jetzt: [Slotbeginn ISO, kWh]. */
	plan: Array<[string, number]>;
	/** Schnee-Faktor (1 = keine Abdeckung vermutet). */
	snow: number | null;
	/** PV-Ertrag heute bisher (kWh). */
	pv: number | null;
	/** Tage bis zur fälligen Pflege-Volladung. */
	topoff: number | null;
	/** Begründung des Tagesplans (Preisoptimierung: Ziel-SOC, kWh, Preisspanne) — nur bei Änderung gespeichert. */
	br?: string | null;
};

const MIN_GAP_MS = 15 * 60_000;
const MAX_AGE_MS = 48 * 3_600_000;

export function appendEntry(log: ReportEntry[], e: ReportEntry, nowMs: number): ReportEntry[] {
	const last = log[log.length - 1];
	if (last && Date.parse(e.t) - Date.parse(last.t) < MIN_GAP_MS) return log;
	return [...log, e].filter((x) => nowMs - Date.parse(x.t) <= MAX_AGE_MS);
}

type Parts = { y: number; m: number; d: number; h: number; min: number };

function partsOf(ms: number, tz: string): Parts {
	const f = new Intl.DateTimeFormat("en-GB", {
		timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
	});
	const o: Record<string, number> = {};
	for (const p of f.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
	return { y: o.year!, m: o.month!, d: o.day!, h: o.hour!, min: o.minute! };
}

/** Lokale Uhrzeit (tz) als UTC-Millisekunden. */
export function zonedMs(y: number, m: number, d: number, h: number, min: number, tz: string): number {
	const guess = Date.UTC(y, m - 1, d, h, min);
	const p = partsOf(guess, tz);
	const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
	let ms = guess - (asUtc - guess);
	const p2 = partsOf(ms, tz);
	const asUtc2 = Date.UTC(p2.y, p2.m - 1, p2.d, p2.h, p2.min);
	if (asUtc2 !== guess) ms = ms - (asUtc2 - guess);
	return ms;
}

/** Nachtfenster 20:00–09:00: laufend, wenn jetzt ab 20 Uhr oder vor 9 Uhr, sonst die letzte Nacht. */
export function nightWindow(nowMs: number, tz: string): { startMs: number; endMs: number } {
	const n = partsOf(nowMs, tz);
	const day = (back: number): Parts => {
		const base = new Date(Date.UTC(n.y, n.m - 1, n.d - back));
		return { y: base.getUTCFullYear(), m: base.getUTCMonth() + 1, d: base.getUTCDate(), h: 0, min: 0 };
	};
	const startDay = n.h >= 20 ? day(0) : day(1);
	const endDay = n.h >= 20 ? day(-1) : day(0);
	return {
		startMs: zonedMs(startDay.y, startDay.m, startDay.d, 20, 0, tz),
		endMs: zonedMs(endDay.y, endDay.m, endDay.d, 9, 0, tz),
	};
}

function hhmm(ms: number, tz: string): string {
	const p = partsOf(ms, tz);
	return `${String(p.h).padStart(2, "0")}:${String(p.min).padStart(2, "0")}`;
}

const de = (n: number, digits = 1): string => n.toFixed(digits).replace(".", ",");

type Range = { fromMs: number; toMs: number; kwh: number };

function mergeSlots(slots: Array<[number, number]>): Range[] {
	const sorted = [...slots].sort((a, b) => a[0] - b[0]);
	const out: Range[] = [];
	for (const [startMs, kwh] of sorted) {
		const last = out[out.length - 1];
		if (last && startMs <= last.toMs) {
			last.toMs = startMs + 15 * 60_000;
			last.kwh += kwh;
		} else {
			out.push({ fromMs: startMs, toMs: startMs + 15 * 60_000, kwh });
		}
	}
	return out;
}

function rangesText(ranges: Range[], tz: string): string {
	return ranges.map((r) => `${hhmm(r.fromMs, tz)}–${hhmm(r.toMs, tz)} (${de(r.kwh)} kWh)`).join(", ");
}

/** Allgemeiner Zeitraum aus Einträgen mit evcc-Modus „charge“. */
function chargeRanges(entries: ReportEntry[]): Array<{ fromMs: number; toMs: number }> {
	const out: Array<{ fromMs: number; toMs: number }> = [];
	for (let i = 0; i < entries.length; i++) {
		if (entries[i]!.evcc !== "charge") continue;
		const from = Date.parse(entries[i]!.t);
		const next = entries[i + 1];
		const to = next ? Date.parse(next.t) : from + MIN_GAP_MS;
		const last = out[out.length - 1];
		if (last && from <= last.toMs) last.toMs = to;
		else out.push({ fromMs: from, toMs: to });
	}
	return out;
}

export function summarize(log: ReportEntry[], nowMs: number, tz: string): string {
	if (log.length === 0) return "Noch keine Daten gesammelt.";
	const lines: string[] = [];
	const cur = log[log.length - 1]!;
	const f = (n: number | null, unit: string, d = 0): string => (n === null ? "—" : `${de(n, d)} ${unit}`);
	lines.push(
		`Stand ${hhmm(Date.parse(cur.t), tz)}: Batterie ${f(cur.soc, "%")}, evcc-Modus ${cur.evcc ?? "—"}, EMS ${cur.ems ?? "—"} (${cur.why ?? "—"}), Preis ${f(cur.price, "ct", 1)}.`,
	);
	const win = nightWindow(nowMs, tz);
	const inWin = log.filter((e) => {
		const t = Date.parse(e.t);
		return t >= win.startMs && t <= win.endMs;
	});
	const label = `Nacht ${hhmm(win.startMs, tz)}–${hhmm(win.endMs, tz)}`;
	const before = [...log].filter((e) => Date.parse(e.t) <= win.startMs).pop() ?? inWin[0] ?? null;
	if (before) {
		const planned = mergeSlots(
			before.plan
				.map(([iso, kwh]): [number, number] => [Date.parse(iso), kwh])
				.filter(([ms]) => ms >= win.startMs && ms < win.endMs),
		);
		lines.push(
			planned.length > 0
				? `${label} — EMS plante (Stand ${hhmm(Date.parse(before.t), tz)}) Netzladung: ${rangesText(planned, tz)}.`
				: `${label} — EMS plante (Stand ${hhmm(Date.parse(before.t), tz)}) keine Netzladung.`,
		);
	}
	if (inWin.length > 0) {
		const socs = inWin.map((e) => e.soc).filter((x): x is number => x !== null);
		if (socs.length > 0) {
			lines.push(
				`${label} — tatsächlich: Batterie ${de(socs[0]!, 0)} % → ${de(socs[socs.length - 1]!, 0)} % (höchstens ${de(Math.max(...socs), 0)} %).`,
			);
		}
		const ch = chargeRanges(inWin);
		lines.push(
			ch.length > 0
				? `evcc lud im Modus „charge“: ${ch.map((r) => `${hhmm(r.fromMs, tz)}–${hhmm(r.toMs, tz)}`).join(", ")}.`
				: "evcc stand in der Nacht nicht im Modus „charge“ (Ladung, falls vorhanden, kam aus dem Optimizer oder der Batterie selbst).",
		);
	}
	const futurePlan = mergeSlots(
		cur.plan.map(([iso, kwh]): [number, number] => [Date.parse(iso), kwh]).filter(([ms]) => ms + 15 * 60_000 > nowMs),
	);
	lines.push(futurePlan.length > 0 ? `Aktuell geplante Netzladung: ${rangesText(futurePlan, tz)}.` : "Aktuell keine Netzladung geplant.");
	lines.push(
		`PV heute bisher ${f(cur.pv, "kWh", 2)}; Schnee-Faktor ${cur.snow === null ? "—" : de(cur.snow, 2)}; Pflege-Volladung in ${cur.topoff === null ? "—" : `${de(cur.topoff, 0)} Tag(en)`}.`,
	);
	return lines.join("\n");
}

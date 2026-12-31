/**
 * Letzter Batterie-Plan der Preisrechnung für die VIS-Preisgrafik (Ladestand und Modus je Viertelstunde).
 * Wird vom Planungstakt gesetzt und beim Veröffentlichen der Preisgrafik gelesen — kein eigener Datenpunkt.
 */
export interface VisBatteryPlanSlot {
	startIso: string;
	action: "grid_charge" | "hold" | "normal";
	socEndPct: number | null;
}

let plan: VisBatteryPlanSlot[] = [];

export function setVisBatteryPlan(slots: ReadonlyArray<{ startIso: string; action: string; socEndPct?: number | null }> | null | undefined): void {
	plan = (slots ?? [])
		.filter((s) => s.action === "grid_charge" || s.action === "hold" || s.action === "normal")
		.map((s) => ({
			startIso: s.startIso,
			action: s.action as VisBatteryPlanSlot["action"],
			socEndPct: typeof s.socEndPct === "number" && Number.isFinite(s.socEndPct) ? s.socEndPct : null,
		}));
}

export function getVisBatteryPlan(): VisBatteryPlanSlot[] {
	return plan;
}

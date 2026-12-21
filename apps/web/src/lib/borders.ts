// Cross-border (LV/LT/EE) comparison of weekly average prices, from the EU
// Weekly Oil Bulletin (see collector/src/collector/sources/official/eu_weekly_oil_bulletin.py).
// Daily station-level data for Lithuania (LEA) is still blocked - this page
// deliberately starts with THIS (weekly averages for all three countries from
// ONE source, so they are comparable with each other) instead of waiting for
// LEA (see docs/PLAN.md phase 7).

export type BorderCountry = "LV" | "LT" | "EE";

export const COUNTRY_LABELS: Record<BorderCountry, string> = {
	LV: "Latvija",
	LT: "Lietuva",
	EE: "Igaunija",
};

export interface BorderProductRow {
	product: string;
	label: string;
	prices: Partial<Record<BorderCountry, number>>;
	weekAgo: Partial<Record<BorderCountry, number>>;
	monthAgo: Partial<Record<BorderCountry, number>>;
}

export interface BorderComparison {
	weekMonday: string | null;
	rows: BorderProductRow[];
}

interface BorderQueryRow {
	week_monday: string;
	merchant: string;
	product: string;
	avg_price_milli: number;
}

const PRODUCT_ORDER = ["P95", "DSL", "LPG"];
const PRODUCT_LABELS: Record<string, string> = { P95: "Benzīns 95", DSL: "Dīzeļdegviela", LPG: "Gāze (LPG)" };

const QUERY = `
	SELECT week_monday, merchant, product, avg_price_milli FROM official_weekly
	WHERE week_monday >= date((SELECT MAX(week_monday) FROM official_weekly), '-28 days')
	ORDER BY week_monday DESC
`;

export function compareWeeks(results: BorderQueryRow[]): BorderComparison {
	const weekMonday = results[0]?.week_monday ?? null;
	if (!weekMonday) return {weekMonday, rows: []};
	const pricesFor = (product: string, daysAgo: number) => {
		const date = new Date(Date.parse(weekMonday) - daysAgo * 86400000).toISOString().slice(0,10);
		const prices: BorderProductRow["prices"] = {};
		for (const r of results) {
			if (r.product === product && r.week_monday === date) prices[r.merchant as BorderCountry] = r.avg_price_milli;
		}
		return prices;
	};
	const rows = PRODUCT_ORDER.map(product => ({
		product, label: PRODUCT_LABELS[product], prices: pricesFor(product, 0),
		weekAgo: pricesFor(product, 7), monthAgo: pricesFor(product, 28),
	})).filter(row => Object.keys(row.prices).length);
	return {weekMonday, rows};
}

export async function getBorderComparison(db: D1Database): Promise<BorderComparison> {
	return compareWeeks((await db.prepare(QUERY).all<BorderQueryRow>()).results);
}

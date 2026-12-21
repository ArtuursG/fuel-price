import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { it, expect } from "vitest";
import { app } from "./index";
import { computeSignature } from "./ingest-logic";
import { getLatestFuelPrices } from "../../web/src/lib/prices";
import { getEvMapStations } from "../../web/src/lib/station-map";
import { getEvTariffSummary } from "../../web/src/lib/ev";

// Execute the actual SQL on a throwaway SQLite database in Node 22.13+.
// Only the D1 binding's return shapes are simulated.
function fixture() {
	const sqlite = new DatabaseSync(":memory:");
	const directory = new URL("../../../db/migrations/", import.meta.url);
	for (const file of readdirSync(directory).filter(name => name.endsWith(".sql")).sort()) {
		sqlite.exec(readFileSync(new URL(file, directory), "utf8"));
	}
	const DB = {
		prepare(sql) {
			const stmt = sqlite.prepare(sql);
			let args = [];
			return {
				bind(...params) { args = params; return this; },
				first: () => stmt.get(...args),
				all: () => ({results: stmt.all(...args)}),
				run: () => ({meta: {last_row_id: stmt.run(...args).lastInsertRowid}}),
			};
		},
		batch: writes => writes.map(write => write.run()),
	};
	const INGEST_SECRET = "test";
	async function send(source_id, secondsAgo, payload, status = "ok") {
		const timestamp = new Date().toISOString();
		const started_at = new Date(Date.now() - secondsAgo * 1000).toISOString();
		const items = (payload.fuel ?? payload.ev).length;
		const body = JSON.stringify({run: {source_id, started_at, items, status}, ...payload});
		const signature = await computeSignature(INGEST_SECRET, timestamp, body);
		const response = await app.request("/ingest", {method:"POST", body,
			headers: {"X-Cenas-Timestamp":timestamp, "X-Cenas-Signature":signature}}, {DB, INGEST_SECRET});
		expect(response.status).toBe(200);
		return response.json();
	}
	return {DB, send, sqlite};
}

it("retires missing grades, updates addresses on equal prices and excludes stale or inactive sources", async () => {
	const {DB, send, sqlite} = fixture();
	const price = {network_id:"viada", scope:"cheapest", product:"P95", price_milli:1547, where_text:"Old"};
	await send("viada-fuel-web", 600, {fuel:[price, {...price,product:"DSL"}]});
	await send("kool-fuel-web", 500, {fuel:[{...price,network_id:"kool"}]});
	await send("circlek-fuel-web", 48 * 3600, {fuel:[{...price,network_id:"circlek"}]});
	await send("viada-fuel-web", 60, {fuel:[{...price,where_text:"New"}]});
	await send("viada-fuel-web", 30, {fuel:[]}, "partial");
	const result = await getLatestFuelPrices(DB);
	expect(result).toHaveLength(1);
	expect(result[0].prices).toHaveLength(1);
	expect(result[0].prices[0]).toMatchObject({networkId:"viada",whereText:"New"});
	expect(sqlite.prepare("SELECT COUNT(*) AS n FROM fuel_prices").get().n).toBe(4);
	sqlite.close();
});

it("keeps all current power tiers, deduplicates slots and excludes withdrawn tariffs", async () => {
	const {DB, send, sqlite} = fixture();
	const station = {id:"nap-1",network_id:"elektrum",lat:56.95,lon:24.11};
	const low = {station_id:station.id,network_id:station.network_id,current_type:"DC",
		connector:"CCS2",payment:"app",power_max_kw:80,energy_milli_per_kwh:340};
	const high = {...low,power_max_kw:200,energy_milli_per_kwh:420};
	const stations = [station,{...station,id:"no-price"}];
	await send("nap-ev", 300, {ev:[low,high,high],stations});
	const second = await send("nap-ev", 200, {ev:[low,high],stations});
	expect(second.ev_tariffs_changed).toBe(0);
	expect((await getEvTariffSummary(DB))[0]).toMatchObject({stationCount:1,minEnergyMilliPerKwh:340});
	const map = await getEvMapStations(DB);
	expect(map).toHaveLength(2);
	expect(map.find(s => s.id === station.id).tariffs).toHaveLength(2);
	await send("nap-ev", 100, {ev:[high],stations:[station]});
	await send("emobi-ev", 10, {ev:[{...low,energy_milli_per_kwh:120}]});
	expect((await getEvTariffSummary(DB))[0].minEnergyMilliPerKwh).toBe(420);
	expect(await getEvMapStations(DB)).toHaveLength(1);
	expect(sqlite.prepare("SELECT COUNT(*) AS n FROM ev_tariffs").get().n).toBe(3);
	sqlite.close();
});

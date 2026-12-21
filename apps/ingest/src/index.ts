import { Hono } from "hono";
import { triggerCollect } from "./collect-trigger";
import {
	IngestBatchSchema,
	computeTariffHash,
	decidePriceUpdate,
	decideTariffUpdate,
	isTimestampFresh,
	localDate,
	verifySignature,
} from "./ingest-logic";

type Bindings = {
	DB: D1Database;
	INGEST_SECRET: string;
	/** Fine-grained GitHub token with Actions write access to this repository. */
	GITHUB_DISPATCH_TOKEN?: string;
};

export const app = new Hono<{ Bindings: Bindings }>();

app.get("/", (c) => c.json({ ok: true, service: "fuel-price-ingest" }));

app.post("/ingest", async (c) => {
	const timestamp = c.req.header("X-Cenas-Timestamp");
	const signature = c.req.header("X-Cenas-Signature");
	if (!timestamp || !signature) {
		return c.json({ error: "missing_signature_headers" }, 401);
	}
	if (!isTimestampFresh(timestamp)) {
		return c.json({ error: "timestamp_out_of_range" }, 401);
	}

	const rawBody = await c.req.text();
	const valid = await verifySignature(c.env.INGEST_SECRET, timestamp, rawBody, signature);
	if (!valid) {
		return c.json({ error: "invalid_signature" }, 401);
	}

	let payload: unknown;
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return c.json({ error: "invalid_json" }, 400);
	}

	const parsed = IngestBatchSchema.safeParse(payload);
	if (!parsed.success) {
		return c.json({ error: "invalid_schema", details: parsed.error.flatten() }, 400);
	}
	const batch = parsed.data;

	// Idempotence: a resend of the exact same run (source_id + started_at +
	// content hash) is a no-op, not a duplicate insert.
	if (batch.run.content_sha256) {
		const existing = await c.env.DB.prepare(
			"SELECT id FROM scrape_runs WHERE source_id = ? AND started_at = ? AND content_sha256 = ?",
		)
			.bind(batch.run.source_id, batch.run.started_at, batch.run.content_sha256)
			.first();
		if (existing) {
			return c.json({ ok: true, idempotent: true });
		}
	}

	// Do not mark a run successful (or a retry idempotent) until its last
	// D1 batch has committed. A failed import stays visible on /avoti/.
	const runInsert = await c.env.DB.prepare(
		`INSERT INTO scrape_runs
			(source_id, started_at, finished_at, status, http_status, items, content_sha256, parser_version, error)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			batch.run.source_id,
			batch.run.started_at,
			batch.run.finished_at ?? null,
			"error",
			batch.run.http_status ?? null,
			batch.run.items,
			null,
			batch.run.parser_version ?? null,
			"Incomplete import",
		)
		.run();
	const runId = runInsert.meta.last_row_id;

	const observedAt = new Date().toISOString();
	const today = localDate(new Date());
	const writes: D1PreparedStatement[] = [];

	let fuelChanged = 0;
	for (const price of batch.fuel) {
		const last = await c.env.DB.prepare(
			`SELECT id, price_milli FROM fuel_prices
			 WHERE network_id = ? AND scope = ? AND product = ?
			 ORDER BY observed_at DESC LIMIT 1`,
		)
			.bind(price.network_id, price.scope, price.product)
			.first<{ id: number; price_milli: number }>();

		const decision = decidePriceUpdate(last?.price_milli ?? null, price.price_milli);
		if (decision.action === "no_change") {
			// Same price again: no new row (ADR-004), but the existing one records
			// that this run saw it, so the site can say it was checked today.
			if (last) {
				writes.push(
					c.env.DB.prepare(
						"UPDATE fuel_prices SET confirmed_at = ?, confirmed_valid_from = ?, where_text = ?, confirmed_run_id = ? WHERE id = ?",
					).bind(observedAt, price.valid_from ?? null, price.where_text ?? null, runId, last.id),
				);
			}
			continue;
		}
		fuelChanged++;

		writes.push(
			c.env.DB.prepare(
				`INSERT INTO fuel_prices
					(network_id, scope, station_id, product, price_milli, where_text, valid_from, observed_at, local_date, run_id, flags,
					 confirmed_at, confirmed_valid_from, confirmed_run_id)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).bind(
				price.network_id,
				price.scope,
				price.station_id ?? null,
				price.product,
				price.price_milli,
				price.where_text ?? null,
				price.valid_from ?? null,
				observedAt,
				today,
				runId,
				decision.flags,
				observedAt,
				price.valid_from ?? null,
				runId,
			),
		);
	}

	for (const weekly of batch.official_weekly) {
		writes.push(
			c.env.DB.prepare(
				`INSERT INTO official_weekly (week_monday, merchant, product, avg_price_milli, source_url)
				 VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT (week_monday, merchant, product) DO UPDATE SET
					avg_price_milli = excluded.avg_price_milli,
					source_url = excluded.source_url`,
			).bind(weekly.week_monday, weekly.merchant, weekly.product, weekly.avg_price_milli, weekly.source_url),
		);
	}

	for (const station of batch.stations) {
		writes.push(
			c.env.DB.prepare(
				`INSERT INTO stations
					(id, network_id, country, name, address, city, municipality, lat, lon, osm_id, first_seen_at, last_seen_at, last_seen_run_id)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT (id) DO UPDATE SET
					name = excluded.name,
					address = excluded.address,
					city = excluded.city,
					municipality = excluded.municipality,
					lat = excluded.lat,
					lon = excluded.lon,
					osm_id = excluded.osm_id,
					last_seen_at = excluded.last_seen_at,
					last_seen_run_id = excluded.last_seen_run_id,
					network_id = excluded.network_id`,
			).bind(
				station.id,
				station.network_id,
				station.country,
				station.name ?? null,
				station.address ?? null,
				station.city ?? null,
				station.municipality ?? null,
				station.lat ?? null,
				station.lon ?? null,
				station.osm_id ?? null,
				observedAt,
				observedAt,
				runId,
			),
		);
	}

	// A site can have many prices for the same connector, e.g. multiple
	// power tiers. Reuse an identical offer from the previous snapshot only.
	const lastTariffHashes = new Map<string, { id: number; hash: string }>();
	const confirmedIds: number[] = [];
	if (batch.ev.length > 0) {
		const { results } = await c.env.DB.prepare(
			`SELECT id, network_id, station_id, current_type, connector, payment, tariff_hash
			 FROM ev_tariffs WHERE COALESCE(confirmed_run_id, run_id) = (
				SELECT id FROM scrape_runs
				WHERE source_id = ? AND status IN ('ok','partial') AND items > 0
				ORDER BY started_at DESC, id DESC LIMIT 1
			 )`,
		)
			.bind(batch.run.source_id)
			.all<{
				network_id: string;
				station_id: string | null;
				current_type: string;
				connector: string | null;
				payment: string;
				id: number;
				tariff_hash: string;
			}>();
		for (const row of results) {
			const key = JSON.stringify([row.network_id, row.station_id, row.current_type, row.connector, row.payment, row.tariff_hash]);
			lastTariffHashes.set(key, { id: row.id, hash: row.tariff_hash });
		}
	}

	const seen = new Set<string>();
	let evTariffsChanged = 0;
	for (const tariff of batch.ev) {
		const hash = await computeTariffHash(tariff);
		const key = JSON.stringify([
			tariff.network_id,
			tariff.station_id ?? null,
			tariff.current_type,
			tariff.connector ?? null,
			tariff.payment,
			hash,
		]);
		if (seen.has(key)) continue;
		seen.add(key);

		const last = lastTariffHashes.get(key);
		const decision = decideTariffUpdate(last?.hash ?? null, hash);
		if (last && decision.action === "no_change") {
			confirmedIds.push(last.id);
			continue;
		}
		evTariffsChanged++;

		writes.push(
			c.env.DB.prepare(
				`INSERT INTO ev_tariffs
					(network_id, station_id, current_type, power_min_kw, power_max_kw, connector, payment,
					 energy_milli_per_kwh, time_milli_per_min, session_fee_milli, min_fee_milli,
					 idle_fee_milli_per_min, idle_after_min, time_from, time_to, weekdays, vat_included,
					 tariff_hash, observed_at, run_id)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).bind(
				tariff.network_id,
				tariff.station_id ?? null,
				tariff.current_type,
				tariff.power_min_kw ?? null,
				tariff.power_max_kw ?? null,
				tariff.connector ?? null,
				tariff.payment,
				tariff.energy_milli_per_kwh ?? null,
				tariff.time_milli_per_min ?? null,
				tariff.session_fee_milli ?? null,
				tariff.min_fee_milli ?? null,
				tariff.idle_fee_milli_per_min ?? null,
				tariff.idle_after_min ?? null,
				tariff.time_from ?? null,
				tariff.time_to ?? null,
				tariff.weekdays ?? null,
				tariff.vat_included ? 1 : 0,
				hash,
				observedAt,
				runId,
			),
		);
	}

	// Only confirm the slots actually present in this source's new snapshot.
	if (confirmedIds.length) {
		writes.push(c.env.DB.prepare(
			"UPDATE ev_tariffs SET confirmed_run_id = ? WHERE id IN (SELECT value FROM json_each(?))",
		).bind(runId, JSON.stringify(confirmedIds)));
	}

	writes.push(c.env.DB.prepare(
		"UPDATE scrape_runs SET status = ?, content_sha256 = ?, error = ? WHERE id = ?",
	).bind(batch.run.status, batch.run.content_sha256 ?? null, batch.run.error ?? null, runId));

	// D1 caps a single batch() call at 1000 statements (e.g. a first-ever
	// e-mobi run can queue 1000+ new ev_tariffs rows alongside station
	// upserts) -- chunk to stay under that regardless of source size.
	const BATCH_CHUNK_SIZE = 500;
	for (let i = 0; i < writes.length; i += BATCH_CHUNK_SIZE) {
		await c.env.DB.batch(writes.slice(i, i + BATCH_CHUNK_SIZE));
	}

	return c.json({
		ok: true,
		run_id: runId,
		fuel_changed: fuelChanged,
		official_weekly_written: batch.official_weekly.length,
		stations_written: batch.stations.length,
		ev_tariffs_changed: evTariffsChanged,
	});
});

export default {
	fetch: app.fetch,
	// Cron Trigger (wrangler.toml): start the GitHub collection run on time.
	scheduled(controller, env, ctx) {
		ctx.waitUntil(triggerCollect(controller.scheduledTime, env.GITHUB_DISPATCH_TOKEN).then((status) => {
			if (status !== "triggered") throw new Error(`Collect dispatch: ${status}`);
		}));
	},
} satisfies ExportedHandler<Bindings>;

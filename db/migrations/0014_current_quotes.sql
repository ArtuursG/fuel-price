-- An unchanged tariff retains its original run, but belongs to a new snapshot.
ALTER TABLE stations ADD COLUMN last_seen_run_id INTEGER REFERENCES scrape_runs(id);
ALTER TABLE fuel_prices ADD COLUMN confirmed_run_id INTEGER REFERENCES scrape_runs(id);
ALTER TABLE ev_tariffs ADD COLUMN confirmed_run_id INTEGER REFERENCES scrape_runs(id);
CREATE INDEX idx_ev_confirmation ON ev_tariffs(COALESCE(confirmed_run_id, run_id));
CREATE INDEX idx_stations_confirmation ON stations(last_seen_run_id);
UPDATE networks SET publishes_prices = 0, note = 'Cenas pašlaik nepublicē' WHERE id = 'kool';
CREATE INDEX idx_runs_with_data ON scrape_runs(source_id, started_at DESC, id DESC)
  WHERE status IN ('ok', 'partial') AND items > 0;

-- Failed downloads never refresh old prices. A successful smaller snapshot
-- retires missing products. The time limit is configured per source in D1.
CREATE VIEW current_source_runs AS
SELECT s.id AS source_id, s.url, s.source_type, r.id AS run_id, r.started_at
FROM sources s JOIN scrape_runs r ON r.id = (
  SELECT id FROM scrape_runs
  WHERE source_id = s.id AND status IN ('ok', 'partial') AND items > 0
  ORDER BY started_at DESC, id DESC LIMIT 1
)
WHERE s.status = 'active'
  AND julianday('now') - julianday(r.started_at) BETWEEN 0 AND s.freshness_hours / 24.0;

CREATE VIEW current_ev_tariffs AS
SELECT t.*, c.url AS source_url, c.started_at AS checked_at
FROM ev_tariffs t
JOIN current_source_runs c ON c.run_id = COALESCE(t.confirmed_run_id, t.run_id);

-- Kos: FlightAware calls per leg per UTC day (docs/trips.md §40), so one leg can't use up the day's
-- FLIGHT_STATUS_CALLS_PER_DAY and leave another flight that day unchecked (owner, 2026-12-07).
-- status_calls_day: the UTC day the count is for; status_calls: the cron's calls about this leg that day.
-- Written only by the cron's flight check (src/flights.ts); sync never writes them.
ALTER TABLE trip_items ADD COLUMN status_calls_day TEXT;
ALTER TABLE trip_items ADD COLUMN status_calls     INTEGER NOT NULL DEFAULT 0;

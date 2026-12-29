import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { getJson } from "./helpers";
import { localTime, nextCheck, pickLeg, pollFlights, toStatus, type AeroFlight } from "../src/flights";
import type { Env } from "../src/env";

// Kos T6c: live flight status and look-up from FlightAware AeroAPI (docs/trips.md §32). A fake AeroAPI:
// each path's answer; it records the paths asked (only a flight's number and date, or FlightAware's id).
const db = env.DB;
const KEY = { FLIGHT_STATUS_KEY: "fa-key" };
const FA = { ...env, ...KEY } as Env;
function fakeFa(answer: (path: string) => unknown | 404 | 429) {
  const asked: string[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    expect(new Headers(init?.headers).get("x-apikey")).toBe("fa-key");
    const u = new URL(url);
    expect(u.origin).toBe("https://aeroapi.flightaware.com");
    const path = u.pathname.replace("/aeroapi", "") + u.search;
    asked.push(path);
    const a = answer(path);
    if (a === 404 || a === 429) return new Response("{}", { status: a });
    return Response.json(a);
  }) as unknown as typeof fetch;
  return { fn, asked };
}
const flight = (o: Partial<AeroFlight> = {}): AeroFlight => ({
  fa_flight_id: "UAL1234-1700000000-schedule-0001", ident: "UAL1234", status: "Scheduled", cancelled: false, diverted: false,
  scheduled_out: "2027-04-05T16:00:00Z", estimated_out: "2027-04-05T16:00:00Z", actual_out: null,
  scheduled_in: "2027-04-05T21:30:00Z", estimated_in: "2027-04-05T21:30:00Z", actual_in: null,
  gate_origin: "F12", terminal_origin: "3", gate_destination: null, terminal_destination: null, baggage_claim: null,
  departure_delay: 0, arrival_delay: 0, aircraft_type: "B739",
  origin: { code_iata: "SFO", timezone: "America/Los_Angeles" }, destination: { code_iata: "KOA", timezone: "Pacific/Honolulu" }, ...o,
});

describe("a flight's status from FlightAware's answer", () => {
  it("reads the state, times, gates and delay", () => {
    expect(toStatus(flight())).toMatchObject({ state: "scheduled", dep: { gate: "F12", terminal: "3", tz: "America/Los_Angeles" }, aircraft: "B739", fa_id: "UAL1234-1700000000-schedule-0001" });
    expect(toStatus(flight({ departure_delay: 45 * 60, estimated_out: "2027-04-05T16:45:00Z" }))).toMatchObject({ state: "delayed", delay_min: 45 });
    expect(toStatus(flight({ actual_out: "2027-04-05T16:05:00Z" })).state).toBe("departed");
    expect(toStatus(flight({ actual_out: "2027-04-05T16:05:00Z", actual_in: "2027-04-05T21:20:00Z", baggage_claim: "5" }))).toMatchObject({ state: "landed", baggage: "5" });
    expect(toStatus(flight({ cancelled: true })).state).toBe("cancelled");
  });
  it("asks next 6 and 3 hours before, every 10 minutes from 2 hours before, hourly in the air (and just after it's due), once after landing", () => {
    const st = toStatus(flight()), out = Date.parse("2027-04-05T16:00:00Z"), H = 3_600_000;
    expect(nextCheck(st, out - 20 * H)).toBe("2027-04-05T10:00:00.000Z");
    expect(nextCheck(st, out - 5 * H)).toBe("2027-04-05T13:00:00.000Z");
    expect(nextCheck(st, out - 2.5 * H)).toBe("2027-04-05T14:00:00.000Z");
    expect(nextCheck(st, out - 1 * H)).toBe("2027-04-05T15:10:00.000Z");
    const flying = toStatus(flight({ actual_out: "2027-04-05T16:05:00Z" }));                 // due in at 21:30
    expect(nextCheck(flying, out + H)).toBe("2027-04-05T18:00:00.000Z");                     // an hour on
    expect(nextCheck(flying, Date.parse("2027-04-05T21:00:00Z"))).toBe("2027-04-05T21:40:00.000Z");   // 10 minutes after it's due, sooner than an hour
    expect(nextCheck(flying, Date.parse("2027-04-05T22:00:00Z"))).toBe("2027-04-05T23:00:00.000Z");   // late: hourly again
    const landed = toStatus(flight({ actual_out: "2027-04-05T16:05:00Z", actual_in: "2027-04-05T21:20:00Z" }));
    expect(nextCheck(landed, Date.parse("2027-04-05T21:25:00Z"))).toBe("2027-04-05T21:50:00.000Z");
    expect(nextCheck(landed, Date.parse("2027-04-05T22:00:00Z"))).toBeNull();
    expect(nextCheck(toStatus(flight({ cancelled: true })), out - H)).toBe("2027-04-05T16:00:00.000Z");   // once more at its time (on the strip till then)
    expect(nextCheck(toStatus(flight({ cancelled: true })), out + H)).toBeNull();
  });
  it("reads runway times when FlightAware has no gate times (owner, 2026-12-07)", () => {
    const off = toStatus(flight({ actual_off: "2027-04-05T16:12:00Z", estimated_on: "2027-04-05T21:20:00Z", estimated_in: null }));
    expect(off).toMatchObject({ state: "departed", dep: { act: "2027-04-05T16:12:00Z" }, arr: { est: "2027-04-05T21:20:00Z" } });
    expect(toStatus(flight({ actual_off: "2027-04-05T16:12:00Z", actual_on: "2027-04-05T21:15:00Z" }))).toMatchObject({ state: "landed", arr: { act: "2027-04-05T21:15:00Z" } });
    expect(toStatus(flight({ actual_out: "2027-04-05T16:05:00Z", actual_off: "2027-04-05T16:12:00Z" })).dep.act).toBe("2027-04-05T16:05:00Z");   // the gate's first
    expect(toStatus(flight({ progress_percent: 100 })).state).toBe("landed");
    expect(nextCheck(toStatus(flight({ progress_percent: 100 })), Date.parse("2027-04-05T22:00:00Z"))).toBeNull();
  });
  it("past its time and never seen leaving: every 30 minutes, then done 6 hours on", () => {
    const st = toStatus(flight()), out = Date.parse("2027-04-05T16:00:00Z"), H = 3_600_000;
    expect(nextCheck(st, out + 0.5 * H)).toBe("2027-04-05T17:00:00.000Z");
    expect(nextCheck(st, out + 5 * H)).toBe("2027-04-05T21:30:00.000Z");
    expect(nextCheck(st, out + 6.5 * H)).toBeNull();
  });
  it("picks the leg by its airports and the departure nearest its day", () => {
    const other = flight({ fa_flight_id: "next-day", scheduled_out: "2027-04-06T16:00:00Z" });
    const elsewhere = flight({ fa_flight_id: "elsewhere", origin: { code_iata: "LAX" } });
    expect(pickLeg([other, elsewhere, flight()], { airline: "UA", flight_number: "1234", dep_airport: "SFO", arr_airport: "KOA", start_at: "2027-04-05T09:00" })?.fa_flight_id)
      .toBe("UAL1234-1700000000-schedule-0001");
    expect(pickLeg([elsewhere], { airline: "UA", flight_number: "1234", dep_airport: "SFO", arr_airport: null, start_at: "2027-04-05" })).toBeNull();
  });
  it("turns FlightAware's UTC times into local times with their offsets", () => {
    expect(localTime("2027-04-05T16:00:00Z", "America/Los_Angeles")).toBe("2027-04-05T09:00-07:00");
    expect(localTime("2027-04-05T21:30:00Z", "Pacific/Honolulu")).toBe("2027-04-05T11:30-10:00");
    expect(localTime("2027-04-05T21:30:00Z", null)).toBeNull();
  });
});

describe("the cron, and Look up", () => {
  beforeEach(async () => {
    await db.batch(["trip_items", "trips"].map((t) => db.prepare(`DELETE FROM ${t}`)));
    await db.prepare("DELETE FROM app_state WHERE key LIKE 'flight_calls:%' OR key LIKE 'airport_tz:%'").run();
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const leg = (o: Record<string, unknown>) => db.prepare(
    `INSERT INTO trip_items (kind, airline, flight_number, dep_airport, arr_airport, start_at, confirmation, guest) VALUES ('flight', ?, ?, ?, ?, ?, 'QZ7XKM', 'Alex Sample') RETURNING id`)
    .bind(o.airline ?? "UA", o.flight_number ?? "1234", o.dep ?? "SFO", o.arr ?? "KOA", o.start_at).first<{ id: number }>().then((r) => r!.id);
  const row = (id: number) => db.prepare("SELECT flight_status, status_checked_at, status_next_at FROM trip_items WHERE id = ?").bind(id).first<any>();

  it("asks for legs flying today or tomorrow, then by FlightAware's id when due; never a leg far off; nothing without a key", async () => {
    const now = new Date("2027-04-04T20:00:00Z");
    const soon = await leg({ start_at: "2027-04-05T09:00" });
    const far = await leg({ flight_number: "999", start_at: "2027-06-01T09:00" });
    const fa = fakeFa((p) => (p.startsWith("/flights/UA1234") || p.startsWith("/flights/UAL1234") ? { flights: [flight()] } : 404));
    expect(await pollFlights({ ...env } as Env, fa.fn, now)).toEqual({});
    expect(await pollFlights(FA, fa.fn, now)).toEqual({ [`leg ${soon}`]: "scheduled" });
    expect(fa.asked).toEqual(["/flights/UA1234?ident_type=designator&start=2027-04-04T00%3A00%3A00Z&end=2027-04-07T00%3A00%3A00Z"]);
    expect(fa.asked.join(" ")).not.toMatch(/QZ7XKM|Alex/);
    const r = await row(soon);
    expect(JSON.parse(r.flight_status)).toMatchObject({ state: "scheduled", dep: { gate: "F12" } });
    expect(r.status_next_at).toBe("2027-04-05T10:00:00.000Z");                            // 6 hours before
    expect((await row(far)).status_checked_at).toBeNull();
    // not due yet: nothing; due: by its id
    expect(await pollFlights(FA, fa.fn, new Date("2027-04-05T09:00:00Z"))).toEqual({});
    expect(await pollFlights(FA, fa.fn, new Date("2027-04-05T10:01:00Z"))).toEqual({ [`leg ${soon}`]: "scheduled" });
    expect(fa.asked.at(-1)).toBe("/flights/UAL1234-1700000000-schedule-0001");
  });

  it("stops at the day's cap, and when FlightAware can't answer", async () => {
    const now = new Date("2027-04-04T20:00:00Z");
    for (const n of ["1", "2", "3"]) await leg({ flight_number: n, start_at: "2027-04-05T09:00" });
    const fa = fakeFa(() => ({ flights: [] }));
    const out = await pollFlights({ ...FA, FLIGHT_STATUS_CALLS_PER_DAY: "2" } as Env, fa.fn, now);
    expect(Object.values(out).filter((v) => v === "not found")).toHaveLength(2);
    expect(out.cap).toBe("today's calls are used up");
    expect(fa.asked).toHaveLength(2);
    await db.prepare("DELETE FROM app_state WHERE key LIKE 'flight_calls:%'").run();
    await db.prepare("UPDATE trip_items SET status_checked_at = NULL, status_next_at = NULL").run();
    const down = fakeFa(() => 429);
    expect(Object.values(await pollFlights(FA, down.fn, now))).toEqual(["unavailable"]);
  });

  it("a leg past its share of the day's calls waits for the next day; the day's other leg is still asked", async () => {
    const now = new Date("2027-04-05T07:00:00Z");
    const a = await leg({ flight_number: "1", start_at: "2027-04-05T09:00" }), b = await leg({ flight_number: "2", start_at: "2027-04-05T15:00" });
    await db.prepare("UPDATE trip_items SET status_calls = 5, status_calls_day = '2027-04-05' WHERE id = ?").bind(a).run();
    const fa = fakeFa(() => ({ flights: [] }));
    const out = await pollFlights({ ...FA, FLIGHT_STATUS_CALLS_PER_DAY: "10" } as Env, fa.fn, now);   // two legs today: 5 each
    expect(out).toEqual({ [`leg ${a}`]: "share used", [`leg ${b}`]: "not found" });
    expect(fa.asked).toHaveLength(1);
    expect((await row(a)).status_next_at).toBe("2027-04-06T00:00:00.000Z");
    expect(await db.prepare("SELECT status_calls, status_calls_day FROM trip_items WHERE id = ?").bind(b).first()).toEqual({ status_calls: 1, status_calls_day: "2027-04-05" });
  });

  it("two flights on one day: a first leg FlightAware never shows leaving doesn't use up the second's calls (owner, 2026-12-07)", async () => {
    // UA 1: due out 08:00Z, never seen leaving (no gate or runway times). UA 2: 16:00Z to 21:30Z, flown as booked.
    const first = await leg({ flight_number: "1", start_at: "2027-04-05T01:00" }), second = await leg({ flight_number: "2", dep: "KOA", arr: "SFO", start_at: "2027-04-05T06:00" });
    let clock = Date.parse("2027-04-04T12:00:00Z");
    const one = flight({ fa_flight_id: "UAL1-x", ident: "UAL1", scheduled_out: "2027-04-05T08:00:00Z", estimated_out: "2027-04-05T08:00:00Z", scheduled_in: "2027-04-05T13:00:00Z", estimated_in: "2027-04-05T13:00:00Z" });
    const two = () => flight({ fa_flight_id: "UAL2-x", ident: "UAL2", origin: { code_iata: "KOA", timezone: "Pacific/Honolulu" }, destination: { code_iata: "SFO", timezone: "America/Los_Angeles" },
      actual_off: clock >= Date.parse("2027-04-05T16:10:00Z") ? "2027-04-05T16:10:00Z" : null, actual_on: clock >= Date.parse("2027-04-05T21:25:00Z") ? "2027-04-05T21:25:00Z" : null });
    const fa = fakeFa((p) => (p.includes("UA1") || p.includes("UAL1") ? { flights: [one] } : { flights: [two()] }));
    const day: Record<string, number> = {};
    for (; clock <= Date.parse("2027-04-05T23:50:00Z"); clock += 10 * 60_000) {       // every 10-minute catch-up run
      const before = fa.asked.length;
      await pollFlights(FA, fa.fn, new Date(clock));
      const d = new Date(clock).toISOString().slice(0, 10);
      day[d] = (day[d] ?? 0) + fa.asked.length - before;
    }
    expect(day["2027-04-05"]).toBeLessThanOrEqual(50);
    expect(JSON.parse((await row(second)).flight_status)).toMatchObject({ state: "landed", arr: { act: "2027-04-05T21:25:00Z" } });
    const used = await db.prepare("SELECT status_calls, status_next_at FROM trip_items WHERE id = ?").bind(first).first<any>();
    expect(used.status_calls).toBeLessThanOrEqual(25);                                     // its share: half the day's 50
    expect(used.status_next_at === null || used.status_next_at >= "2027-04-06").toBe(true);   // done, or waiting for the next day
  });

  it("Look up: a flight soon from FlightAware's flights, one months ahead from its schedules and the airports' time zones; none, no key, the cap", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const todays = flight({ scheduled_out: `${today}T16:00:00Z`, scheduled_in: `${today}T21:30:00Z` });
    const fa = fakeFa((p) => p.startsWith("/flights/UA1234") ? { flights: [todays] }
      : p.startsWith("/schedules/2027-09-10/2027-09-11") && p.includes("flight_number=1234") ? { scheduled: [{ origin_iata: "SFO", destination_iata: "KOA", scheduled_out: "2027-09-10T16:00:00Z", scheduled_in: "2027-09-10T21:30:00Z", aircraft_type: "B739" }] }
      : p === "/airports/SFO" ? { timezone: "America/Los_Angeles" } : p === "/airports/KOA" ? { timezone: "Pacific/Honolulu" } : 404);
    vi.stubGlobal("fetch", fa.fn);
    const ask = (b: Record<string, unknown>, e: Partial<Env> = KEY) => getJson<any>("/trips/flight-lookup", { method: "POST", body: JSON.stringify(b), envOverrides: e });
    // soon: its day is today (FlightAware's flights window)
    const soon = await ask({ airline: "ua", flight_number: "1234", date: today });
    expect(soon.status).toBe(200);
    expect(soon.body).toMatchObject({ dep_airport: "SFO", arr_airport: "KOA", start_at: localTime(`${today}T16:00:00Z`, "America/Los_Angeles"), end_at: `${today}T11:30-10:00`, dep_terminal: "3" });
    const later = await ask({ airline: "UA", flight_number: "1234", date: "2027-09-10" });
    expect(later.body).toMatchObject({ dep_airport: "SFO", arr_airport: "KOA", start_at: "2027-09-10T09:00-07:00", end_at: "2027-09-10T11:30-10:00" });
    const asked = fa.asked.length;
    await ask({ airline: "UA", flight_number: "1234", date: "2027-09-10" });
    expect(fa.asked.length - asked).toBe(1);                                              // the time zones are kept
    expect((await ask({ airline: "UA", flight_number: "77", date: "2027-09-10" })).status).toBe(404);
    expect((await ask({ airline: "UA", flight_number: "1234", date: today }, {})).status).toBe(404);   // no key
    expect((await ask({ airline: "UA", flight_number: "x", date: today })).status).toBe(422);
    expect((await ask({ airline: "UA", flight_number: "1234", date: today }, { ...KEY, FLIGHT_STATUS_CALLS_PER_DAY: "1" })).status).toBe(503);   // used up
  });

  it("Minty's status strip (/health) shows legs leaving within a day, in the air or just landed; not one far off, nor a stale one", async () => {
    const now = Date.now(), iso = (h: number) => new Date(now + h * 3_600_000).toISOString();
    const st = (o: Partial<AeroFlight>) => JSON.stringify(toStatus(flight({ scheduled_out: iso(5), estimated_out: iso(5.75), departure_delay: 45 * 60, scheduled_in: iso(10), estimated_in: iso(10.5), ...o })));
    const set = (id: number, json: string, checked: string, next: string | null) =>
      db.prepare("UPDATE trip_items SET flight_status = ?, status_checked_at = ?, status_next_at = ? WHERE id = ?").bind(json, checked, next, id).run();
    const soon = await leg({ start_at: iso(5).slice(0, 16) }), air = await leg({ flight_number: "88", start_at: iso(-2).slice(0, 16) });
    const far = await leg({ flight_number: "77", start_at: iso(60).slice(0, 16) }), stale = await leg({ flight_number: "66", start_at: iso(4).slice(0, 16) });
    await set(soon, st({}), iso(-0.05), iso(0.1));
    await set(air, st({ scheduled_out: iso(-2), estimated_out: iso(-2), actual_out: iso(-2), departure_delay: 0 }), iso(-0.2), iso(0.3));
    await set(far, st({ scheduled_out: iso(60), estimated_out: iso(60), departure_delay: 0 }), iso(-1), iso(54));
    await set(stale, st({ scheduled_out: iso(4), estimated_out: iso(4), departure_delay: 0 }), iso(-20), iso(1));
    const h = (await getJson<any>("/health")).body;
    expect(h.flights.map((f: any) => [f.flight, f.state])).toEqual([["UA 88", "departed"], ["UA 1234", "delayed"]]);
    expect(h.flights[1]).toMatchObject({ to: "KOA", delay_min: 45, gate: "F12", terminal: "3", dep_tz: "America/Los_Angeles" });
  });

  it("a leg's status starts afresh when its number, day or airports change, and stays otherwise", async () => {
    const id = await leg({ start_at: "2027-04-05T09:00" });
    await db.prepare("UPDATE trip_items SET flight_status = '{\"state\":\"delayed\"}', status_checked_at = 'x', status_next_at = '2027-04-05T10:00:00.000Z', status_calls = 7, status_calls_day = '2027-04-05' WHERE id = ?").bind(id).run();
    const put = (b: Record<string, unknown>) => getJson<any>(`/trips/items/${id}`, { method: "PUT", body: JSON.stringify({ kind: "flight", airline: "UA", flight_number: "1234", dep_airport: "SFO", arr_airport: "KOA", start_at: "2027-04-05T09:00", ...b }) });
    await put({ seat: "12A" });
    expect((await row(id)).flight_status).toBe('{"state":"delayed"}');
    const calls = () => db.prepare("SELECT status_calls, status_calls_day FROM trip_items WHERE id = ?").bind(id).first();
    expect(await calls()).toEqual({ status_calls: 7, status_calls_day: "2027-04-05" });
    await put({ flight_number: "1235" });
    expect(await row(id)).toMatchObject({ flight_status: null, status_checked_at: null, status_next_at: null });
    expect(await calls()).toEqual({ status_calls: 0, status_calls_day: null });          // another flight: its own share (§40)
  });
});

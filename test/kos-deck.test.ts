import { describe, expect, it } from "vitest";
import { flightTimes, LANDED_GRACE_MIN, upcomingFlights, whenOf } from "../public/kos/store.js";

// Kos's first screen (docs/trips.md §40): which flights its deck holds, in what order, and when one is done with.
// Owner, 2026-12-07: of two flights on one day, the first stayed the "Next flight" until midnight.
const H = 36e5;
const leg = (id: number, o: Record<string, unknown>) => ({ id, kind: "flight", airline: "UA", flight_number: String(id), trip_id: 1, ...o });

describe("the first screen's flights", () => {
  it("reads a time with its offset, a typed local time, and a bare date", () => {
    expect(whenOf("2027-04-05T09:00-07:00")).toBe(Date.parse("2027-04-05T16:00:00Z"));
    expect(whenOf("2027-04-05T09:00")).toBe(new Date(2027, 3, 5, 9, 0).getTime());         // this device's local time
    expect(whenOf("2027-04-05")).toBe(new Date(2027, 3, 5).getTime());
    expect(whenOf(null)).toBeNull();
    expect(whenOf("soon")).toBeNull();
  });

  it("two flights on one day: the first is current until 30 minutes after it lands, then the second", () => {
    const a = leg(1, { start_at: "2027-04-05T08:00-07:00", end_at: "2027-04-05T10:00-07:00" });
    const b = leg(2, { start_at: "2027-04-05T13:00-07:00", end_at: "2027-04-05T15:30-07:00" });
    const landed = Date.parse("2027-04-05T17:00:00Z");
    expect(LANDED_GRACE_MIN).toBe(30);
    expect(upcomingFlights([b, a], landed - H).map((f: any) => f.id)).toEqual([1, 2]);           // in the air
    expect(upcomingFlights([b, a], landed + 29 * 6e4).map((f: any) => f.id)).toEqual([1, 2]);    // just landed
    expect(upcomingFlights([b, a], landed + 31 * 6e4).map((f: any) => f.id)).toEqual([2]);       // the second, the same day
    expect(upcomingFlights([b, a], Date.parse("2027-04-05T23:00:00Z"))).toEqual([]);
  });

  it("orders by the instant, not the text: a connection across time zones", () => {
    // 22:00 in Honolulu is 08:00Z the next day; 06:30 in Los Angeles that morning is 14:30Z, after it
    const first = leg(1, { start_at: "2027-04-05T22:00-10:00", end_at: "2027-04-06T05:40-07:00" });
    const second = leg(2, { start_at: "2027-04-06T06:30-07:00", end_at: "2027-04-06T14:50-04:00" });
    const third = leg(3, { start_at: "2027-04-06T01:00+09:00", end_at: "2027-04-06T05:00+09:00" });   // 16:00Z on the 5th: first of all
    expect(upcomingFlights([second, first, third], Date.parse("2027-04-05T12:00:00Z")).map((f: any) => f.id)).toEqual([3, 1, 2]);
  });

  it("FlightAware's times come first: a delayed landing keeps a flight current; a cancelled one goes once due", () => {
    const live = (o: Record<string, unknown>) => JSON.stringify({ state: "departed", dep: { sched: "2027-04-05T15:00:00Z", est: null, act: "2027-04-05T15:40:00Z" },
      arr: { sched: "2027-04-05T17:00:00Z", est: "2027-04-05T18:10:00Z", act: null }, ...o });
    const late = leg(1, { start_at: "2027-04-05T08:00-07:00", end_at: "2027-04-05T10:00-07:00", flight_status: live({}) });
    expect(flightTimes(late)).toMatchObject({ dep: Date.parse("2027-04-05T15:40:00Z"), lands: Date.parse("2027-04-05T18:10:00Z") });
    expect(upcomingFlights([late], Date.parse("2027-04-05T18:00:00Z")).map((f: any) => f.id)).toEqual([1]);   // booked to land at 17:00
    const off = leg(2, { start_at: "2027-04-05T08:00-07:00", end_at: "2027-04-05T10:00-07:00",
      flight_status: JSON.stringify({ state: "cancelled", dep: { sched: "2027-04-05T15:00:00Z" }, arr: { sched: "2027-04-05T17:00:00Z" } }) });
    expect(upcomingFlights([off], Date.parse("2027-04-05T14:00:00Z"))).toHaveLength(1);
    expect(upcomingFlights([off], Date.parse("2027-04-05T15:01:00Z"))).toHaveLength(0);
  });

  it("without times: a typed flight lasts 6 hours, a dated one its day; one with no date isn't shown; other bookings never", () => {
    const typed = leg(1, { start_at: "2027-04-05T09:00" });
    expect(flightTimes(typed).lands! - flightTimes(typed).dep!).toBe(6 * H);
    const dated = leg(2, { start_at: "2027-04-05" });
    expect(upcomingFlights([dated], new Date(2027, 3, 5, 20).getTime())).toHaveLength(1);
    expect(upcomingFlights([dated], new Date(2027, 3, 6, 1).getTime())).toHaveLength(0);
    expect(upcomingFlights([leg(3, { start_at: null }), { id: 4, kind: "lodging", start_at: "2027-04-05T15:00" }], new Date(2027, 3, 1).getTime())).toEqual([]);
  });
});

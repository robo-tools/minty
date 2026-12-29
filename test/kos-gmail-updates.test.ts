import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { getJson } from "./helpers";
import { planEmailUpdates } from "../public/kos/store.js";
import { parseBookings } from "../public/kos/kos-parse.js";

// Gmail's changes to bookings Kos has (docs/trips.md §42). Owner, 2026-12-07: a connection was rebooked as a direct
// flight, and Kos kept showing the two old legs. Made-up flights, codes and people.
const T1 = Date.parse("2027-02-01T10:00:00Z"), T2 = Date.parse("2027-02-20T10:00:00Z");
const leg = (id: number, o: Record<string, unknown>) => ({ id, kind: "flight", trip_id: 7, confirmation: "QZ7XKM", airline: "UA", seat: null, dep_gate: null, dep_terminal: null, ...o });
const mail = (o: Record<string, unknown>, msgId = "m2", sent = T2) => ({ kind: "flight", confirmation: "QZ7XKM", airline: "UA", trip_id: null, msgId, sent, status: null, ...o });
const kos = () => [
  leg(1, { flight_number: "1500", dep_airport: "PDX", arr_airport: "ORD", start_at: "2027-03-09T07:00", end_at: "2027-03-09T12:55", seat: "12A" }),
  leg(2, { flight_number: "618", dep_airport: "ORD", arr_airport: "BOS", start_at: "2027-03-09T14:10", end_at: "2027-03-09T17:30", seat: "8C" }),
];
const direct = mail({ changed: true, flight_number: "2210", dep_airport: "PDX", arr_airport: "BOS", start_at: "2027-03-09T08:05", end_at: "2027-03-09T16:40" });

describe("what an email changes in Kos", () => {
  it("a connection rebooked as a direct flight: the first leg becomes it, the second goes into it", () => {
    const p = planEmailUpdates([direct], kos());
    expect(p.journeys).toEqual([{ was: "PDX → ORD → BOS", now: "PDX → BOS", trip_id: 7 }]);
    expect(p.updates).toEqual([{ id: 1, before: kos()[0], patch: { start_at: "2027-03-09T08:05", end_at: "2027-03-09T16:40", flight_number: "2210", arr_airport: "BOS", seat: null }, journey: true }]);
    expect(p.deletes).toEqual([{ id: 2, before: kos()[1], into: 1 }]);
    expect(p.adds).toEqual([]);
    expect([...p.handled]).toEqual([0]);
    expect([...p.replaced]).toEqual([0]);
  });

  it("a direct flight rebooked as a connection: it becomes the first leg, and the second is added to its trip", () => {
    const one = [leg(5, { name: "United", flight_number: "2210", dep_airport: "PDX", arr_airport: "BOS", start_at: "2027-03-09T08:05", end_at: "2027-03-09T16:40" })];
    const p = planEmailUpdates([
      mail({ changed: true, flight_number: "1500", dep_airport: "PDX", arr_airport: "ORD", start_at: "2027-03-09T07:00", end_at: "2027-03-09T12:55" }),
      mail({ changed: true, flight_number: "618", dep_airport: "ORD", arr_airport: "BOS", start_at: "2027-03-09T14:10", end_at: "2027-03-09T17:30" }),
    ], one);
    expect(p.updates.map((u: any) => [u.id, u.patch.flight_number, u.patch.arr_airport])).toEqual([[5, "1500", "ORD"]]);
    expect(p.adds.map((a: any) => [a.item.flight_number, a.item.dep_airport, a.item.trip_id])).toEqual([["618", "ORD", 7]]);
    expect((p.adds[0] as any).item).not.toHaveProperty("msgId");
    expect((p.adds[0] as any).item.name).toBe("United");                          // the airline's name, as Kos has it
    expect(p.deletes).toEqual([]);
  });

  it("a schedule change on the same legs: only the times, for the leg that moved", () => {
    const p = planEmailUpdates([
      mail({ flight_number: "1500", dep_airport: "PDX", arr_airport: "ORD", start_at: "2027-03-09T07:45", end_at: "2027-03-09T13:40" }),
      mail({ flight_number: "618", dep_airport: "ORD", arr_airport: "BOS", start_at: "2027-03-09T14:10", end_at: "2027-03-09T17:30" }),
    ], kos());
    expect(p.journeys).toEqual([]);
    expect(p.updates.map((u: any) => [u.id, u.patch])).toEqual([[1, { start_at: "2027-03-09T07:45", end_at: "2027-03-09T13:40" }]]);
    expect(p.deletes).toEqual([]);
  });

  it("only a change email replaces legs: a receipt with the same endpoints and other legs drops nothing", () => {
    const p = planEmailUpdates([{ ...direct, changed: false }], kos());
    expect(p).toMatchObject({ deletes: [], adds: [], journeys: [] });
    expect(p.updates.every((u: any) => !u.journey)).toBe(true);
    expect([...p.replaced]).toEqual([]);
  });

  it("an email about one leg (a check-in reminder) never drops the other", () => {
    const p = planEmailUpdates([mail({ flight_number: "1500", dep_airport: "PDX", arr_airport: "ORD", start_at: "2027-03-09T07:00", end_at: "2027-03-09T12:55" })], kos());
    expect(p).toMatchObject({ updates: [], deletes: [], adds: [], journeys: [] });
  });

  it("the newest email wins: the original confirmation read in the same check, or after, never puts the old legs back", () => {
    const original = [
      mail({ flight_number: "1500", dep_airport: "PDX", arr_airport: "ORD", start_at: "2027-03-09T07:00", end_at: "2027-03-09T12:55" }, "m1", T1),
      mail({ flight_number: "618", dep_airport: "ORD", arr_airport: "BOS", start_at: "2027-03-09T14:10", end_at: "2027-03-09T17:30" }, "m1", T1),
    ];
    const both = planEmailUpdates([...original, direct], kos());
    expect(both.deletes.map((d: any) => d.id)).toEqual([2]);
    expect([...both.handled].sort()).toEqual([0, 1, 2]);                 // the original's legs: overridden
    // later: Kos has the direct flight, and the original email turns up unread
    const now = [leg(1, { flight_number: "2210", dep_airport: "PDX", arr_airport: "BOS", start_at: "2027-03-09T08:05", end_at: "2027-03-09T16:40" })];
    const later = planEmailUpdates(original, now, { QZ7XKM: T2 });
    expect(later).toMatchObject({ updates: [], deletes: [], adds: [], journeys: [] });
    expect([...later.handled]).toEqual([0, 1]);
  });

  it("leaves alone a cancellation, another confirmation's flights, and bookings Kos doesn't have", () => {
    expect(planEmailUpdates([{ ...direct, status: "cancelled" }], kos())).toMatchObject({ updates: [], deletes: [], journeys: [] });
    expect(planEmailUpdates([{ ...direct, confirmation: "HJ4PLW" }], kos())).toMatchObject({ updates: [], deletes: [], journeys: [] });
    const p = planEmailUpdates([mail({ flight_number: "77", dep_airport: "BOS", arr_airport: "PDX", start_at: "2027-03-15T09:00" })], kos());
    expect(p).toMatchObject({ updates: [], deletes: [], adds: [], journeys: [] });
    expect([...p.handled]).toEqual([]);                                  // a new booking: Add offers it
  });

  it("a stay's new dates, by its code", () => {
    const stay = { id: 9, kind: "lodging", trip_id: 7, name: "Harbor Inn", confirmation: "88412", start_at: "2027-03-09", end_at: "2027-03-12" };
    const p = planEmailUpdates([{ kind: "lodging", name: "Harbor Inn", confirmation: "88412", start_at: "2027-03-10", end_at: "2027-03-13", msgId: "m3", sent: T2 }], [stay]);
    expect(p.updates).toEqual([{ id: 9, before: stay, patch: { start_at: "2027-03-10", end_at: "2027-03-13" } }]);
  });
});

describe("reading a change email", () => {
  const A: any = { PDX: ["Portland International Airport", "Portland", "US", 45.59, -122.6], ORD: ["O'Hare International Airport", "Chicago", "US", 41.98, -87.9],
    BOS: ["Logan International Airport", "Boston", "US", 42.36, -71.01] };
  const read = (text: string) => parseBookings(text, { ref: Date.parse("2027-01-15"), airports: A });
  it("the new plan only: the original itinerary's flights and airports are left out, and it isn't a cancellation", () => {
    const r = read(`Subject: Your itinerary has changed - Confirmation QZ7XKM

Hi Alex, your original flight UA 1500 has been cancelled, and we've rebooked you on a nonstop flight.

New itinerary
Flight UA 2210
Tue, Mar 9, 2027
PDX 8:05 AM → BOS 4:40 PM

Original itinerary (no longer valid)
Flight UA 1500  PDX 7:00 AM → ORD 12:55 PM
Flight UA 618  ORD 2:10 PM → BOS 5:30 PM

Confirmation: QZ7XKM`);
    expect(r).toMatchObject({ changed: true, cancelled: false });
    expect(r.bookings.map((b: any) => [b.flight_number, b.dep_airport, b.arr_airport, b.start_at, b.end_at, b.confirmation, b.status ?? null])).toEqual([["2210", "PDX", "BOS", "2027-03-09T08:05", "2027-03-09T16:40", "QZ7XKM", null]]);
  });
  it("a cancellation is still one", () => {
    const r = read(`Subject: Your reservation has been cancelled

Confirmation QZ7XKM
Flight UA 2210  Tue, Mar 9, 2027  PDX 8:05 AM → BOS 4:40 PM`);
    expect(r).toMatchObject({ changed: false, cancelled: true });
    expect((r.bookings[0] as any)?.status).toBe("cancelled");
  });
});

describe("deleting a dropped leg into the one kept", () => {
  const db = env.DB;
  beforeEach(async () => { await db.batch(["trip_files", "trip_transactions", "trip_items", "trips"].map((t) => db.prepare(`DELETE FROM ${t}`))); });

  it("moves its attachments and its transactions' link first; refuses itself or a booking that isn't there", async () => {
    const trip = (await db.prepare("INSERT INTO trips (name, start_date, end_date) VALUES ('Boston', '2027-03-09', '2027-03-12') RETURNING id").first<{ id: number }>())!.id;
    const add = (n: string) => db.prepare("INSERT INTO trip_items (trip_id, kind, airline, flight_number, start_at) VALUES (?, 'flight', 'UA', ?, '2027-03-09T07:00') RETURNING id").bind(trip, n).first<{ id: number }>().then((r) => r!.id);
    const kept = await add("1500"), gone = await add("618");
    await db.prepare("INSERT INTO trip_files (item_id, name, content_type, size, sha256, r2_key) VALUES (?, 'pass.pdf', 'application/pdf', 10, 'ab', 'k/1')").bind(gone).run();
    const txn = await db.prepare("SELECT id FROM transactions LIMIT 1").first<{ id: number }>();
    if (txn) await db.prepare("INSERT INTO trip_transactions (trip_id, transaction_id, state, item_id) VALUES (?, ?, 'confirmed', ?)").bind(trip, txn.id, gone).run();
    expect((await getJson(`/trips/items/${gone}?into=${gone}`, { method: "DELETE" })).status).toBe(422);
    expect((await getJson(`/trips/items/${gone}?into=99999`, { method: "DELETE" })).status).toBe(404);
    expect((await getJson(`/trips/items/${gone}?into=${kept}`, { method: "DELETE" })).status).toBe(200);
    expect(await db.prepare("SELECT item_id, name FROM trip_files").all().then((r) => r.results)).toEqual([{ item_id: kept, name: "pass.pdf" }]);
    if (txn) expect(await db.prepare("SELECT item_id FROM trip_transactions").first()).toEqual({ item_id: kept });
    expect(await db.prepare("SELECT count(*) AS n FROM trip_items WHERE id = ?").bind(gone).first()).toEqual({ n: 0 });
  });
});

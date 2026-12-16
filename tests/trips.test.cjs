const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ui = require("../js/components.js");
const trips = require("../js/trips.js");

const station = { id: 10, slug: "mesa-ran", name: "Mesa, AZ", city: "Mesa", state: "AZ", type: "RAN", legacyIds: [2], legacySlugs: ["mesa-planned"] };
const space = { id: 11, slug: "scottsdale-space", name: "Scottsdale Space", city: "Scottsdale", state: "AZ", type: "Space" };

test("a named trip reopens with its stored sequence, visit notes, and repeated stops", () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.deepEqual(trips.readTrips(storage), { activeId: null, trips: [] });
  assert.equal(trips.createTrip("  ", "one"), null);

  const trip = trips.createTrip(" Arizona loop ", "one");
  trip.stops.push(trips.makeStop(station, "first"), trips.makeStop(space, "second"), trips.makeStop(station, "third"));
  assert.equal(trips.updateStops(trip, "first", "up"), false);
  assert.equal(trips.updateStops(trip, "third", "down"), false);
  assert.equal(trips.updateStops(trip, "second", "up"), true);
  trips.updateStops(trip, "third", "note", "  Visited after lunch.  ");
  trips.updateStops(trip, "first", "remove");
  trips.writeTrips(storage, { activeId: "one", trips: [trip, trips.createTrip("Next weekend", "two")] });
  const reloaded = trips.readTrips(storage);
  assert.equal(reloaded.activeId, "one");
  assert.deepEqual(reloaded.trips.map(item => item.name), ["Arizona loop", "Next weekend"]);
  assert.deepEqual(reloaded.trips[0].stops.map(stop => [stop.id, stop.note]), [["second", ""], ["third", "Visited after lunch."]]);
  trips.updateStops(reloaded.trips[0], "third", "note", " ");
  assert.equal(reloaded.trips[0].stops[1].note, "");
});

test("catalog search and aliases preserve planned stops and permit catalog renames", () => {
  const places = [station, space];
  assert.deepEqual(trips.searchPlaces(places, "mesa, AZ"), [station]);
  assert.deepEqual(trips.searchPlaces(places, "AZ space"), [space]);
  assert.deepEqual(trips.searchPlaces(places, " "), []);
  const catalog = trips.indexCatalog(places);
  assert.equal(trips.findPlace(catalog, { locationId: "2", slug: "old" }), station);
  assert.equal(trips.findPlace(catalog, { locationId: "99", slug: "mesa-planned" }), station);
});

test("recap follows the trip order, omits private notes by default, and retains known links offline", () => {
  const trip = trips.createTrip("Arizona loop", "one");
  trip.stops.push(trips.makeStop(space, "first"), { id: "old", locationId: "2", slug: "mesa-planned", name: "Mesa Planned", note: "Private visit note" });
  const catalog = trips.indexCatalog([station, space]);
  const origin = "https://rivspotter.com";
  const safe = trips.recapText(trip, catalog, origin);
  assert.match(safe, /1\. Scottsdale Space[\s\S]*2\. Mesa, AZ\nhttps:\/\/rivspotter\.com\/locations\/mesa-ran\//);
  assert.doesNotMatch(safe, /Private visit note/);
  assert.match(trips.recapText(trip, catalog, origin, true), /Visit note: Private visit note/);
  assert.match(trips.recapText(trip, trips.indexCatalog([]), origin), /Mesa Planned\nhttps:\/\/rivspotter\.com\/locations\/mesa-planned\//);
});

test("Trips uses the shared main navigation, keeps Map second, and adds no analytics to the trip shell", () => {
  const markup = ui.header("Trips");
  const tabs = [...markup.matchAll(/<a href="([^"]+)"[^>]*><svg class="tab-icon"/g)].map(match => match[1]);
  assert.deepEqual(tabs, ["/locations/", "/", "/regions/", "/trips.html", "/saved.html"]);
  assert.match(markup, /href="\/trips\.html" aria-current="page"/);
  assert.match(ui.header("Map"), /href="\/" aria-current="page"/);
  const shell = fs.readFileSync(path.join(__dirname, "../trips.html"), "utf8");
  assert.match(shell, /data-active="Trips"/);
  assert.doesNotMatch(shell, /<script[^>]+src="https?:/);
  const worker = fs.readFileSync(path.join(__dirname, "../service-worker.js"), "utf8");
  assert.match(worker, /const PUBLIC_PAGES = new Set\(\[.*'\/trips\.html'/);
  assert.match(worker, /const STATIC_ASSETS = \[.*'\/trips\.html'.*'\/js\/trips\.js'/);
});

test("legacy notes remain unvisited and visits can be logged, edited, and cleared without a note", () => {
  const legacyTrip = {
    id: "legacy", name: "Arizona loop", stops: [
      { id: "old", locationId: "10", slug: "mesa-ran", name: "Mesa, AZ", note: "Existing private note" },
      trips.makeStop(space, "new"),
    ],
  };
  let stored = JSON.stringify({ activeId: "legacy", trips: [legacyTrip] });
  const storage = { getItem: () => stored, setItem: (key, value) => { stored = value; } };
  const catalog = trips.indexCatalog([station, space]);
  const origin = "https://rivspotter.com";
  const data = trips.readTrips(storage);
  const [trip] = data.trips;
  assert.match(trips.recapText(trip, catalog, origin), /0 visits logged/);
  assert.equal(trip.stops[0].note, "Existing private note");
  assert.equal(trips.updateStops(trip, "new", "visit", "2025-02-29"), false);
  assert.equal(trips.updateStops(trip, "new", "visit", "2025-13-01"), false);
  assert.equal(trips.updateStops(trip, "new", "visit", "9999-01-01"), false);
  assert.equal(trips.updateStops(trip, "new", "visit", "2024-02-29"), true);
  assert.equal(trip.stops[1].note, "");
  assert.equal(trips.updateStops(trip, "old", "visit", "2025-01-02"), true);
  assert.equal(trips.updateStops(trip, "old", "visit", "2025-01-03"), true);
  trips.writeTrips(storage, data);

  const [reopened] = trips.readTrips(storage).trips;
  const recap = trips.recapText(reopened, catalog, origin);
  assert.match(recap, /2 stops · 2 visits logged/);
  assert.match(recap, /Mesa, AZ[\s\S]+Visited Jan 3, 2025[\s\S]+Scottsdale Space[\s\S]+Visited Feb 29, 2024/);
  assert.doesNotMatch(recap, /Existing private note|Visited Jan 2/);
  assert.match(trips.recapText(reopened, catalog, origin, true), /Visit note: Existing private note/);
  assert.equal(trips.updateStops(reopened, "old", "unvisit"), true);
  assert.equal(reopened.stops[0].note, "Existing private note");
  const cleared = trips.recapText(reopened, catalog, origin);
  assert.match(cleared, /1 visit logged/);
  assert.doesNotMatch(cleared, /Visited Jan 3/);
});

test('the editor reports which trips changed, so sync knows what was edited here', () => {
  const { changedTrips } = require('../js/trips.js');
  const trip = (id, name) => ({ id, name, stops: [] });
  const before = { trips: [trip('a', 'A'), trip('b', 'B'), trip('c', 'C')] };
  const after = { trips: [trip('a', 'A'), trip('b', 'B2'), trip('d', 'D')] };
  assert.deepEqual(changedTrips(before, after).sort(), ['b', 'c', 'd']);
  assert.deepEqual(changedTrips(before, before), []);
});

test('the Trips page offers Delete Trip and no longer warns about repeat stops', () => {
  const source = fs.readFileSync(path.join(__dirname, '../js/trips.js'), 'utf8');
  assert.match(source, /data-delete-trip>Delete Trip</);
  assert.doesNotMatch(source, /visits a place more than once/);
});

test("marking an iPhone-linked stop unvisited drops the link to its visit", () => {
  const trip = trips.createTrip("Linked", "one");
  const stop = trips.makeStop(station, "linked");
  stop.visitDate = "2026-11-03"; stop.visitID = "A1B2C3D4-0000-4000-8000-000000000001";
  trip.stops.push(stop);
  assert.equal(trips.updateStops(trip, "linked", "unvisit"), true);
  assert.equal(trip.stops[0].visitDate, undefined);
  assert.equal(trip.stops[0].visitID, undefined);
});

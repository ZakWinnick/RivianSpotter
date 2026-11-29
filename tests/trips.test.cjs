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
  assert.deepEqual(tabs, ["/locations/", "/", "/saved.html", "/regions/", "/trips.html"]);
  assert.match(markup, /href="\/trips\.html" aria-current="page"/);
  assert.match(ui.header("Map"), /href="\/" aria-current="page"/);
  const shell = fs.readFileSync(path.join(__dirname, "../trips.html"), "utf8");
  assert.match(shell, /data-active="Trips"/);
  assert.doesNotMatch(shell, /<script[^>]+src="https?:/);
  const worker = fs.readFileSync(path.join(__dirname, "../service-worker.js"), "utf8");
  assert.match(worker, /const PUBLIC_PAGES = new Set\(\[.*'\/trips\.html'/);
  assert.match(worker, /const STATIC_ASSETS = \[.*'\/trips\.html'.*'\/js\/trips\.js'/);
});

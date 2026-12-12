# App Store listing: RivSpotter 1.0

**Current screenshots (December 11, 2026):** `Screenshots/2026-12-11/`, made with `ios/Tools/capture-screenshots.sh` (or the "App Store screenshots" GitHub workflow) from build 2026.50 with a sample journal. iPhone 6.3-inch at 1206 × 2622, iPhone Duo outer display at 1398 × 2034 and iPad 13-inch at 2064 × 2752, Light and Dark. iPhone Duo inner-display (2007 × 2853) shots aren't in this set: the simulator can't be unfolded from the command line, so take those from Xcode's Device Hub. Duo screenshots become required in April 2027. Upload in this order: Trips, Visit Receipts, place page, Lists, Map, Spaces. They replace the October and November sets below, which remain as history.

Copy these into App Store Connect. Screenshots are in `Screenshots/`, captured October 25, 2026 from the iPhone 17 Pro (iPhone with Dynamic Island, medium display, 1206 × 2622), iPhone Duo (1398 × 2034) and iPad Pro 13-inch (2064 × 2752) simulators with sample visits. Upload the light set; the dark set is there if you prefer it.

Creative assets in `Creative Assets/` were updated for RivSpotter on November 6, 2026 and uploaded to the existing App Store Connect listing:

- `rivspotter-header-3840x1646.png`: product page header.
- `rivspotter-search-3840x2560.png`: search results.

The older `rivian-spotter-*` artwork is retained only as source history; do not upload it. The background is an AI-generated landscape with an unbranded charging stop; it shows no Rivian logos or real locations. Tagline: "Every Rivian place. Every visit."

The existing iPhone screenshots do not contain the old app name. The four current iPad light screenshots are in `Screenshots/RivSpotter iPad 13-inch/`, captured November 6, 2026 from build 25 on the iPad Pro 13-inch (M5), iPadOS 26.4, at 2064 × 2752. They replace the October iPad images in App Store Connect. The Lists screenshot shows a fresh local journal with no visits; no personal journal data was used. Older iPad images remain only as history. Do not alter screenshots to imitate app UI.

## App information

- **Name:** RivSpotter
- **Subtitle (30 max):** Field guide to Rivian places
- **Category:** Navigation (secondary: Travel)
- **Privacy policy URL:** https://rivspotter.com/privacy.html
- **Support URL:** https://rivspotter.com/contact.html
- **Marketing URL:** https://rivspotter.com

## Promotional text (170 max)

Every Rivian Adventure Network charger, Waypoint, Space, Service Center, Demo Center, and Outpost, plus a private record of the ones you’ve visited.

## Description

A field guide to every Rivian place, and a private record of the ones you’ve been to.

RivSpotter puts the whole Rivian map in your pocket: Rivian Adventure Network chargers, Waypoints, Spaces, Service Centers, Demo Centers, and Outposts across the US and Canada. Browse them as a photo gallery, by state, by type, or by what’s there, like Plug & Charge, a trailer-friendly stall, or coffee while you wait. Every place has its address, directions, hours, charging details, and prices.

Check in when you visit and build your collection, with stats and a receipt card you can save or share. Add the widget to your Home Screen to check in with one tap, or to your Lock Screen to see the closest place. Pick a Base Camp, the place you think of as home. Your visits, notes, saved places, and Base Camp are private and sync through your own iCloud account.

New and coming-soon locations arrive automatically from RivSpotter.com. Works on iPhone, iPad, and Mac, in Light or Dark.

RivSpotter is independent and isn’t affiliated with or endorsed by Rivian.

## Keywords (100 max)

rivian,charging,charger,RAN,waypoint,EV,R1T,R1S,R2,adventure network,service center,road trip

## App Privacy (nutrition label)

- **Data used to track you:** none.
- **Data linked to you:** none.
- **Data not linked to you:** none collected by the developer. Location is used on device only and never sent; the journal syncs through the user’s own private iCloud database.

## What to Test (TestFlight, version 2026.46.1 build 28)

Please test on an iPhone, iPad, or folding device:
- Scroll long location lists. The screen title should stay in place while the list scrolls beneath it. Note any jumping, and which screen and sort order you were using.
- Fold and unfold the device, then switch away and back. Check the sidebar width, Lists layout, and full Base Camp name.
- Open Base Camp and Settings from the sidebar. Check whether the selected row is highlighted and whether the highlight returns to the previous section when you go back or close the sheet.
- Choose Nearest, leave the app, and return. Check the order and whether it stays stable while location updates. Try again with location access off.
- On the map, zoom out to check grouping, then zoom in and open a location.

Please send any unexpected behavior through TestFlight feedback.

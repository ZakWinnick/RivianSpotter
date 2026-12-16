#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .build/core-checks
cp Sources/SpotterCore/Resources/catalog.json .build/core-checks/catalog.json
cp Sources/SpotterCore/Resources/awards.json .build/core-checks/awards.json
swiftc -D STANDALONE_CORE_TESTS -swift-version 5 \
  Sources/SpotterCore/Place.swift Sources/SpotterCore/CatalogUpdates.swift Sources/SpotterCore/Journal.swift Sources/SpotterCore/CloudJournalStorage.swift Sources/SpotterCore/CheckInSuggestion.swift Sources/SpotterCore/SharedStore.swift Sources/SpotterCore/PlacesSnapshot.swift Sources/SpotterCore/AccountSync.swift Sources/SpotterCore/RanPerformance.swift Sources/SpotterCore/Awards.swift Sources/SpotterCore/Community.swift \
  Tests/SpotterCoreTests/JournalTests.swift Tests/SpotterCoreTests/CatalogUpdateTests.swift Tests/SpotterCoreTests/CheckInSuggestionTests.swift Tests/SpotterCoreTests/SharedStoreTests.swift Tests/SpotterCoreTests/PlacesSnapshotTests.swift Tests/SpotterCoreTests/AccountSyncTests.swift Tests/SpotterCoreTests/RanPerformanceTests.swift Tests/SpotterCoreTests/TitleCaseTests.swift Tests/SpotterCoreTests/TripSyncTests.swift Tests/SpotterCoreTests/AwardsTests.swift Tests/SpotterCoreTests/CommunityTests.swift Tools/StandaloneTests.swift \
  -o .build/core-checks/SpotterCoreChecks
.build/core-checks/SpotterCoreChecks

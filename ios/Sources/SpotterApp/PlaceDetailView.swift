import SwiftUI
import MapKit
import Charts
#if SWIFT_PACKAGE
import SpotterCore
#endif
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Facades "Store Details": photo, name, pills, feature chips, then grouped cards.
struct PlaceDetail: View {
    let placeID: String
    @EnvironmentObject private var store: SpotterStore
    var body: some View {
        if let place = store.place(id: placeID) {
            PlaceDetailContent(place: place)
        } else {
            ContentUnavailableView("Location Unavailable", systemImage: "mappin.slash",
                                   description: Text("This location is no longer in the directory."))
        }
    }
}

private enum DetailSheet: Identifiable {
    case address, checkIn, receipts, info(GlossaryEntry), edit(Visit)
    var id: String {
        switch self {
        case .address: "address"
        case .checkIn: "checkIn"
        case .receipts: "receipts"
        case .info(let entry): "info:\(entry.id)"
        case .edit(let visit): "edit:\(visit.id)"
        }
    }
}

private struct PlaceDetailContent: View {
    let place: Place
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var sheet: DetailSheet?
    @State private var actionError: String?
    private var palette: GuidePalette { .init(scheme: scheme) }
    private var visits: [Visit] { store.visits(to: place) }
    var body: some View {
        ScrollViewReader { proxy in
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                PlaceDetailPhoto(place: place)
                HStack(alignment: .top, spacing: 12) {
                    Text(place.guideName).font(.title.bold()).fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    if let grade = place.reliability, place.status != "planned" { ReliabilityBadge(value: grade, compact: true) }
                }.padding(.top, 4)
                pills
                if !place.siteFeatures.isEmpty {
                    TagFlow(spacing: 6) {
                        ForEach(place.siteFeatures, id: \.self) { feature in
                            Button { sheet = .info(.feature(feature)) } label: { Pill(text: feature.titleCased, style: .chip) }
                                .buttonStyle(.plain).accessibilityHint("Shows what this feature means")
                        }
                    }
                }
                addressCard.padding(.top, 4)
                actions
                if place.hours != nil || place.serviceHours != nil {
                    InfoCard(title: "Hours", symbol: "clock.fill", color: .blue) {
                        if let hours = place.hours { DetailFact(title: "Visiting Hours", value: hours) }
                        if let hours = place.serviceHours { DetailFact(title: "Service Hours", value: hours) }
                    }
                }
                recordCard
                ForEach(Array((place.information ?? []).enumerated()), id: \.offset) { index, section in
                    informationCard(section)
                    // Charger status and curves follow the RAN summary, before pricing, as on the website.
                    if index == ranPerformanceIndex { RanPerformanceCards(place: place).id("ran-performance") }
                }
                PlacePostsCard(place: place).id("posts")
                nearbyCard
                visitsCard
                CardButtonRow {
                    if let url = place.websiteURL {
                        Link(destination: url) { Label("Website", systemImage: "link").cardButton() }
                    }
                    if let url = place.websiteURL {
                        ShareLink(item: url, subject: Text(place.name)) { Label("Share", systemImage: "square.and.arrow.up").cardButton() }
                    }
                }.buttonStyle(.plain)
                morePlacesCard.id("more-places")
            }.padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 28)
                .frame(maxWidth: 680).frame(maxWidth: .infinity)
        }
        #if DEBUG
        // Screenshots: `-ScreenshotScroll ran-performance|posts|more-places` scrolls to that part of the page.
        .task {
            guard let target = UserDefaults.standard.string(forKey: "ScreenshotScroll") else { return }
            try? await Task.sleep(for: .seconds(3))
            withAnimation { proxy.scrollTo(target, anchor: .top) }
        }
        #endif
        }
        .background(palette.paper)
        .navigationTitle("Location Details").inlineNavigationTitle()
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button {
                    if !store.perform({ try $0.toggleSaved(place) }) { actionError = store.takeError() }
                } label: { Image(systemName: store.isSaved(place) ? "bookmark.fill" : "bookmark") }
                    .disabled(!store.ready)
                    .accessibilityLabel(store.isSaved(place) ? "Remove from Saved" : "Save location")
                Menu {
                    Button { sheet = .checkIn } label: { Label("Add Visit", systemImage: "checkmark.seal") }
                    if store.isBaseCamp(place) {
                        Button(role: .destructive) { setBaseCamp(nil) } label: { Label("Remove as Base Camp", systemImage: "tent") }
                    } else {
                        Button { setBaseCamp(place) } label: { Label("Make Base Camp", systemImage: "tent") }
                    }
                } label: { Image(systemName: "ellipsis.circle") }
                    .disabled(!store.ready).accessibilityLabel("More")
            }
        }
        .sheet(item: $sheet) { item in
            Group {
                switch item {
                case .address: AddressSheet(place: place)
                case .checkIn: CheckInView(place: place)
                case .receipts: ReceiptSheet(visits: visits, addVisit: { sheet = .checkIn })
                case .info(let entry): GlossarySheet(entry: entry)
                case .edit(let visit): VisitEditor(visit: visit)
                }
            }.spotterEnvironment(store)
        }
        .actionError($actionError)
    }
    /// Where the RAN charger status and curves go: after the network's summary, or after a
    /// coming-soon site's status. Nil for places without RAN charging.
    private var ranPerformanceIndex: Int? {
        guard place.types.contains(.ran), let sections = place.information, !sections.isEmpty else { return nil }
        if let summary = sections.firstIndex(where: { $0.title == PlaceType.ran.displayName }) { return summary }
        return place.status == "planned" ? 0 : nil
    }
    /// Side by side normally; stacked at accessibility text sizes so labels stay readable.
    private func setBaseCamp(_ value: Place?) {
        if !store.perform({ try $0.setBaseCamp(value) }) { actionError = store.takeError() }
    }

    private var pills: some View {
        TagFlow(spacing: 6) {
            // A Service + Demo Center shows both kinds, service first, as Rivian names it.
            ForEach(place.isServiceAndDemo ? [.service, .demo] : place.browseTypes) { type in
                Button { sheet = .info(.type(type)) } label: {
                    Pill(text: type == .ran ? "RAN" : type.rawValue, style: .filled(Color(hex: type.mapColorHex)))
                }.buttonStyle(.plain).accessibilityLabel(type.displayName).accessibilityHint("Shows what this location type is")
            }
            if place.statusGroup != .listed {
                Pill(text: place.statusLabel, style: .outlined(place.statusGroup == .comingSoon ? Color(hex: "#b4621a") : .secondary))
            }
            if store.isBaseCamp(place) { Pill(text: "Base Camp", symbol: "tent.fill", style: .filled(GuidePalette.forest)) }
            Button { sheet = visits.isEmpty ? .checkIn : .receipts } label: {
                if visits.isEmpty { Pill(text: "Visit", symbol: "plus", style: .chip) }
                else { Pill(text: visits.count == 1 ? "Visited" : "Visited \(visits.count)×", symbol: "checkmark.seal.fill", style: .filled(.visited), chevron: true) }
            }.buttonStyle(.plain).disabled(!store.ready)
                .accessibilityLabel(visits.isEmpty ? "Add a visit" : "Visited \(visits.count) \(visits.count == 1 ? "time" : "times"), show receipts")
        }
    }

    private var addressCard: some View {
        Button { sheet = .address } label: {
            InfoCard(title: "Address", symbol: "location.fill", color: .orange, chevron: true) {
                VStack(alignment: .leading, spacing: 2) {
                    if let permit = place.permit, place.address == nil {
                        Text("\(permit.address)\n\(place.cardLocality)").font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        Text(permit.addressNote.map { "\($0.prefix(1).uppercased())\($0.dropFirst())" } ?? "Address reported by \(permit.sourceName)")
                            .font(.caption).foregroundStyle(.secondary).padding(.top, 4)
                    } else {
                        Text(place.address == nil ? "Street address not published\n\(place.postalAddress)" : place.postalAddress)
                            .font(.subheadline).fixedSize(horizontal: false, vertical: true)
                    }
                    if place.permit != nil {
                        EmptyView()
                    } else if !place.hasMapCoordinates {
                        Text("No map pin published").font(.caption).foregroundStyle(.secondary).padding(.top, 4)
                    } else if !place.hasPreciseCoordinates {
                        Text("Approximate area · exact location not published").font(.caption).foregroundStyle(.secondary).padding(.top, 4)
                    }
                }
            }
        }.buttonStyle(.plain).accessibilityHint("Shows the map and address options")
    }

    @ViewBuilder private var actions: some View {
        let directions = place.directionsURL
        if directions != nil || place.phoneURL != nil || place.safeBookingURL != nil {
            CardButtonRow {
                if let directions {
                    Link(destination: directions) { Label("Directions", systemImage: "arrow.triangle.turn.up.right.diamond.fill").cardButton(prominent: true) }
                }
                if let url = place.phoneURL {
                    Link(destination: url) { Label("Call", systemImage: "phone.fill").cardButton() }
                }
                if let url = place.safeBookingURL { DemoBookingButton(url: url) }
            }.buttonStyle(.plain)
        }
    }

    /// Facades shows a store timeline. The directory has no opening history, so this card shows
    /// only what is published: the listed status and when the listing was last checked.
    private var recordCard: some View {
        InfoCard(title: "Record", symbol: "calendar", color: .indigo) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Status: \(place.statusLabel)").font(.subheadline.weight(.semibold))
                if let checked = place.checkedOn, let date = Self.isoDay.date(from: checked) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Listing Checked: \(date.formatted(date: .long, time: .omitted))").font(.subheadline.weight(.semibold))
                        Text(date, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
                    }
                }
                if let url = place.safeSourceURL {
                    Link("Published Source ↗", destination: url).font(.caption.weight(.semibold))
                }
            }
        }
    }
    private static let isoDay: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    @ViewBuilder private func informationCard(_ section: PlaceInformation) -> some View {
        let (symbol, color) = sectionStyle(section.title)
        if section.expandable {
            InfoCard(title: section.title.titleCased, symbol: symbol, color: color) {
                DisclosureGroup("Show Details") { informationFacts(section).padding(.top, 10) }
                    .font(.subheadline)
            }
        } else {
            InfoCard(title: section.title.titleCased, symbol: symbol, color: color,
                     reliability: (place.information ?? []).filter { $0.metrics != nil }.count > 1 ? section.reliability : nil) {
                informationFacts(section)
            }
        }
    }
    private func sectionStyle(_ title: String) -> (String, Color) {
        if title.contains("pricing") { return ("dollarsign", .green) }
        if title == "Site features" { return ("sparkles", .pink) }
        if title.contains("charger") { return ("ev.charger.fill", Color(hex: PlaceType.ran.mapColorHex)) }
        if title.contains("Time-of-use") { return ("clock.fill", .teal) }
        if title == "Waypoints" { return ("bolt.car.fill", Color(hex: PlaceType.waypoint.mapColorHex)) }
        if title.contains("Network") { return ("bolt.fill", Color(hex: PlaceType.ran.mapColorHex)) }
        if title.contains("visit") { return ("figure.walk", palette.accent) }
        return ("info", .gray)
    }
    private func informationFacts(_ section: PlaceInformation) -> some View {
        let pricing = section.title.hasSuffix(" pricing")
        let metrics = section.metrics ?? (pricing ? Array(section.facts.prefix(2)) : nil)
        let facts = section.facts.filter { fact in
            if pricing && (metrics ?? []).contains(fact) { return false }
            if section.reliability != nil && fact.title == "Published reliability grade" { return false }
            if section.metrics != nil && ["Chargers", "Maximum rated power", "Vehicle access"].contains(fact.title) { return false }
            // Tags already appear as feature chips under the name.
            if !(section.tags ?? []).isEmpty && ["Amenities", "At this location"].contains(fact.title) { return false }
            return true
        }
        return VStack(alignment: .leading, spacing: 14) {
            if let metrics {
                HStack(alignment: .top, spacing: 12) {
                    ForEach(Array(metrics.enumerated()), id: \.offset) { _, metric in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(metric.value).font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
                            Text(metric.title.titleCased).font(.caption).foregroundStyle(palette.secondary)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(10)
                            .background(palette.paper, in: RoundedRectangle(cornerRadius: 8))
                    }
                }
            }
            if section.metrics != nil {
                Text("Station details, not live charger availability. Check connector compatibility and host access rules before visiting.")
                    .font(.caption).foregroundStyle(palette.secondary)
            }
            ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
                if fact.title == "Connectors" { WebsiteTags(values: [fact.value]) }
                else { DetailFact(title: fact.title.titleCased, value: fact.value) }
            }
            if let url = section.safeSourceURL { Link("Source ↗", destination: url).font(.caption.weight(.semibold)) }
        }.textSelection(.enabled)
    }

    @ViewBuilder private var nearbyCard: some View {
        let related = (place.relatedPlaceIDs ?? []).compactMap { store.place(id: $0) }
        if !related.isEmpty {
            InfoCard(title: "Also at This Site", symbol: "mappin.and.ellipse", color: .green) {
                ForEach(related) { nearby in
                    NavigationLink(value: Route.place(nearby.id)) {
                        HStack {
                            Text(nearby.guideName).font(.subheadline)
                            Text(nearby.cardCaption).font(.caption).foregroundStyle(.secondary)
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                        }.frame(minHeight: 36).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder private var morePlacesCard: some View {
        let groups = place.nearbyGroups(in: store.places)
        if !groups.places.isEmpty {
            InfoCard(title: "More Places in \(place.region)", symbol: "map.fill", color: .green) {
                Text("Straight-line distances from this location. Approximate pins are marked “Approx.”")
                    .font(.caption).foregroundStyle(.secondary)
                ForEach(groups.places) { nearbyRow($0) }
            }
        }
        if !groups.reports.isEmpty || !groups.olderReports.isEmpty {
            InfoCard(title: "Reported Nearby", symbol: "hammer.fill", color: Color(hex: "#b4621a")) {
                Text("Charging sites reported from permits and construction, not yet on Rivian’s map.")
                    .font(.caption).foregroundStyle(.secondary)
                ForEach(groups.reports) { nearbyRow($0) }
                if !groups.olderReports.isEmpty {
                    let count = groups.olderReports.count
                    DisclosureGroup("\(count) older \(count == 1 ? "report" : "reports") with no recent update") {
                        ForEach(groups.olderReports) { nearbyRow($0) }
                    }.font(.subheadline).padding(.top, 4)
                }
            }
        }
    }
    /// Reports in the same city are told apart by site name or street, as on the website.
    private func nearbyCaption(_ other: Place) -> String {
        guard other.planningSource == "permit-filing", let permit = other.permit else { return other.cardCaption }
        return [other.shortTypeLabel, permit.siteName ?? permit.address, (permit.label ?? permit.stageLabel).titleCased].joined(separator: " · ")
    }
    private func nearbyRow(_ other: Place) -> some View {
        NavigationLink(value: Route.place(other.id)) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(other.guideName).font(.subheadline.weight(.semibold))
                    Text(nearbyCaption(other)).font(.caption).foregroundStyle(.secondary)
                    Text(place.distanceLabel(to: other) ?? "Distance Unavailable")
                        .font(.caption).monospacedDigit().foregroundStyle(.secondary)
                }.fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary).accessibilityHidden(true)
            }.padding(.vertical, 8).frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private var visitsCard: some View {
        InfoCard(title: "Your Visits", symbol: "checkmark.seal.fill", color: .visited) {
            if visits.isEmpty {
                Text("No visits recorded. Visits and notes are private.").font(.subheadline).foregroundStyle(palette.secondary)
            } else {
                ForEach(visits) { visit in
                    Button { sheet = .edit(visit) } label: {
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(visit.visitedAt.formatted(date: .long, time: .shortened)).font(.subheadline.weight(.semibold))
                                if !visit.note.isEmpty { Text(visit.note).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                        }.frame(minHeight: 36).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityHint("Edit or delete this visit")
                }
            }
            HStack(spacing: 16) {
                Button { sheet = .checkIn } label: { Label("Add Visit", systemImage: "plus").font(.subheadline.weight(.semibold)) }
                if !visits.isEmpty {
                    Button { sheet = .receipts } label: { Label("Receipts", systemImage: "ticket").font(.subheadline.weight(.semibold)) }
                }
            }.buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 36).disabled(!store.ready)
        }
    }
}

/// A grouped card with a small colored icon tile, like Facades' Address and Timeline cards.
struct InfoCard<Content: View>: View {
    let title: String
    let symbol: String
    let color: Color
    var chevron = false
    var reliability: PlaceReliability? = nil
    @ViewBuilder let content: () -> Content
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                IconTile(symbol: symbol, color: color)
                Text(title).font(.headline).fixedSize(horizontal: false, vertical: true)
                if chevron { Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary) }
                Spacer(minLength: 4)
                if let reliability { ReliabilityBadge(value: reliability, compact: true) }
            }.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
            content()
        }.frame(maxWidth: .infinity, alignment: .leading).padding(14)
            .background(GuidePalette(scheme: scheme).surface, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(GuidePalette(scheme: scheme).line, lineWidth: 0.5))
            .contentShape(RoundedRectangle(cornerRadius: 14))
    }
}

struct IconTile: View {
    let symbol: String
    let color: Color
    var size: CGFloat = 24
    @ScaledMetric(relativeTo: .body) private var scale = 1.0
    var body: some View {
        // Scale the symbol to fit the tile so wide glyphs (a tent, a car) never spill past its edges.
        Image(systemName: symbol).resizable().scaledToFit().fontWeight(.semibold).foregroundStyle(.white)
            .frame(width: size * 0.6 * scale, height: size * 0.6 * scale)
            .frame(width: size * scale, height: size * scale)
            .background(color.gradient, in: RoundedRectangle(cornerRadius: size * 0.27 * scale))
            .accessibilityHidden(true)
    }
}

/// Facades' small rounded labels: filled for the type and visits, gray for feature chips.
struct Pill: View {
    enum Style { case filled(Color), outlined(Color), chip }
    let text: String
    var symbol: String? = nil
    let style: Style
    var chevron = false
    var body: some View {
        HStack(spacing: 3) {
            if let symbol { Image(systemName: symbol).font(.caption2.weight(.bold)) }
            Text(text)
            if chevron { Image(systemName: "chevron.right").font(.caption2.weight(.bold)) }
        }.font(.caption.weight(.semibold)).lineLimit(1)
            .padding(.horizontal, 9).padding(.vertical, 4)
            .foregroundStyle(foreground).background(background, in: Capsule())
            .overlay { if case .outlined(let color) = style { Capsule().stroke(color, lineWidth: 1) } }
    }
    private var foreground: Color {
        switch style {
        case .filled: .white
        case .outlined(let color): color
        case .chip: .secondary
        }
    }
    private var background: Color {
        switch style {
        case .filled(let color): color
        case .outlined: .clear
        case .chip: Color.secondary.opacity(0.18)
        }
    }
}

extension View {
    /// Facades' wide rounded buttons under the place cards.
    func cardButton(prominent: Bool = false) -> some View { modifier(CardButton(prominent: prominent)) }
    func inlineNavigationTitle() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }
    /// Keep list titles in an opaque navigation bar, independent of scroll content.
    func fixedListTitle(_ title: String, background: Color) -> some View {
        #if os(iOS)
        self.navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(title).font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
                }
            }
            .toolbar(.visible, for: .navigationBar)
            .toolbarBackground(background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .preventListTitleMinimization()
        #else
        self.navigationTitle(title)
        #endif
    }

    @ViewBuilder
    private func preventListTitleMinimization() -> some View {
        #if os(iOS)
        // iOS 27 can minimize the entire navigation bar while a list scrolls.
        // The replacement SwiftUI API has been reported to have a missing weak
        // symbol on 27.0.0; keep that release on the existing behavior.
        if #available(iOS 27.0.1, *) {
            self.toolbarMinimizationBehavior(.never, for: .navigationBar)
        } else {
            self
        }
        #else
        self
        #endif
    }
}
/// A row of card buttons that always fits: side by side at equal widths with icon and title,
/// then with the icon above a smaller title (narrow screens such as the iPhone Duo's outer
/// display), then one per line. Accessibility text sizes go straight to one per line.
struct CardButtonRow<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(spacing: 10) { content }
        } else {
            ViewThatFits(in: .horizontal) {
                EqualWidthRow(spacing: 10) { content }
                EqualWidthRow(spacing: 8) { content }.environment(\.stackedCardButtons, true)
                VStack(spacing: 10) { content }
            }
        }
    }
}

/// Lays its views out side by side at one shared width. Its ideal width is what the widest view
/// needs times the count, so `ViewThatFits` only picks it when no title would be cut off.
private struct EqualWidthRow: Layout {
    var spacing: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideal = subviews.map { $0.sizeThatFits(.unspecified) }
        let gaps = spacing * CGFloat(max(0, subviews.count - 1))
        let width = proposal.width ?? ((ideal.map(\.width).max() ?? 0) * CGFloat(subviews.count) + gaps)
        let column = subviews.isEmpty ? 0 : (width - gaps) / CGFloat(subviews.count)
        let height = subviews.map { $0.sizeThatFits(ProposedViewSize(width: column, height: nil)).height }.max() ?? 0
        return CGSize(width: width, height: height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard !subviews.isEmpty else { return }
        let column = (bounds.width - spacing * CGFloat(subviews.count - 1)) / CGFloat(subviews.count)
        for (index, subview) in subviews.enumerated() {
            subview.place(at: CGPoint(x: bounds.minX + CGFloat(index) * (column + spacing), y: bounds.minY),
                          proposal: ProposedViewSize(width: column, height: bounds.height))
        }
    }
}

private struct StackedCardButtonsKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// Card buttons show their icon above the title, for rows that are short on width.
    var stackedCardButtons: Bool {
        get { self[StackedCardButtonsKey.self] }
        set { self[StackedCardButtonsKey.self] = newValue }
    }
}

private struct StackedCardLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        VStack(spacing: 3) {
            // One icon height, so every title sits on the same line.
            configuration.icon.font(.body.weight(.semibold)).frame(height: 22)
            configuration.title.font(.caption.weight(.semibold))
        }.padding(.vertical, 6).padding(.horizontal, 4)
    }
}

private struct CardButton: ViewModifier {
    let prominent: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.stackedCardButtons) private var stacked
    func body(content: Content) -> some View {
        let palette = GuidePalette(scheme: scheme)
        Group {
            if stacked { content.labelStyle(StackedCardLabel()) } else { content.padding(.horizontal, 10) }
        }.font(.subheadline.weight(.semibold)).lineLimit(1)
            .foregroundStyle(prominent ? palette.onAccent : palette.accent)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(prominent ? palette.accent : palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.line, lineWidth: prominent ? 0 : 0.5))
    }
}

/// Facades' address sheet: a close-up map with Open in Maps and Copy Address.
struct AddressSheet: View {
    let place: Place
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var copied = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if place.hasMapCoordinates {
                        PlacesMap(places: [place], open: { _ in }, closeUp: true)
                            .frame(height: 260).clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                    Text(place.postalAddress).font(.headline).textSelection(.enabled)
                    if place.address == nil { Text("Street address not published.").font(.caption).foregroundStyle(.secondary) }
                    if let url = place.directionsURL {
                        Link(destination: url) { sheetRow("Open in Maps", symbol: "map.fill", color: .orange) }.buttonStyle(.plain)
                    }
                    Button {
                        copy(place.postalAddress); copied = true
                    } label: { sheetRow(copied ? "Copied" : "Copy Address", symbol: "doc.on.doc.fill", color: GuidePalette(scheme: scheme).accent) }
                        .buttonStyle(.plain)
                }.padding(16)
            }.background(GuidePalette(scheme: scheme).paper)
                .navigationTitle("Address").inlineNavigationTitle()
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }.presentationDetents([.medium, .large])
    }
    private func sheetRow(_ title: String, symbol: String, color: Color) -> some View {
        HStack(spacing: 10) {
            IconTile(symbol: symbol, color: color)
            Text(title).font(.body.weight(.semibold))
            Spacer()
        }.padding(14).background(GuidePalette(scheme: scheme).surface, in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
    }
    private func copy(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #else
        NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
}

// MARK: - RAN charger status and charging curves

/// Loads the RAN charger status and charging curve feed for place pages. Kept for a minute in
/// memory, like the website, and on disk so a page opened offline shows the last known numbers.
@MainActor final class RanPerformanceService: ObservableObject {
    static let shared = RanPerformanceService()
    enum State { case idle, loading, loaded, unavailable }
    @Published private(set) var feed: RanPerformance?
    @Published private(set) var state = State.idle
    private var fetchedAt: Date?
    private let cacheURL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("ran-performance.json")

    func refresh() async {
        if let fetchedAt, Date().timeIntervalSince(fetchedAt) < 60, feed != nil { return }
        if state == .loading { return }
        if feed == nil, let data = try? Data(contentsOf: cacheURL) { feed = RanPerformance.decode(data) }
        state = .loading
        var request = URLRequest(url: RanPerformance.feedURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let (data, response) = try? await URLSession.shared.data(for: request),
           (response as? HTTPURLResponse)?.statusCode == 200, let fresh = RanPerformance.decode(data) {
            feed = fresh; fetchedAt = Date(); state = .loaded
            try? data.write(to: cacheURL, options: .atomic)
        } else {
            state = feed == nil ? .unavailable : .loaded
        }
    }
}

/// Charger Status and Charging Curves on a RAN page, as on the website.
struct RanPerformanceCards: View {
    let place: Place
    @ObservedObject private var service = RanPerformanceService.shared
    @Environment(\.colorScheme) private var scheme
    private var palette: GuidePalette { .init(scheme: scheme) }
    private static let when: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "MMM d, h:mm a zzz"
        return formatter
    }()

    /// The messages the website shows when there's nothing to chart.
    private var emptyMessages: (status: String, curves: String) {
        if place.status == "planned" { return ("Coming soon.", "Charging curves will appear once sessions are reported.") }
        if !place.listed { return ("This station is no longer listed.", "No current charging curves are available.") }
        if place.stationID != nil && service.state == .unavailable { return ("Temporarily unavailable.", "Temporarily unavailable.") }
        return ("No charger status has been reported.", "No charging curves have been reported.")
    }
    private var station: RanPerformance.Station? {
        guard place.status != "planned", place.listed, let id = place.stationID else { return nil }
        return service.feed?.stations[id]
    }
    private var loading: Bool { station == nil && place.stationID != nil && place.status != "planned" && place.listed
        && (service.state == .idle || service.state == .loading) }

    var body: some View {
        Group {
            InfoCard(title: "Charger Status", symbol: "ev.charger.fill", color: Color(hex: PlaceType.ran.mapColorHex)) {
                if let availability = station?.availability {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(availability.working) of \(availability.total)").font(.title2.bold())
                        Text("chargers available").font(.subheadline).foregroundStyle(palette.secondary)
                    }.accessibilityElement(children: .combine)
                    Text(statusLine(availability)).font(.caption).foregroundStyle(palette.secondary)
                } else if loading {
                    ProgressView().frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(emptyMessages.status).font(.subheadline).foregroundStyle(palette.secondary)
                }
            }
            InfoCard(title: "Charging Curves", symbol: "chart.xyaxis.line", color: .teal) {
                if let curves = station?.curves, !curves.isEmpty {
                    Text("Observed charging over the last 12 months, by model and battery pack.")
                        .font(.caption).foregroundStyle(palette.secondary)
                    ChargingCurveChart(curves: curves)
                    VStack(spacing: 0) {
                        HStack {
                            Text("Vehicle and Pack").frame(maxWidth: .infinity, alignment: .leading)
                            Text("20–80%").frame(width: 64, alignment: .trailing)
                            Text("Vehicles").frame(width: 64, alignment: .trailing)
                        }.font(.caption.weight(.semibold)).foregroundStyle(palette.secondary).padding(.bottom, 6)
                        ForEach(Array(curves.enumerated()), id: \.offset) { index, curve in
                            Divider()
                            HStack {
                                HStack(spacing: 6) {
                                    ChargingCurveKey(index: index)
                                    Text(curve.label).font(.subheadline)
                                }.frame(maxWidth: .infinity, alignment: .leading)
                                Text(curve.minutes20To80.map { "\($0) min" } ?? "—").frame(width: 64, alignment: .trailing)
                                Text(curve.vehicleCount.map(String.init) ?? "—").frame(width: 64, alignment: .trailing)
                            }.font(.subheadline.monospacedDigit()).padding(.vertical, 8)
                                .accessibilityElement(children: .combine)
                        }
                    }
                } else if loading {
                    ProgressView().frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(emptyMessages.curves).font(.subheadline).foregroundStyle(palette.secondary)
                }
            }
        }
        .task(id: place.stationID) { if place.stationID != nil { await service.refresh() } }
    }
    private func statusLine(_ availability: RanPerformance.Availability) -> String {
        if let reported = availability.reportedAt { return "Equipment in service · Reported \(Self.when.string(from: reported))" }
        if let checked = availability.checkedAt { return "Equipment in service · Checked \(Self.when.string(from: checked))" }
        return "Equipment in service"
    }
}

/// Lines are told apart by color and dash pattern, so the chart reads without color too.
private let curveColors: [Color] = [.teal, .orange, .indigo, .pink, .green, .brown]
private let curveDashes: [[CGFloat]] = [[], [9, 4], [3, 4], [12, 4, 3, 4]]

private struct ChargingCurveKey: View {
    let index: Int
    var body: some View {
        Canvas { context, size in
            var path = Path(); path.move(to: CGPoint(x: 0, y: size.height / 2)); path.addLine(to: CGPoint(x: size.width, y: size.height / 2))
            context.stroke(path, with: .color(curveColors[index % curveColors.count]),
                           style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: curveDashes[index % curveDashes.count]))
        }.frame(width: 22, height: 10).accessibilityHidden(true)
    }
}

private struct ChargingCurveChart: View {
    let curves: [RanPerformance.Curve]
    var body: some View {
        Chart {
            ForEach(Array(curves.enumerated()), id: \.offset) { index, curve in
                ForEach(Array(curve.points.enumerated()), id: \.offset) { _, point in
                    LineMark(x: .value("Battery charge", point.percent), y: .value("Power", point.kw),
                             series: .value("Vehicle", "\(index)"))
                        .foregroundStyle(curveColors[index % curveColors.count])
                        .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: curveDashes[index % curveDashes.count]))
                        .interpolationMethod(.monotone)
                }
            }
        }
        .chartXScale(domain: 0...100)
        .chartXAxis { AxisMarks(values: [0, 20, 40, 60, 80, 100]) { value in
            AxisGridLine(); AxisValueLabel { if let v = value.as(Double.self) { Text("\(Int(v))%") } }
        } }
        .chartYAxis { AxisMarks(position: .leading) { value in
            AxisGridLine(); AxisValueLabel { if let v = value.as(Double.self) { Text("\(Int(v))") } }
        } }
        .chartXAxisLabel("Battery Charge", alignment: .center)
        .chartYAxisLabel("kW")
        .frame(height: 200)
        .accessibilityLabel("Charging power in kilowatts by battery percentage")
        .accessibilityValue(curves.map { curve in
            let peak = curve.points.map(\.kw).max() ?? 0
            return "\(curve.label): peak \(Int(peak)) kilowatts" + (curve.minutes20To80.map { ", 20 to 80 percent in \($0) minutes" } ?? "")
        }.joined(separator: "; "))
    }
}

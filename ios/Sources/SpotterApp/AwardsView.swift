import SwiftUI
#if SWIFT_PACKAGE
import SpotterCore
#endif

/// Every award, earned ones first with the day they were earned, the rest with what they take.
struct AwardsView: View {
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    private var palette: GuidePalette { .init(scheme: scheme) }

    var body: some View {
        let earned = Dictionary(uniqueKeysWithValues: store.earnedAwards.map { ($0.id, $0.earnedAt) })
        let definitions = store.awardDefinitions
        let ordered = definitions.filter { earned[$0.id] != nil } + definitions.filter { earned[$0.id] == nil }
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("\(earned.count) of \(definitions.count) Earned")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10)], spacing: 10) {
                    ForEach(ordered) { award in
                        AwardTile(award: award, earnedAt: earned[award.id])
                    }
                }
                Text("Awards come from your visits and trips. Removing a visit can remove an award.")
                    .font(.footnote).foregroundStyle(.secondary).padding(.top, 6)
            }.padding(16).frame(maxWidth: 900).frame(maxWidth: .infinity)
        }
        .background(palette.paper)
        .navigationTitle("Awards").inlineNavigationTitle()
    }
}

private struct AwardTile: View {
    let award: AwardDefinition
    let earnedAt: Date?
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Image(systemName: award.symbol)
                .font(.title2)
                .foregroundStyle(earnedAt == nil ? Color.secondary : .white)
                .frame(width: 44, height: 44)
                .background(earnedAt == nil ? Color.secondary.opacity(0.15) : .orange, in: RoundedRectangle(cornerRadius: 10))
            Text(award.name).font(.subheadline.weight(.semibold))
                .foregroundStyle(earnedAt == nil ? .secondary : .primary)
            Text(earnedAt.map { "Earned \($0.formatted(date: .abbreviated, time: .omitted))" } ?? award.detail)
                .font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12).frame(maxWidth: .infinity, minHeight: 130, alignment: .topLeading)
        .background((earnedAt == nil ? Color.secondary : .orange).opacity(scheme == .dark ? 0.18 : 0.1), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(earnedAt == nil ? "\(award.name), not yet earned. \(award.detail)" : "\(award.name), earned. \(award.detail)")
    }
}

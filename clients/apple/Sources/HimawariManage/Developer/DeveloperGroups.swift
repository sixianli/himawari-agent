import Foundation

enum DeveloperItem {
    case row(DeveloperRow)
    case headline([DeveloperHeadline])
    case verdict(DeveloperVerdict)
    case tiles([DeveloperTile])
    case columns(DeveloperColumns)
    case pair(DeveloperPair)
    case picker([DeveloperPickerOption])
    case scatter(DeveloperScatter)
    case stack(DeveloperStack)
    case timeline(DeveloperTimeline)
    case frame(DeveloperFrame)
    case text(DeveloperText)
    case ticks([DeveloperTick])
    case waterfall(DeveloperWaterfallRow)
    case context(DeveloperContext)
    case budget(DeveloperBudget)
}

struct DeveloperGroup: Identifiable {
    let id: Int
    let header: String?
    var items: [DeveloperItem]
    var footer: String?

    static func list(_ blocks: [DeveloperBlock]) -> [DeveloperGroup] {
        var groups: [DeveloperGroup] = []
        var header: String?
        func start(_ index: Int, _ items: [DeveloperItem]) {
            groups.append(DeveloperGroup(id: index, header: header, items: items, footer: nil))
            header = nil
        }
        func joins(_ fits: (DeveloperItem) -> Bool) -> Int? {
            guard header == nil, let last = groups.indices.last, let item = groups[last].items.last, fits(item) else { return nil }
            return last
        }
        let afterHeadline = { (item: DeveloperItem) in if case .headline = item { true } else { false } }
        let leadsRows = { (item: DeveloperItem) in
            switch item {
            case .stack, .verdict: true
            default: false
            }
        }
        let afterStack = { (item: DeveloperItem) in if case .stack = item { true } else { false } }
        let afterLabel = { (item: DeveloperItem) in if case .text(let text) = item { text.label != nil && text.style != "mono" } else { false } }
        let afterHead = { (item: DeveloperItem) in afterStack(item) || afterLabel(item) }
        let afterLabeledMono = { (item: DeveloperItem) in if case .text(let text) = item { text.label != nil && text.style == "mono" } else { false } }
        for (index, block) in blocks.enumerated() {
            switch block {
            case .section(let title):
                header = title
            case .card(let rows):
                if let last = joins(leadsRows) {
                    groups[last].items += rows.map(DeveloperItem.row)
                } else {
                    start(index, rows.map(DeveloperItem.row))
                }
            case .headline(let items):
                start(index, [.headline(items)])
            case .verdict(let verdict):
                start(index, [.verdict(verdict)])
            case .tiles(let tiles):
                start(index, [.tiles(tiles)])
            case .columns(let columns):
                start(index, [.columns(columns)])
            case .scatter(let scatter):
                start(index, [.scatter(scatter)])
            case .stack(let stack):
                if let last = joins(afterLabel) {
                    groups[last].items.append(.stack(stack))
                } else {
                    start(index, [.stack(stack)])
                }
            case .timeline(let timeline):
                if let last = joins(afterHeadline) {
                    groups[last].items.append(.timeline(timeline))
                } else {
                    start(index, [.timeline(timeline)])
                }
            case .frames(let frames):
                start(index, frames.map(DeveloperItem.frame))
            case .pairs(let pairs):
                if let last = joins(afterHead) {
                    groups[last].items += pairs.map(DeveloperItem.pair)
                } else {
                    start(index, pairs.map(DeveloperItem.pair))
                }
            case .picker(let options):
                start(index, [.picker(options)])
            case .text(let text):
                if text.style == "body", text.label == nil {
                    guard header == nil, let last = groups.indices.last, groups[last].footer == nil else { continue }
                    groups[last].footer = text.body
                } else if text.style != "mono", let last = joins(afterLabel) {
                    groups[last].items.append(.text(text))
                } else if text.style == "mono", text.label != nil, let last = joins(afterLabeledMono) {
                    groups[last].items.append(.text(text))
                } else {
                    start(index, [.text(text)])
                }
            case .waterfall(let waterfall):
                start(index, [.ticks(waterfall.ticks)] + waterfall.rows.map(DeveloperItem.waterfall))
            case .context(let context):
                start(index, [.context(context)])
            case .budget(let budget):
                if let last = joins(afterHeadline) {
                    groups[last].items.append(.budget(budget))
                } else {
                    start(index, [.budget(budget)])
                }
            case .unknown:
                continue
            }
        }
        return groups
    }
}

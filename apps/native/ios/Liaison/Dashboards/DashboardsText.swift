// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Catalog copy of the dashboards screens by key.
typealias DT = SharedText

/// Accessibility identifiers of the dashboards screens (the same ids as Android's test tags).
enum DashIds {
    static let workRow = "work.dashboards"
    static let index = "dashboards.index"
    static let indexFailed = "dashboards.index.failed"
    static let indexEmpty = "dashboards.index.empty"
    static let indexNoMatch = "dashboards.index.noMatch"
    static let filter = "dashboards.index.filter"
    static let newTable = "dashboards.index.newTable"
    static let newTableName = "dashboards.newTable.name"
    static let newTableCreate = "dashboards.newTable.create"
    static let askAgent = "dashboards.askAgent"
    static let dashboard = "dashboards.dashboard"
    static let dashboardFailed = "dashboards.dashboard.failed"
    static let dashboardGone = "dashboards.dashboard.gone"
    static let dashboardEmpty = "dashboards.dashboard.empty"
    static let rangeChip = "dashboards.range"
    static let rangeSheet = "dashboards.range.sheet"
    static let rangeReset = "dashboards.range.reset"
    static let filtersReset = "dashboards.filters.reset"
    static let filterSheet = "dashboards.filter.sheet"
    static let filterSearch = "dashboards.filter.search"
    static let more = "dashboards.more"
    static let editOnWeb = "dashboards.editOnWeb"
    static let share = "dashboards.share"
    static let pdf = "dashboards.pdf"
    static let duplicate = "dashboards.duplicate"
    static let history = "dashboards.history"
    static let sendRegularly = "dashboards.sendRegularly"
    static let refreshAll = "dashboards.refreshAll"
    static let delete = "dashboards.delete"
    static let notice = "dashboards.notice"
    static let drill = "dashboards.drill"
    static let drillNext = "dashboards.drill.next"
    static let drillPrevious = "dashboards.drill.previous"
    static let versions = "dashboards.versions"
    static let table = "dashboards.table"
    static let tableFailed = "dashboards.table.failed"
    static let tableGone = "dashboards.table.gone"
    static let tableEmpty = "dashboards.table.empty"
    static let tableSearch = "dashboards.table.search"
    static let tableNext = "dashboards.table.next"
    static let tablePrevious = "dashboards.table.previous"
    static let tableAdd = "dashboards.table.add"
    static let tableViewOnly = "dashboards.table.viewOnly"
    static let tableTabs = "dashboards.table.tabs"
    static let cellEditor = "dashboards.cell.editor"
    static let cellInput = "dashboards.cell.input"
    static let cellSave = "dashboards.cell.save"
    static let cellClear = "dashboards.cell.clear"
    static let rowDelete = "dashboards.row.delete"
    static let rowHistory = "dashboards.row.history"
    static let tableName = "dashboards.table.settings.name"
    static let tableApproval = "dashboards.table.settings.approval"
    static let tableShare = "dashboards.table.settings.share"
    static let tableDelete = "dashboards.table.settings.delete"

    static func dashboard(_ id: String) -> String { "dashboards.row.\(id)" }
    static func table(_ id: String) -> String { "dashboards.tableRow.\(id)" }
    static func block(_ id: String) -> String { "dashboards.block.\(id)" }
    static func blockFailure(_ id: String) -> String { "dashboards.block.\(id).failure" }
    static func blockMenu(_ id: String) -> String { "dashboards.block.\(id).menu" }
    static func filter(_ id: String) -> String { "dashboards.filter.\(id)" }
    static func filterOption(_ v: String) -> String { "dashboards.filter.option.\(v)" }
    static func preset(_ wire: String) -> String { "dashboards.range.preset.\(wire)" }
    static func compare(_ wire: String) -> String { "dashboards.range.compare.\(wire)" }
    static func cell(_ rowId: String, _ key: String) -> String { "dashboards.cell.\(rowId).\(key)" }
    static func row(_ rowId: String) -> String { "dashboards.gridRow.\(rowId)" }
    static func rowMenu(_ rowId: String) -> String { "dashboards.rowMenu.\(rowId)" }
    static func change(_ id: String) -> String { "dashboards.change.\(id)" }
    static func undo(_ id: String) -> String { "dashboards.change.\(id).undo" }
    static func drillRow(_ i: Int) -> String { "dashboards.drill.row.\(i)" }
    static func version(_ v: Int64) -> String { "dashboards.version.\(v)" }
}

/// One-line messages of the dashboards screens.
enum DashNotice: Equatable {
    case offline, failed, duplicateFailed, exportFailed, deleteFailed, rateLimited, undone
    case undoRefused(String?)
    case undoFailed, settingsConflict, saveFailed

    var text: String {
        switch self {
        case .offline: DT.text("native.dashboards.offlineWrite")
        case .failed: DT.text("kernel.dashboards.tables.createFailed")
        case .duplicateFailed: DT.text("kernel.dashboards.duplicateFailed")
        case .exportFailed: DT.text("kernel.dashboards.exportFailed")
        case .deleteFailed: DT.text("native.dashboards.deleteFailed")
        case .rateLimited: DT.text("kernel.dashboards.blockRateLimited")
        case .undone: DT.text("native.dashboards.undone")
        case .undoRefused(let name):
            name.map { DT.format("kernel.dashboards.tables.undoChangedSince", $0) } ?? DT.text("kernel.dashboards.tables.undoChangedSinceAnon")
        case .undoFailed: DT.text("kernel.dashboards.tables.undoFailed")
        case .settingsConflict: DT.text("kernel.dashboards.tables.settingsConflict")
        case .saveFailed: DT.text("kernel.dashboards.tables.saveFailed")
        }
    }
}

/// How dashboard values read on iOS: the core decides what a value is, this draws it with the
/// locale's formatters (numbers grouped with at most 2 fraction digits, money in its code,
/// a fraction as a percentage, a day in the medium style). The zone reads an instant.
enum DashFormat {
    static func value(_ v: ValueText, locale: Locale = .current, zone: TimeZone = .current) -> String {
        switch onEnum(of: v) {
        case .empty: return ""
        case .text(let t): return t.text
        case .number(let n): return number(n.value, locale: locale)
        case .money(let m):
            guard Locale.Currency(m.code).identifier.count == 3, Locale.commonISOCurrencyCodes.contains(m.code) else {
                return number(m.value, locale: locale)
            }
            return m.value.formatted(.currency(code: m.code).locale(locale))
        case .percent(let p): return p.fraction.formatted(.percent.precision(.fractionLength(0...1)).locale(locale))
        case .day(let d): return day(d.date, locale: locale)
        case .instant(let i):
            guard let date = instant(i.iso) else { return i.iso }
            var style = Date.FormatStyle(date: .abbreviated, time: .shortened).locale(locale)
            style.timeZone = zone
            return date.formatted(style)
        case .month(let m):
            guard let date = utcDate(Int(m.year), Int(m.month), 1) else { return "\(m.year)-\(m.month)" }
            var style = Date.FormatStyle().month(.abbreviated).year().locale(locale)
            style.timeZone = .gmt
            return date.formatted(style)
        case .quarter(let q):
            return DashboardFormat.shared.quarterLabel(year: q.year, quarter: q.quarter, language: locale.language.languageCode?.identifier ?? "en")
        }
    }

    static func number(_ n: Double, locale: Locale = .current) -> String {
        n.formatted(.number.precision(.fractionLength(0...2)).locale(locale))
    }

    static func day(_ d: CivilDate_, locale: Locale = .current) -> String {
        guard let date = utcDate(Int(d.y), Int(d.m), Int(d.d)) else { return d.description() }
        var style = Date.FormatStyle(date: .abbreviated, time: .omitted).locale(locale)
        style.timeZone = .gmt
        return date.formatted(style)
    }

    /// A short axis label: a day without its year.
    static func axis(_ label: String, locale: Locale = .current) -> String {
        let v = DashboardFormat.shared.axisLabel(value: label)
        if case .day(let d) = onEnum(of: v), let date = utcDate(Int(d.date.y), Int(d.date.m), Int(d.date.d)) {
            var style = Date.FormatStyle().day().month(.abbreviated).locale(locale)
            style.timeZone = .gmt
            return date.formatted(style)
        }
        return value(v, locale: locale)
    }

    /// "1 – 11 Nov 2026" in the locale's medium form.
    static func window(_ w: DayWindow, locale: Locale = .current) -> String {
        guard let a = CivilDate_.companion.parse(s: w.from), let b = CivilDate_.companion.parse(s: w.to) else { return "\(w.from)..\(w.to)" }
        return a == b ? day(a, locale: locale) : "\(day(a, locale: locale)) – \(day(b, locale: locale))"
    }

    static func preset(_ p: TimePreset) -> String { DT.text(p.labelKey) }
    static func compare(_ c: CompareMode) -> String { DT.text(c.labelKey) }

    /// The range chip: "Last 7 days · vs Previous period" (a custom range by its days).
    static func range(_ choice: RangeChoice, locale: Locale = .current) -> String {
        let tr = choice.timeRange
        let range: String
        if tr.preset == .custom, let from = tr.from, let to = tr.to {
            range = window(DayWindow(from: from, to: to), locale: locale)
        } else {
            range = preset(tr.preset)
        }
        return choice.compare == CompareMode.none ? range : DT.format("kernel.dashboards.rangeVs", range, compare(choice.compare))
    }

    /// "4 min ago" from an ISO instant (nil when unreadable).
    static func ago(_ iso: String?, now: Date = Date(), locale: Locale = .current) -> String? {
        guard let iso, let at = instant(iso) else { return nil }
        return at.formatted(.relative(presentation: .named, unitsStyle: .abbreviated).locale(locale))
    }

    static func instant(_ iso: String) -> Date? {
        let s = iso.replacingOccurrences(of: " ", with: "T")
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }

    private static func utcDate(_ y: Int, _ m: Int, _ d: Int) -> Date? {
        var c = DateComponents()
        c.year = y; c.month = m; c.day = d; c.hour = 12
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .gmt
        return cal.date(from: c)
    }

    /// A table cell as text ([person] resolves a member).
    static func cell(_ d: CellDisplay, person: (String) -> String?, locale: Locale = .current) -> String {
        switch onEnum(of: d) {
        case .empty: return ""
        case .value(let v): return value(v.text, locale: locale)
        case .check(let c): return DT.text(c.checked ? "kernel.dashboards.tables.yes" : "kernel.dashboards.tables.no")
        case .choices(let c): return c.values.joined(separator: ", ")
        case .person(let p): return person(p.userId) ?? DT.text("kernel.dashboards.tables.unknownPerson")
        case .link(let l):
            if l.missing { return DT.text("kernel.dashboards.tables.rowLinkMissing") }
            return l.label ?? DT.text("kernel.dashboards.tables.linkedRecord")
        case .months(let m):
            return m.values.map { pair -> String in
                let key = (pair.first as String?) ?? ""
                let n = (pair.second as? KotlinDouble)?.doubleValue ?? 0
                let parts = key.split(separator: "-")
                let label: String
                if parts.count == 2, let y = Int32(parts[0]), let mo = Int32(parts[1]) {
                    label = value(ValueTextMonth(year: y, month: mo), locale: locale)
                } else {
                    label = key
                }
                return "\(label): \(number(n, locale: locale))"
            }.joined(separator: ", ")
        }
    }

    static func failure(_ f: BlockFailure) -> String { DT.text(f.textKey) }

    static func rowCount(_ n: Int64) -> String {
        n == 1 ? DT.text("kernel.dashboards.tables.rowCountOne") : DT.format("kernel.dashboards.tables.rowCount", String(n))
    }
}

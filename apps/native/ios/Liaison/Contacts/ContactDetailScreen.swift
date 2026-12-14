// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// One contact (charter `app-tab:contacts:contact-detail`).
struct ContactDetailScreen: View {
    let app: AppModel
    let contactId: String
    @State private var model: ContactDetailModel?

    var body: some View {
        Group {
            if let model {
                ContactDetailBody(app: app, model: model)
            } else {
                ProgressView().accessibilityIdentifier("contact-loading")
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard model == nil, let client = app.client else { return }
            let made = ContactDetailModel(client: client.contacts, id: contactId)
            model = made
            await made.start()
        }
        .onDisappear { model?.stop() }
    }
}

private struct ContactDetailBody: View {
    let app: AppModel
    @Bindable var model: ContactDetailModel
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    @State private var verifying: ContactAddress?
    @State private var confirmDelete = false
    @State private var sharing = false
    @State private var shareModel: ShareSheetModel?

    var body: some View {
        content
            .toolbar { toolbar }
            .toast($model.toast)
            .shareSheet(isPresented: $sharing) {
                if let shareModel, let contact = model.contact {
                    ShareSheetView(
                        title: String(format: String(localized: "contacts.sharing.title"), contact.row.displayName), model: shareModel,
                        offline: app.isOffline, selfId: app.meId, copyLink: nil
                    ) {
                        sharing = false
                        Task { await model.load() }
                    }
                }
            }
            .sheet(isPresented: $editing) {
                if let contact = model.contact {
                    ContactEditSheet(contact: contact) { name, phone, company in
                        await model.save(name: name, phone: phone, company: company)
                    }
                    .presentationDetents([.large])
                }
            }
            .sheet(item: $verifying) { address in
                VerifyAddressSheet(address: address) { source, note in await model.verify(address, source: source, note: note) }
                    .presentationDetents([.large])
            }
            .confirmationDialog("contacts.deleteThisContactPermanently", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("contacts.deleteContact", role: .destructive) { Task { await model.delete() } }
                    .accessibilityIdentifier("contact-delete-confirm")
                Button("contacts.cancel", role: .cancel) {}
            }
            .onChange(of: model.gone) { _, gone in if gone { dismiss() } }
    }

    @ViewBuilder
    private var content: some View {
        if let contact = model.contact {
            List {
                header(contact)
                identity(contact)
                addresses
                followUps(contact)
                AddOnSlotCards(slot: "contact_detail", entityId: contact.id)
                if !model.groups.isEmpty {
                    Section("contacts.groups.title") {
                        ForEach(model.groups) { group in
                            Text(String(format: String(localized: "contacts.groups.inGroup"), group.name))
                                .accessibilityIdentifier("contact-group-\(group.id)")
                        }
                    }
                }
                Section {
                    Button {
                        Task {
                            if let thread = await model.openDiscussion() {
                                app.push(.thread(id: thread, replyRootId: nil, focusMessageId: nil))
                            }
                        }
                    } label: {
                        Label("contacts.discussion", systemImage: "bubble.left.and.bubble.right")
                    }
                    .accessibilityIdentifier("contact-discussion")
                } footer: {
                    Text(String(format: String(localized: "contacts.discussionPlaceholder"), contact.name ?? contact.email ?? ""))
                }
                ActivitySection(
                    items: model.activity, failed: model.activityFailed, unavailable: model.activityUnavailable,
                    hasOlder: model.activityNext != nil, emptyKey: "contacts.activity.emptyContact", idPrefix: "contact",
                    footer: contact.company.map { String(format: String(localized: "contacts.activity.onlyThisPerson"), contact.name ?? "", $0) },
                    open: { app.openDetail($0) },
                    retry: { Task { await model.loadActivity() } },
                    older: { Task { await model.loadOlderActivity() } })
            }
            .listStyle(.insetGrouped)
            .refreshable { await model.load() }
            .navigationTitle(contact.name ?? contact.email ?? String(localized: "contacts.unnamedContact"))
            .addOnSlot("contact_detail")
            .accessibilityIdentifier("contact-detail")
        } else if model.notFound {
            EmptyState(title: "contacts.contactNotFound", systemImage: "person.crop.circle.badge.questionmark", id: "contact-not-found")
        } else if let failure = model.failure {
            if failure == .offline {
                EmptyState(title: "native.contacts.offlineTitle", systemImage: "icloud.slash", message: "native.contacts.offlineMessage", id: "contact-offline")
            } else {
                ErrorState(title: "native.contacts.loadFailed", id: "contact-error") { Task { await model.load() } }
            }
        } else {
            ProgressView().accessibilityIdentifier("contact-loading")
        }
    }

    private func header(_ contact: ContactDetail) -> some View {
        Section {
            HStack(spacing: 14) {
                Avatar(name: contact.name ?? contact.email ?? "?", seed: contact.id, baseSize: 52)
                VStack(alignment: .leading, spacing: 4) {
                    Text(contact.name ?? contact.email ?? String(localized: "contacts.unnamedContact"))
                        .font(.title3.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    if let created = contact.createdAt {
                        Text(Self.addedLine(created: created, updated: contact.updatedAt))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Text(Self.visibilityKey(contact.visibility))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("contact-visibility")
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("contact-header")
        }
    }

    static func addedLine(created: Date, updated: Date?) -> String {
        let added = String(format: String(localized: "contacts.addedWhen"), created.formatted(date: .abbreviated, time: .omitted))
        guard let updated, updated.timeIntervalSince(created) > 60 else { return added }
        let edited = String(format: String(localized: "contacts.editedWhen"), updated.formatted(.relative(presentation: .named)))
        return "\(added) · \(edited)"
    }

    static func visibilityKey(_ v: ContactVisibility) -> LocalizedStringKey {
        switch v {
        case .organisation: "contacts.sharing.visibility.organisationHint"
        case .private: "contacts.sharing.visibility.privateHint"
        case .shared: "contacts.sharing.visibility.sharedHint"
        }
    }

    private func identity(_ contact: ContactDetail) -> some View {
        Section("contacts.eyebrowIdentity") {
            field("contacts.fieldName", contact.name, placeholder: "contacts.addAName", id: "name")
            field("contacts.fieldEmail", contact.email, placeholder: nil, id: "email")
            field("contacts.fieldPhone", contact.phone, placeholder: "contacts.addAPhone", id: "phone")
            if let companyId = contact.companyId, let company = contact.company {
                NavigationLink(value: AppDestination.company(id: companyId)) {
                    LabeledContent("contacts.fieldCompany", value: company)
                }
                .accessibilityIdentifier("contact-field-company")
            } else {
                field("contacts.fieldCompany", contact.company, placeholder: "contacts.addACompany", id: "company")
            }
        }
    }

    private func field(_ label: LocalizedStringKey, _ value: String?, placeholder: LocalizedStringKey?, id: String) -> some View {
        Button {
            if placeholder != nil { editing = true }
        } label: {
            LabeledContent(label) {
                if let value, !value.isEmpty {
                    Text(value).textSelection(.enabled)
                } else if let placeholder {
                    Text(placeholder).foregroundStyle(.secondary)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("contact-field-\(id)")
    }

    @ViewBuilder
    private var addresses: some View {
        if let list = model.addresses {
            Section {
                if list.rows.isEmpty {
                    Text("contacts.addresses.empty").foregroundStyle(.secondary)
                }
                ForEach(list.rows) { address in
                    AddressRow(address: address)
                        .swipeActions(edge: .trailing) {
                            if list.canEdit {
                                Button("contacts.addresses.archive", role: .destructive) { Task { await model.archive(address) } }
                                    .accessibilityIdentifier("address-\(address.id)-archive")
                            }
                        }
                        .contextMenu {
                            if list.canEdit {
                                Button("contacts.addresses.verify", systemImage: "checkmark.seal") { verifying = address }
                                if address.status == .stale {
                                    Button("contacts.addresses.markCurrent", systemImage: "arrow.uturn.backward") { Task { await model.setStale(address, stale: false) } }
                                } else {
                                    Button("contacts.addresses.markStale", systemImage: "clock.badge.exclamationmark") { Task { await model.setStale(address, stale: true) } }
                                }
                                Button("contacts.addresses.archive", systemImage: "archivebox", role: .destructive) { Task { await model.archive(address) } }
                            }
                        }
                    if list.canEdit {
                        HStack {
                            Button("contacts.addresses.verify") { verifying = address }
                                .accessibilityIdentifier("address-\(address.id)-verify")
                            Spacer()
                            Button(address.status == .stale ? "contacts.addresses.markCurrent" : "contacts.addresses.markStale") {
                                Task { await model.setStale(address, stale: address.status != .stale) }
                            }
                            .accessibilityIdentifier("address-\(address.id)-stale")
                        }
                        .buttonStyle(.borderless)
                        .font(.subheadline)
                    }
                }
            } header: {
                Text("contacts.addresses.eyebrow")
            } footer: {
                if !list.canEdit {
                    Text("contacts.addresses.readOnly").accessibilityIdentifier("addresses-read-only")
                }
            }
        }
    }

    private func followUps(_ contact: ContactDetail) -> some View {
        Section("contacts.followUps.label") {
            Group {
                switch contact.followUps {
                case .allowed(let basis):
                    Text(String(format: String(localized: "contacts.followUps.allowed"), Self.basisText(basis)))
                case .none: Text("contacts.followUps.noBasis")
                case .optedOut: Text("contacts.followUps.optedOut")
                case .unknown: Text("contacts.followUps.unknown")
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("contact-follow-ups")
        }
    }

    static func basisText(_ basis: String) -> String {
        switch basis {
        case "consent": String(localized: "contacts.followUps.basis.consent")
        case "customer": String(localized: "contacts.followUps.basis.customer")
        case "professional_interest": String(localized: "contacts.followUps.basis.professional_interest")
        case "generic_address": String(localized: "contacts.followUps.basis.generic_address")
        default: String(localized: "contacts.followUps.basis.customer")
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if let contact = model.contact {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("native.contacts.edit", systemImage: "pencil") { editing = true }
                        .accessibilityIdentifier("contact-edit")
                    if !model.allGroups.isEmpty {
                        Menu("contacts.groups.addToGroup", systemImage: "person.3") {
                            ForEach(model.allGroups) { group in
                                // The contact's groups show ticked; a tick takes it out (web AddToGroupMenu).
                                if model.isMember(group) {
                                    Button(group.name, systemImage: "checkmark") { Task { await model.toggleGroup(group) } }
                                        .accessibilityLabel(Text(String(format: String(localized: "contacts.groups.removeFrom"), group.name)))
                                        .accessibilityIdentifier("contact-group-toggle-\(group.id)")
                                } else {
                                    Button(group.name) { Task { await model.toggleGroup(group) } }
                                        .accessibilityIdentifier("contact-group-toggle-\(group.id)")
                                }
                            }
                        }
                    }
                    Button("contacts.sharing.share", systemImage: "person.2") {
                        if let client = app.client {
                            shareModel = ShareSheetModel(service: client.contacts.sharing, resource: .contact, id: contact.id)
                            sharing = true
                        }
                    }
                    .accessibilityIdentifier("contact-share")
                    NavigationLink(value: AppDestination.mergeContact(id: contact.id)) {
                        Label("contacts.mergeWith", systemImage: "arrow.triangle.merge")
                    }
                    .accessibilityIdentifier("contact-merge")
                    if contact.email != nil {
                        if model.trust != nil {
                            Button("contacts.trusted.untrust", systemImage: "checkmark.shield") { Task { await model.removeTrust() } }
                                .accessibilityIdentifier("contact-untrust")
                        } else {
                            Button("contacts.trusted.trust", systemImage: "checkmark.shield") { Task { await model.trust(kind: "address") } }
                                .accessibilityIdentifier("contact-trust")
                            if let domain = model.emailDomain {
                                Button(String(format: String(localized: "contacts.trusted.trustDomain"), domain), systemImage: "building.2") {
                                    Task { await model.trust(kind: "domain") }
                                }
                                .accessibilityIdentifier("contact-trust-domain")
                            }
                        }
                    }
                    Button("contacts.deleteContact", systemImage: "trash", role: .destructive) { confirmDelete = true }
                        .accessibilityIdentifier("contact-delete")
                } label: {
                    Label("contacts.moreActions", systemImage: "ellipsis.circle")
                }
                .disabled(model.busy)
                .accessibilityIdentifier("contact-more")
            }
        }
    }
}

/// One address with its verification line.
struct AddressRow: View {
    let address: ContactAddress

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(Self.roleKey(address.role)).font(.subheadline.weight(.semibold))
                if let label = address.label { Text(label).font(.subheadline).foregroundStyle(.secondary) }
            }
            ForEach(Array(address.lines.enumerated()), id: \.offset) { _, line in
                Text(line).fixedSize(horizontal: false, vertical: true)
            }
            Text(Self.statusText(address.status))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("address-\(address.id)-status")
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("address-\(address.id)")
    }

    static func roleKey(_ role: String) -> LocalizedStringKey {
        switch role {
        case "billing": "contacts.addresses.role.billing"
        case "delivery": "contacts.addresses.role.delivery"
        default: "contacts.addresses.role.other"
        }
    }

    static func statusText(_ status: AddressStatus) -> String {
        switch status {
        case .stale: return String(localized: "contacts.addresses.stale")
        case .notVerified: return String(localized: "contacts.addresses.notVerified")
        case .verified(let at, let by, let source):
            let date = at?.formatted(date: .abbreviated, time: .omitted) ?? ""
            let who = by ?? String(localized: "contacts.addresses.someone")
            return String(format: String(localized: "contacts.addresses.verified"), date, who, sourceText(source))
        }
    }

    static func sourceText(_ source: String?) -> String {
        switch source {
        case "purchase_order": String(localized: "contacts.addresses.source.purchase_order")
        case "email": String(localized: "contacts.addresses.source.email")
        case "phone_call": String(localized: "contacts.addresses.source.phone_call")
        default: String(localized: "contacts.addresses.source.other")
        }
    }
}

/// Edit the contact's identity: a full-height sheet (never a popup), one save at a time.
struct ContactEditSheet: View {
    let contact: ContactDetail
    let save: (String?, String?, String?) async -> Bool
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var phone = ""
    @State private var company = ""
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                TextField("contacts.fieldLabel.name", text: $name).textContentType(.name).accessibilityIdentifier("edit-name")
                TextField("contacts.fieldLabel.phone", text: $phone).textContentType(.telephoneNumber).keyboardType(.phonePad)
                    .accessibilityIdentifier("edit-phone")
                TextField("contacts.fieldLabel.company", text: $company).accessibilityIdentifier("edit-company")
            }
            .navigationTitle(contact.name ?? contact.email ?? String(localized: "contacts.unnamedContact"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("contacts.cancel") { dismiss() }.accessibilityIdentifier("edit-cancel") }
                ToolbarItem(placement: .confirmationAction) {
                    Button("contacts.save") {
                        saving = true
                        Task {
                            let ok = await save(
                                changed(name, contact.name), changed(phone, contact.phone), changed(company, contact.company))
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("edit-save")
                }
            }
            .onAppear {
                name = contact.name ?? ""
                phone = contact.phone ?? ""
                company = contact.company ?? ""
            }
        }
    }

    /// Only what changed is sent (nil: leave it).
    private func changed(_ value: String, _ old: String?) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed == (old ?? "") ? nil : trimmed
    }
}

/// Record how an address was checked (source + note), then "Mark verified".
struct VerifyAddressSheet: View {
    let address: ContactAddress
    let verify: (String, String?) async -> Bool
    @Environment(\.dismiss) private var dismiss
    @State private var source = "email"
    @State private var note = ""
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Section { AddressRow(address: address) }
                Section {
                    Picker("contacts.addresses.field.source", selection: $source) {
                        Text("contacts.addresses.sourceOption.purchase_order").tag("purchase_order")
                        Text("contacts.addresses.sourceOption.email").tag("email")
                        Text("contacts.addresses.sourceOption.phone_call").tag("phone_call")
                        Text("contacts.addresses.sourceOption.other").tag("other")
                    }
                    .accessibilityIdentifier("verify-source")
                    TextField("contacts.addresses.field.note", text: $note, axis: .vertical).accessibilityIdentifier("verify-note")
                } footer: {
                    Text("contacts.addresses.verifyHint")
                }
            }
            .navigationTitle("contacts.addresses.verify")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("contacts.addresses.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("contacts.addresses.verifySubmit") {
                        saving = true
                        Task {
                            let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
                            let ok = await verify(source, trimmed.isEmpty ? nil : trimmed)
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("verify-submit")
                }
            }
        }
    }
}

/// A contact's or company's timeline: Today / Earlier this month / older, unavailable
/// sources named, "Show older activity" until the server has no more.
struct ActivitySection: View {
    let items: [ActivityItem]
    let failed: Bool
    let unavailable: [String]
    let hasOlder: Bool
    let emptyKey: LocalizedStringKey
    let idPrefix: String
    var footer: String?
    let open: (ActivityHref) -> Void
    let retry: () -> Void
    let older: () -> Void

    var body: some View {
        Section {
            if failed {
                HStack {
                    Text("contacts.activity.error")
                    Spacer()
                    Button("contacts.activity.retry", action: retry).accessibilityIdentifier("\(idPrefix)-activity-retry")
                }
            } else if items.isEmpty {
                Text(emptyKey).foregroundStyle(.secondary).accessibilityIdentifier("\(idPrefix)-activity-empty")
            }
            ForEach(unavailable, id: \.self) { source in
                Text(String(format: String(localized: "contacts.activity.unavailable"), source))
                    .font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(items) { item in
                let row = VStack(alignment: .leading, spacing: 2) {
                    Text(item.title).fixedSize(horizontal: false, vertical: true)
                    Text([Self.sourceName(item.source), item.who, item.at?.formatted(.relative(presentation: .named))]
                        .compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("\(idPrefix)-activity-\(item.id)")
                if let href = item.href {
                    Button { open(href) } label: { row }.buttonStyle(.plain)
                } else {
                    row
                }
            }
            if hasOlder {
                Button("contacts.activity.showOlder", action: older).accessibilityIdentifier("\(idPrefix)-activity-older")
            }
        } header: {
            Text("contacts.eyebrowActivity")
        } footer: {
            if let footer { Text(footer) }
        }
    }

    static func sourceName(_ source: String) -> String {
        switch source {
        case "mail": String(localized: "contacts.activity.sources.mail")
        case "tickets": String(localized: "contacts.activity.sources.tickets")
        case "invoicing": String(localized: "contacts.activity.sources.invoicing")
        case "calendar": String(localized: "contacts.activity.sources.calendar")
        case "projects": String(localized: "contacts.activity.sources.projects")
        default: String(localized: "contacts.activity.sources.company")
        }
    }
}

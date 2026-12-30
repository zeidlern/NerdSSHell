#if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
import Foundation
import Observation
import StoreKit

// A build has one catalog. Neither a launch argument nor a transaction can
// select another channel. Production binaries never contain the fixture IDs.
enum StoreChannel {
    case appStore
    #if NERD_APP_STORE
    static let current = StoreChannel.appStore
    #else
    case preview
    static let current = StoreChannel.preview
    #endif

    static let bundleID = "app.nerdsshell.ipad"

    private func allows(_ app: AppStore.Environment) -> Bool {
        switch self {
        case .appStore: return app == .production || app == .sandbox
        #if !NERD_APP_STORE
        case .preview: return app == .xcode
        #endif
        }
    }

    func accepts(app: AppStore.Environment, bundleID: String, runningBundleID: String?) -> Bool {
        allows(app) && bundleID == Self.bundleID && runningBundleID == Self.bundleID
    }

    func accepts(transaction: AppStore.Environment, for app: AppStore.Environment,
                 bundleID: String, type: Product.ProductType) -> Bool {
        allows(app) && transaction == app && bundleID == Self.bundleID && type == .nonConsumable
    }
}

enum StoreItem: String, CaseIterable {
    #if NERD_APP_STORE
    case trial = "app.nerdsshell.ipad.trial14"
    case full = "app.nerdsshell.ipad.full"
    #else
    case trial = "app.nerdsshell.ipad.preview.trial14"
    case full = "app.nerdsshell.ipad.preview.full"
    #endif

    static func verified(_ result: VerificationResult<Transaction>,
                         in environment: AppStore.Environment) -> Transaction? {
        guard case .verified(let transaction) = result,
              Bundle.main.bundleIdentifier == StoreChannel.bundleID,
              StoreChannel.current.accepts(transaction: transaction.environment, for: environment,
                                           bundleID: transaction.appBundleID, type: transaction.productType),
              StoreItem(rawValue: transaction.productID) != nil else { return nil }
        return transaction
    }
}

// Rebuild from StoreKit on every restore. In particular, a restore never supplies
// the start date for a trial, and a revoked trial is still a used trial.
struct StoreHistory {
    enum Purchase: Equatable {
        case missing, invalid, revoked, purchased(Date)

        init(_ verified: Transaction) {
            self = verified.revocationDate == nil ? .purchased(verified.originalPurchaseDate) : .revoked
        }

        static func latest(_ item: StoreItem, in environment: AppStore.Environment) async -> Self {
            guard let result = await Transaction.latest(for: item.rawValue) else { return .missing }
            guard let verified = StoreItem.verified(result, in: environment),
                  verified.productID == item.rawValue else { return .invalid }
            return Self(verified)
        }
    }

    enum Level: Equatable {
        case free, trial(until: Date), ended, full

        // Show the current partial day, hour or minute. The exact deadline
        // remains available in the offer and the accessibility label.
        func trialRemaining(at now: Date) -> String? {
            guard case .trial(let end) = self else { return nil }
            let seconds = end.timeIntervalSince(now)
            guard seconds > 0 else { return nil }
            if seconds >= 86_400 { return "\(Int(ceil(seconds / 86_400)))d" }
            if seconds >= 3_600 { return "\(Int(ceil(seconds / 3_600)))h" }
            if seconds < 60 { return "<1m" }
            return "\(Int(ceil(seconds / 60)))m"
        }

        var unlocked: Bool {
            switch self {
            case .free, .ended: false
            case .trial, .full: true
            }
        }
    }

    static let duration: TimeInterval = 14 * 24 * 60 * 60
    var trial: Purchase = .missing
    var full: Purchase = .missing

    static func read(in environment: AppStore.Environment) async -> Self {
        await Self(trial: .latest(.trial, in: environment), full: .latest(.full, in: environment))
    }

    func allows(_ item: StoreItem) -> Bool {
        guard !verificationFailed else { return false }
        if case .purchased = full { return false }
        return item == .full || trial == .missing
    }

    func level(at now: Date) -> Level {
        if case .purchased = full { return .full }
        switch trial {
        case .missing, .invalid: return .free
        case .revoked: return .ended
        case .purchased(let start):
            let end = start.addingTimeInterval(Self.duration)
            return start <= now && now < end ? .trial(until: end) : .ended
        }
    }

    var verificationFailed: Bool { trial == .invalid || full == .invalid }
}

@MainActor @Observable
final class StoreAccess {
    private var observedLevel = StoreHistory.Level.free
    private(set) var verificationFailed = false
    private var products: [StoreItem: Product] = [:]
    private(set) var busy = false
    private var environment: AppStore.Environment?
    var ready: Bool { environment != nil }
    private(set) var message: String?
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private var expiry: Task<Void, Never>?
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var refreshRequested = false

    #if !NERD_APP_STORE
    private let previewRequested: Bool

    init(previewRequested: Bool = ProcessInfo.processInfo.environment["NERD_STORE_PREVIEW"] == "1") {
        self.previewRequested = previewRequested
    }
    #endif

    deinit {
        listener?.cancel()
        expiry?.cancel()
    }

    var level: StoreHistory.Level {
        // Gate new actions immediately, even if the expiry task has not run
        // yet (for example on return from suspension).
        if case .trial(let end) = observedLevel {
            let remaining = end.timeIntervalSinceNow
            guard remaining > 0, remaining <= StoreHistory.duration else { return .ended }
        }
        return observedLevel
    }
    var unlocked: Bool { level.unlocked }
    var summary: String {
        switch level {
        case .free: "Free"
        case .trial(let date): "Trial ends \(date.formatted(date: .abbreviated, time: .shortened))"
        case .ended: "Free · Trial ended"
        case .full: "Pro · Full Unlock"
        }
    }

    var price: String? { products[.full]?.displayPrice }
    var canStartTrial: Bool { level == .free && !verificationFailed && products[.trial] != nil }

    private func reset() {
        environment = nil
        revision += 1
        products = [:]
        observedLevel = .free
        verificationFailed = false
        listener?.cancel()
        listener = nil
        expiry?.cancel()
        expiry = nil
    }

    private func verifyApp(expected: AppStore.Environment? = nil) async -> AppStore.Environment? {
        #if !NERD_APP_STORE
        guard previewRequested else {
            reset()
            message = "Run the simulator with the local NerdSSHell StoreKit configuration to preview Pro."
            return nil
        }
        #endif
        // shared reads the signed app transaction without explicitly prompting
        // for authentication. Only a deliberate restore may request a sync.
        let result = try? await AppTransaction.shared
        guard !Task.isCancelled else { return nil }
        guard case .verified(let app) = result,
              StoreChannel.current.accepts(app: app.environment, bundleID: app.bundleID,
                                           runningBundleID: Bundle.main.bundleIdentifier),
              expected == nil || expected == app.environment else {
            reset()
            message = "Couldn’t verify this app with the store. Try again."
            return nil
        }
        if environment != app.environment {
            reset()
            environment = app.environment
            listener = Task { [weak self, current = app.environment] in
                for await result in Transaction.updates {
                    guard !Task.isCancelled, let self, self.environment == current else { return }
                    await self.deliver(result, in: current)
                }
            }
        }
        return app.environment
    }

    // The scene may become active again while StoreKit's sheet is closing.
    // Coalesce overlapping foreground requests, never purchases or restores.
    private func endAction() {
        busy = false
        guard refreshRequested else { return }
        refreshRequested = false
        Task { [weak self] in await self?.start() }
    }

    func start() async {
        guard !busy else {
            refreshRequested = true
            return
        }
        busy = true
        defer { endAction() }
        guard let current = await verifyApp() else { return }
        if products.isEmpty { message = nil }
        await refresh(in: current)
        // Recover interrupted deliveries before looking up prices. A catalog
        // error must never remove an already verified non-consumable.
        for await result in Transaction.unfinished {
            guard !Task.isCancelled else { return }
            await deliver(result, in: current)
        }
        await loadProducts()
    }

    private func loadProducts() async {
        guard !Task.isCancelled else { return }
        guard AppStore.canMakePayments else {
            products = [:]
            message = "Purchases are disabled on this iPad."
            return
        }
        let available = try? await Product.products(for: StoreItem.allCases.map(\.rawValue))
        guard !Task.isCancelled else { return }
        guard let trial = available?.first(where: { $0.id == StoreItem.trial.rawValue }),
              let full = available?.first(where: { $0.id == StoreItem.full.rawValue }),
              trial.type == .nonConsumable, trial.price == 0,
              full.type == .nonConsumable, full.price > 0 else {
            products = [:]
            message = "The trial and unlock prices are unavailable. Try again."
            return
        }
        products = [.trial: trial, .full: full]
    }

    @discardableResult
    private func refresh(in current: AppStore.Environment) async -> StoreHistory? {
        revision += 1
        let request = revision
        let history = await StoreHistory.read(in: current)
        guard current == environment, request == revision, !Task.isCancelled else { return nil }
        observedLevel = history.level(at: .now)
        verificationFailed = history.verificationFailed
        expiry?.cancel()
        // Wake observers even when the workspace stays open across the deadline.
        if case .trial(let end) = observedLevel {
            expiry = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow))) }
                catch { return }
                guard let self, !Task.isCancelled else { return }
                if end <= .now {
                    self.observedLevel = .ended
                } else {
                    await self.refresh(in: current)
                }
            }
        }
        return history
    }

    // A notification can race a purchase or a newer revocation. Reconcile the
    // latest verified record before acknowledging delivery to StoreKit.
    private func deliver(_ result: VerificationResult<Transaction>, in current: AppStore.Environment,
                         expected: StoreItem? = nil) async {
        guard let transaction = StoreItem.verified(result, in: current),
              let item = StoreItem(rawValue: transaction.productID),
              expected == nil || expected == item else {
            // An unverified update cannot grant or revoke access itself. Read
            // the signed history again without finishing the suspect record.
            if case .unverified = result { await refresh(in: current) }
            if expected != nil { message = "Couldn’t verify this purchase." }
            return
        }
        guard let history = await refresh(in: current) else { return }
        let recorded = item == .trial ? history.trial : history.full
        guard recorded == StoreHistory.Purchase(transaction) else {
            message = "Purchase status changed. Try Restore Purchases."
            return
        }
        message = nil
        await transaction.finish()
    }

    func buy(_ item: StoreItem, purchase: (Product) async throws -> Product.PurchaseResult) async {
        guard let current = environment, !busy, let displayed = products[.full] else { return }
        busy = true
        defer { endAction() }
        guard await verifyApp(expected: current) != nil else { return }
        // Recheck both offers. Never proceed from a stale price or a trial
        // that now costs money, even if the product identifiers are unchanged.
        await loadProducts()
        guard let full = products[.full], let product = products[item], !Task.isCancelled else { return }
        guard displayed.price == full.price, displayed.displayPrice == full.displayPrice,
              displayed.priceFormatStyle.currencyCode == full.priceFormatStyle.currencyCode else {
            message = "The price changed. Review the new offer before continuing."
            return
        }
        guard let history = await refresh(in: current), history.allows(item) else { return }
        message = nil
        do {
            switch try await purchase(product) {
            case .success(let result):
                await deliver(result, in: current, expected: item)
            case .pending: message = "Awaiting approval. Access will update when the purchase is verified."
            case .userCancelled: break
            @unknown default: message = "Purchase status unknown. Try Restore Purchases."
            }
        } catch StoreKitError.userCancelled {
            return
        } catch {
            message = "Couldn’t complete this purchase. Try again."
        }
    }

    func restore() async {
        guard let current = environment, !busy else { return }
        busy = true
        defer { endAction() }
        guard await verifyApp(expected: current) != nil, !Task.isCancelled else { return }
        do {
            try await AppStore.sync()
            guard await verifyApp(expected: current) != nil,
                  await refresh(in: current) != nil else { return }
            message = unlocked ? "Purchases restored." : "No active Pro purchase found."
        } catch StoreKitError.userCancelled {
            return
        } catch {
            message = "Couldn’t restore purchases. Try again."
        }
    }
}
#endif

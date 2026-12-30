#if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
import StoreKit
import class SwiftUI.UIHostingController
import UIKit
#if !NERD_APP_STORE
import StoreKitTest
#endif
import XCTest
@testable import NerdSSHell

final class StoreTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_700_000_000)
    private let fourteenDays: TimeInterval = 1_209_600

    @MainActor
    func testInitializationDoesNotStartATrialOrAllowUnguardedActions() async {
        let store = StoreAccess()
        XCTAssertFalse(store.unlocked)
        XCTAssertNil(store.price)
        XCTAssertFalse(store.canStartTrial)
        for item in StoreItem.allCases {
            await store.buy(item) { _ in
                XCTFail("Purchase attempted without a verified local environment.")
                return .userCancelled
            }
        }
        await store.restore()
        XCTAssertEqual(store.level, .free)
        XCTAssertNil(store.message)
    }

    func testTrialAndRestoreUseOnlyTheOriginalStart() {
        XCTAssertEqual(StoreHistory().level(at: start), .free)
        let original = StoreHistory(trial: .purchased(start))
        let end = start.addingTimeInterval(fourteenDays)
        XCTAssertFalse(original.level(at: start.addingTimeInterval(-1)).unlocked)
        XCTAssertEqual(original.level(at: start), .trial(until: end))
        XCTAssertEqual(original.level(at: end.addingTimeInterval(-1)), .trial(until: end))
        let restored = StoreHistory(trial: .purchased(start))
        XCTAssertEqual(restored.level(at: end), .ended)
        XCTAssertFalse(restored.level(at: end.addingTimeInterval(1)).unlocked)
    }

    func testCountdownOnlyShowsRemainingTimeBeforeVerifiedTrialExpiry() {
        let end = start.addingTimeInterval(fourteenDays)
        let trial = StoreHistory.Level.trial(until: end)
        for (seconds, expected): (TimeInterval, String) in [
            (fourteenDays, "14d"), (fourteenDays - 1, "14d"), (86_400, "1d"),
            (86_399, "24h"), (3_600, "1h"), (3_599, "60m"), (60, "1m"), (0.1, "<1m")
        ] {
            XCTAssertEqual(trial.trialRemaining(at: end.addingTimeInterval(-seconds)), expected)
        }
        XCTAssertNil(trial.trialRemaining(at: end))
        XCTAssertNil(trial.trialRemaining(at: end.addingTimeInterval(1)))
        for level in [StoreHistory.Level.free, .ended, .full] {
            XCTAssertNil(level.trialRemaining(at: start))
        }
    }

    func testFullUnlockPersistsUntilRevokedAndDoesNotResetTrial() {
        var restored = StoreHistory(trial: .purchased(start), full: .purchased(start))
        XCTAssertEqual(restored.level(at: .distantFuture), .full)
        restored.full = .revoked
        XCTAssertEqual(restored.level(at: start), .trial(until: start.addingTimeInterval(fourteenDays)))
        XCTAssertEqual(restored.level(at: start.addingTimeInterval(fourteenDays)), .ended)
        restored.trial = .revoked
        XCTAssertEqual(restored.level(at: start), .ended)
    }

    func testInvalidTransactionsCannotGrantAccess() {
        let invalid = StoreHistory(trial: .invalid, full: .invalid)
        XCTAssertTrue(invalid.verificationFailed)
        XCTAssertFalse(invalid.level(at: start).unlocked)
        XCTAssertEqual(StoreHistory(trial: .invalid, full: .purchased(start)).level(at: start), .full)
    }

    func testCompiledCatalogRejectsOtherChannelIDs() {
        #if NERD_APP_STORE
        XCTAssertEqual(StoreChannel.current, .appStore)
        XCTAssertEqual(StoreItem.trial.rawValue, "app.nerdsshell.ipad.trial14")
        XCTAssertEqual(StoreItem.full.rawValue, "app.nerdsshell.ipad.full")
        XCTAssertNil(StoreItem(rawValue: "app.nerdsshell.ipad.preview.full"))
        XCTAssertNil(StoreItem(rawValue: "app.nerdsshell.ipad.preview.trial14"))
        #else
        XCTAssertEqual(StoreChannel.current, .preview)
        XCTAssertEqual(StoreItem.trial.rawValue, "app.nerdsshell.ipad.preview.trial14")
        XCTAssertEqual(StoreItem.full.rawValue, "app.nerdsshell.ipad.preview.full")
        XCTAssertNil(StoreItem(rawValue: "app.nerdsshell.ipad.full"))
        XCTAssertNil(StoreItem(rawValue: "app.nerdsshell.ipad.trial14"))
        #endif
    }

    func testAppStoreRequiresVerifiedEnvironmentAndApprovedBundle() {
        let policy = StoreChannel.appStore
        let bundle = "app.nerdsshell.ipad"
        let unknown = AppStore.Environment(rawValue: "unrecognized")
        for app in [AppStore.Environment.production, .sandbox, .xcode, unknown] {
            let accepted = app == .production || app == .sandbox
            XCTAssertEqual(policy.accepts(app: app, bundleID: bundle, runningBundleID: bundle), accepted)
            XCTAssertFalse(policy.accepts(app: app, bundleID: bundle + ".tests", runningBundleID: bundle))
            XCTAssertFalse(policy.accepts(app: app, bundleID: bundle, runningBundleID: nil))
            XCTAssertFalse(policy.accepts(app: app, bundleID: bundle, runningBundleID: bundle + ".copy"))
            for transaction in [AppStore.Environment.production, .sandbox, .xcode, unknown] {
                XCTAssertEqual(policy.accepts(transaction: transaction, for: app,
                                              bundleID: bundle, type: .nonConsumable),
                               accepted && transaction == app)
            }
            XCTAssertFalse(policy.accepts(transaction: app, for: app, bundleID: bundle, type: .autoRenewable))
            XCTAssertFalse(policy.accepts(transaction: app, for: app, bundleID: bundle, type: .consumable))
            XCTAssertFalse(policy.accepts(transaction: app, for: app, bundleID: "other", type: .nonConsumable))
        }
    }

    func testOnlyUnusedTrialAndUnownedUnlockCanBePurchased() {
        XCTAssertTrue(StoreHistory().allows(.trial))
        XCTAssertTrue(StoreHistory().allows(.full))
        for trial in [StoreHistory.Purchase.purchased(start), .revoked] {
            let used = StoreHistory(trial: trial, full: .revoked)
            XCTAssertFalse(used.allows(.trial))
            XCTAssertTrue(used.allows(.full))
        }
        for unavailable in [StoreHistory(trial: .invalid), StoreHistory(full: .invalid),
                            StoreHistory(full: .purchased(start))] {
            XCTAssertFalse(unavailable.allows(.trial))
            XCTAssertFalse(unavailable.allows(.full))
        }
    }

    @MainActor
    func testFreeTierAcrossWindowsAndNotesRecovery() throws {
        let library = SecureLibrary(service: "app.nerdsshell.ipad.test.\(UUID().uuidString)")
        let workspace = Workspace(library: library)
        let connection = try Connection(name: "One", host: "localhost", port: 22, username: "dev")
        let owner = UUID()
        library.register(owner, connection: connection)
        defer { library.release(owner) }
        workspace.newSession()
        guard case .offer = workspace.sheet else { return XCTFail("Second scene bypassed the trial offer.") }
        workspace.sheet = nil
        workspace.present(.notes)
        guard case .offer = workspace.sheet else { return XCTFail("Empty scratchpad must require Pro.") }
        workspace.scratchpad = "Keep my work"
        workspace.present(.notes)
        guard case .notes = workspace.sheet else { return XCTFail("Existing notes must remain accessible.") }
        library.release(owner)
        workspace.newSession()
        guard case .editor = workspace.sheet else { return XCTFail("One session must remain available.") }
    }

    @MainActor
    func testLockedScratchpadKeepsLongNotesScrollableAndSelectable() async throws {
        let workspace = Workspace(library: SecureLibrary(service: "app.nerdsshell.ipad.test.\(UUID().uuidString)"))
        let marker = "FINAL-LINE"
        let original = String(repeating: "café\t文 🌎\r\n", count: 512) + marker
        workspace.scratchpad = original
        workspace.present(.notes)
        guard case .notes = workspace.sheet else { return XCTFail("Existing notes must remain accessible") }
        XCTAssertFalse(workspace.unlocked)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: Scratchpad(workspace: workspace))
        window.rootViewController = host
        window.isHidden = false
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        func reader(in view: UIView) -> UITextView? {
            if view.accessibilityIdentifier == "scratchpad.reader" { return view as? UITextView }
            for child in view.subviews {
                if let found = reader(in: child) { return found }
            }
            return nil
        }

        let deadline = ContinuousClock.now + .seconds(2)
        while reader(in: host.view)?.bounds.isEmpty != false && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        let text = try XCTUnwrap(reader(in: host.view))
        XCTAssertFalse(text.isEditable)
        XCTAssertTrue(text.isSelectable)
        XCTAssertTrue(text.isScrollEnabled)
        XCTAssertTrue(text.text.utf8.elementsEqual(original.utf8))
        let range = (original as NSString).range(of: marker)
        text.selectedRange = range
        UIView.performWithoutAnimation { text.scrollRangeToVisible(range) }
        text.layoutIfNeeded()
        let selected = try XCTUnwrap(text.selectedTextRange)
        XCTAssertEqual(text.text(in: selected), marker)
        let scrollDeadline = ContinuousClock.now + .seconds(2)
        while !text.bounds.intersects(text.firstRect(for: selected)) && ContinuousClock.now < scrollDeadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertGreaterThan(text.contentOffset.y, 0)
        XCTAssertTrue(text.bounds.intersects(text.firstRect(for: selected)))
        XCTAssertTrue(workspace.scratchpad.utf8.elementsEqual(original.utf8))
    }

    #if !NERD_APP_STORE
    func testPreviewAcceptsOnlyMatchingLocalTransactions() {
        let policy = StoreChannel.preview
        let bundle = "app.nerdsshell.ipad"
        for app in [AppStore.Environment.production, .sandbox, .xcode] {
            XCTAssertEqual(policy.accepts(app: app, bundleID: bundle, runningBundleID: bundle), app == .xcode)
            for transaction in [AppStore.Environment.production, .sandbox, .xcode] {
                XCTAssertEqual(policy.accepts(transaction: transaction, for: app,
                                              bundleID: bundle, type: .nonConsumable),
                               app == .xcode && transaction == .xcode)
            }
        }
    }

    @MainActor
    func testVerifiedXcodeOfferAndLocalRestore() async throws {
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "NerdSSHell", withExtension: "storekit"))
        let session = try SKTestSession(contentsOf: fixture)
        try XCTSkipUnless(session.allTransactions().isEmpty, "Use a fresh simulator for the local StoreKit test.")
        session.disableDialogs = true
        var created: [UInt64] = []
        defer {
            for id in created { XCTAssertNoThrow(try session.deleteTransaction(identifier: .init(id))) }
            session.resetToDefaultState()
        }
        let store = StoreAccess(previewRequested: true)
        await store.start()
        guard store.ready else { return XCTFail("Expected an independently verified Xcode app transaction.") }
        XCTAssertTrue(store.canStartTrial)
        XCTAssertNotNil(store.price)
        XCTAssertFalse(store.unlocked)
        // Pending and cancelled responses are injected. Successful purchases
        // go through the real app purchase path in the local test session.
        var cancelled: [String] = []
        func cancel(_ product: Product) -> Product.PurchaseResult {
            cancelled.append(product.id)
            return .userCancelled
        }
        var purchases: [String: Transaction] = [:]
        func confirm(_ product: Product) async throws -> Product.PurchaseResult {
            guard store.ready, session.disableDialogs, StoreItem(rawValue: product.id) != nil else {
                XCTFail("Expected a verified local offer.")
                return .userCancelled
            }
            let result = try await product.purchase()
            guard case .success(let verified) = result,
                  let transaction = StoreItem.verified(verified, in: .xcode), transaction.productID == product.id else {
                XCTFail("Expected a verified purchase from Xcode.")
                return .userCancelled
            }
            created.append(transaction.id)
            XCTAssertNil(StoreItem.verified(verified, in: .production))
            XCTAssertNil(StoreItem.verified(verified, in: .sandbox))
            XCTAssertNil(StoreItem.verified(.unverified(transaction, .invalidSignature), in: .xcode))
            purchases[product.id] = transaction
            return result
        }

        await store.buy(.trial) { _ in
            XCTAssertTrue(store.busy)
            await store.buy(.full) { _ in
                XCTFail("Concurrent requests must not reach the purchase sheet.")
                return .userCancelled
            }
            return .pending
        }
        XCTAssertEqual(store.level, .free)
        XCTAssertFalse(store.busy)
        XCTAssertTrue(session.allTransactions().isEmpty)
        await store.buy(.trial, purchase: cancel)
        XCTAssertEqual(cancelled, [StoreItem.trial.rawValue])
        XCTAssertEqual(store.level, .free)
        XCTAssertTrue(session.allTransactions().isEmpty)
        await store.buy(.trial, purchase: confirm)
        let trial = try XCTUnwrap(purchases[StoreItem.trial.rawValue])
        let deadline = trial.originalPurchaseDate.addingTimeInterval(fourteenDays)
        XCTAssertEqual(store.level, .trial(until: deadline))
        XCTAssertFalse(store.canStartTrial)
        await store.buy(.trial) { _ in
            XCTFail("A trial may not restart after the original purchase.")
            return .userCancelled
        }
        let workspace = Workspace(library: SecureLibrary(service: "app.nerdsshell.ipad.test.\(UUID().uuidString)"),
                                  store: store)
        workspace.present(.notes)
        guard case .notes = workspace.sheet else { return XCTFail("Trial did not unlock notes.") }
        await store.restore()
        XCTAssertEqual(store.level, .trial(until: deadline))
        XCTAssertEqual(store.message, "Purchases restored.")
        await store.buy(.full, purchase: cancel)
        XCTAssertEqual(cancelled, [StoreItem.trial.rawValue, StoreItem.full.rawValue])
        XCTAssertEqual(store.level, .trial(until: deadline))
        XCTAssertEqual(session.allTransactions().count, 1)
        await store.buy(.full, purchase: confirm)
        let full = try XCTUnwrap(purchases[StoreItem.full.rawValue])
        XCTAssertEqual(store.level, .full)
        await store.buy(.full) { _ in
            XCTFail("An existing unlock must not present a second purchase.")
            return .userCancelled
        }
        XCTAssertEqual(session.allTransactions().count, 2)
        let reopened = StoreAccess(previewRequested: true)
        await reopened.start()
        XCTAssertEqual(reopened.level, .full)
        try session.refundTransaction(identifier: .init(full.id))
        for _ in 0..<40 {
            if reopened.level == .trial(until: deadline) { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTFail("The product listener did not restore the original trial after refund.")
    }

    // Run this test serially on a disposable simulator. The StoreKit test
    // environment is shared. Never clear a developer's existing test purchases.
    func testLocalStoreKitHistoryAndRefund() async throws {
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "NerdSSHell", withExtension: "storekit"))
        let session = try SKTestSession(contentsOf: fixture)
        try XCTSkipUnless(session.allTransactions().isEmpty, "Use a fresh simulator for the local StoreKit test.")
        session.disableDialogs = true
        var created: [UInt64] = []
        defer {
            for id in created { XCTAssertNoThrow(try session.deleteTransaction(identifier: .init(id))) }
            session.resetToDefaultState()
        }
        let trial = try await session.buyProduct(identifier: StoreItem.trial.rawValue)
        created.append(trial.id)
        guard trial.environment == .xcode else { return XCTFail("Expected Xcode transactions.") }
        XCTAssertEqual(trial.productType, .nonConsumable)

        let products = try await Product.products(for: StoreItem.allCases.map(\.rawValue))
        XCTAssertEqual(products.first { $0.id == StoreItem.trial.rawValue }?.price, 0)
        XCTAssertEqual(products.first { $0.id == StoreItem.full.rawValue }?.price, Decimal(999) / 100)

        let history = await StoreHistory.read(in: .xcode)
        XCTAssertEqual(history.trial, .purchased(trial.originalPurchaseDate))
        let end = trial.originalPurchaseDate.addingTimeInterval(fourteenDays)
        XCTAssertEqual(history.level(at: end), .ended)
        let full = try await session.buyProduct(identifier: StoreItem.full.rawValue)
        created.append(full.id)
        XCTAssertEqual(full.environment, .xcode)
        let restored = await StoreHistory.read(in: .xcode)
        XCTAssertEqual(restored.level(at: end), .full)
        try session.refundTransaction(identifier: .init(full.id))

        // StoreKit delivers refunds asynchronously.
        for _ in 0..<50 {
            let refunded = await StoreHistory.read(in: .xcode)
            if refunded.full == .revoked {
                XCTAssertEqual(refunded.level(at: end), .ended)
                return
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTFail("The verified local refund did not reach StoreKit history.")
    }
    #endif
}
#endif

#if NERD_STORE_PREVIEW && targetEnvironment(simulator)
import StoreKit
import StoreKitTest
import XCTest

@MainActor
final class StorePreviewUITests: XCTestCase {
    private let app = XCUIApplication()

    private func capture(_ name: String) {
        let image = XCTAttachment(uniformTypeIdentifier: "public.png", name: name,
                                  payload: app.screenshot().pngRepresentation, userInfo: nil)
        image.lifetime = .keepAlways
        add(image)
    }

    private func accessButton(_ label: String) throws -> XCUIElement {
        let match = NSPredicate(format: "identifier == %@ AND label == %@", "access.button", label)
        let candidate = app.buttons.matching(match).firstMatch
        let ready = candidate.waitForExistence(timeout: 10)
            && candidate.wait(for: \.isHittable, toEqual: true, timeout: 4)
        let button = try XCTUnwrap(ready ? candidate : nil, "Expected toolbar button ‘\(label)’.")
        XCTAssertGreaterThanOrEqual(button.frame.width, 44)
        XCTAssertGreaterThanOrEqual(button.frame.height, 44)
        return button
    }

    // Run serially on a disposable simulator. Only SKTestSession creates
    // transactions. No taps invoke a purchase, restore or system dialog.
    func testLocalTrialAndFullUnlock() async throws {
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "NerdSSHell", withExtension: "storekit"))
        // First register the test app without accessing StoreKit. The UI test
        // runner needs a running application to install its local configuration.
        app.launchEnvironment["NERD_STORE_PREVIEW"] = "0"
        app.launch()
        let session = try SKTestSession(contentsOf: fixture)
        try XCTSkipUnless(session.allTransactions().isEmpty, "Use an empty local StoreKit test history.")
        let dialogsWereDisabled = session.disableDialogs
        var created: [UInt64] = []
        session.disableDialogs = true
        defer {
            for id in created.reversed() { XCTAssertNoThrow(try session.deleteTransaction(identifier: .init(id))) }
            session.disableDialogs = dialogsWereDisabled
        }

        guard session.disableDialogs else { return XCTFail("StoreKit test session unavailable after launch.") }
        app.launchEnvironment["NERD_STORE_PREVIEW"] = "1"
        app.launch()
        let getPro = try accessButton("Get Pro")
        let profiles = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'profile.'"))
        try XCTSkipUnless(profiles.count == 0, "Use a fresh simulator without saved connections for screenshots.")
        getPro.tap()

        let title = app.navigationBars["NerdSSHell Pro"]
        guard title.waitForExistence(timeout: 5) else { return XCTFail("The local offer did not open.") }
        // Both controls appear only after StoreAccess verifies the Xcode app
        // transaction, product types, zero-price trial and paid unlock.
        let trialButton = app.buttons["store.trial"]
        let unlockButton = app.buttons["store.full"]
        if !unlockButton.waitForExistence(timeout: 2) || !unlockButton.isHittable {
            app.swipeUp()
        }
        let retry = app.buttons["Retry"]
        if retry.exists && retry.isHittable { retry.tap() }
        guard trialButton.waitForExistence(timeout: 5), trialButton.isEnabled,
              unlockButton.waitForExistence(timeout: 5), unlockButton.isEnabled,
              unlockButton.label.contains("9.99"), session.allTransactions().isEmpty else {
            return XCTFail("Expected the verified US Xcode offer with no transaction on launch or opening.")
        }
        capture("Store-01-Offer")
        app.buttons["Done"].firstMatch.tap()
        guard title.waitForNonExistence(timeout: 5) else { return XCTFail("The offer stayed open.") }

        let trial = try await session.buyProduct(identifier: "app.nerdsshell.ipad.preview.trial14")
        created.append(trial.id)
        guard trial.environment == .xcode, trial.productType == .nonConsumable,
              trial.revocationDate == nil else { return XCTFail("Expected a local trial.") }
        let deadline = trial.originalPurchaseDate.addingTimeInterval(14 * 86_400)
        // VoiceOver gives the precise deadline while the visual label counts down.
        _ = try accessButton("Trial ends \(deadline.formatted(date: .abbreviated, time: .shortened))")
        capture("Store-02-Trial")

        let full = try await session.buyProduct(identifier: "app.nerdsshell.ipad.preview.full")
        created.append(full.id)
        guard full.environment == .xcode, full.productType == .nonConsumable,
              full.revocationDate == nil else { return XCTFail("Expected a local full unlock.") }
        _ = try accessButton("Pro")
        XCTAssertEqual(session.allTransactions().count, 2)
        capture("Store-03-Pro")
    }
}
#endif

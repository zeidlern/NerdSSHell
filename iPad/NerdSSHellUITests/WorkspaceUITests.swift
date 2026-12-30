import XCTest
#if (NERD_STORE_PREVIEW || NERD_APP_STORE) && targetEnvironment(simulator)
import StoreKit
import StoreKitTest
#endif

@MainActor
final class WorkspaceUITests: XCTestCase {
    private let app = XCUIApplication()

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(uniformTypeIdentifier: "public.png", name: name,
                                      payload: XCUIScreen.main.screenshot().pngRepresentation, userInfo: nil)
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // XCTest reports the new device orientation before UIKit finishes rotating
    // the view. Require a settled window and toolbar in portrait coordinates.
    private func waitForPortraitLayout() {
        let window = app.windows.firstMatch
        let control = button("workspace.new")
        let deadline = ProcessInfo.processInfo.systemUptime + 6
        var stableSince: TimeInterval?
        var lastFrame = CGRect.null
        while ProcessInfo.processInfo.systemUptime < deadline {
            let bounds = window.frame
            let frame = control.frame
            let now = ProcessInfo.processInfo.systemUptime
            if bounds.height > bounds.width, bounds.contains(frame), frame.minX > bounds.midX,
               frame == lastFrame, control.isHittable {
                if let stableSince, now - stableSince >= 0.65 { return }
                if stableSince == nil { stableSince = now }
            } else {
                stableSince = nil
            }
            lastFrame = frame
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        XCTFail("The iPad window did not finish rotating to portrait.")
    }

    private func button(_ name: String) -> XCUIElement {
        let button = app.buttons[name].firstMatch
        XCTAssertTrue(button.exists || button.waitForExistence(timeout: 6), "Missing button \(name)")
        return button
    }

    private func enter(_ id: String, text: String) {
        let field = app.textFields[id].firstMatch
        XCTAssertTrue(field.exists || field.waitForExistence(timeout: 6), "Missing field \(id)")
        field.tap()
        field.typeText(text)
    }

    private func connect(name: String, port: String, pin: String?, persistent: Bool = false) {
        button("workspace.new").tap()
        enter("editor.name", text: name)
        enter("editor.host", text: "127.0.0.1")
        let demo = ProcessInfo.processInfo.environment["NERD_TEST_SHOWCASE"] == "1"
        let account = demo ? ["Atlas build": "dev", "Service logs": "ops"][name] : nil
        enter("editor.username", text: account ?? "fixture")
        enter("editor.port", text: port)
        let password = app.secureTextFields["editor.password"]
        if !password.isHittable {
            let dismiss = button("editor.dismissKeyboard")
            XCTAssertTrue(dismiss.wait(for: \.isHittable, toEqual: true, timeout: 4))
            dismiss.tap()
        }
        XCTAssertTrue(password.wait(for: \.isHittable, toEqual: true, timeout: 5))
        password.tap()
        password.typeText("fixture-only")
        if persistent { button("editor.dismissKeyboard").tap(); button("Persistent").tap() }
        button("editor.submit").tap()
        if let pin, app.buttons["trust.approve"].waitForExistence(timeout: 4) {
            let expected = app.staticTexts[pin].firstMatch
            guard expected.waitForExistence(timeout: 10) else {
                XCTFail("The displayed server fingerprint did not match the independent fixture")
                return
            }
            button("trust.approve").tap()
        }
    }

    #if NERD_APP_STORE && targetEnvironment(simulator)
    func testStoreOfferUsesPublicCopy() {
        app.launch()
        button("access.button").tap()
        XCTAssertTrue(app.navigationBars["NerdSSHell Pro"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "simulator")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Xcode")).firstMatch.exists)
        button("Done").tap()
    }

    func testStoreBuildRejectsLocalPreviewPurchases() async throws {
        // A real Xcode transaction is valid in the preview only. This test
        // runs in a disposable simulator and never presses the app's Buy button.
        let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "NerdSSHell", withExtension: "storekit"))
        app.launch()
        let session = try SKTestSession(contentsOf: file)
        try XCTSkipUnless(session.allTransactions().isEmpty, "Use an empty local StoreKit history.")
        let previous = session.disableDialogs
        session.disableDialogs = true
        defer { session.disableDialogs = previous }
        guard session.disableDialogs else { return XCTFail("Missing local StoreKit session.") }
        let full = try await session.buyProduct(identifier: "app.nerdsshell.ipad.preview.full")
        defer { XCTAssertNoThrow(try session.deleteTransaction(identifier: .init(full.id))) }
        guard full.environment == .xcode else { return XCTFail("Expected a local transaction.") }
        app.launchEnvironment["NERD_STORE_PREVIEW"] = "1"
        app.launch()
        let access = button("access.button")
        XCTAssertEqual(access.label, "Get Pro")
        access.tap()
        XCTAssertTrue(app.staticTexts["Couldn’t verify this app with the store. Try again."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["store.trial"].exists)
        XCTAssertFalse(app.buttons["store.full"].exists)
        XCTAssertFalse(button("store.restore").isEnabled)
        button("Done").tap()
        XCTAssertEqual(button("access.button").label, "Get Pro")
        XCTAssertTrue(button("workspace.new").isEnabled)
    }
    #elseif !NERD_STORE_PREVIEW && targetEnvironment(simulator)
    func testFullAccessOpensSettings() {
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        let access = button("access.button")
        XCTAssertEqual(access.label, "Full access")
        XCTAssertTrue(access.isHittable)
        access.tap()
        let detail = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "This build includes all features.")).firstMatch
        XCTAssertTrue(detail.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["store.full"].exists)
        button("Done").tap()
        XCTAssertTrue(detail.waitForNonExistence(timeout: 5))
        XCTAssertTrue(button("workspace.new").isEnabled)
    }
    #endif

    // These flows exercise multiple sessions and editable notes without
    // requiring a paid entitlement or starting a trial.
    #if !NERD_APP_STORE && !NERD_STORE_PREVIEW
    func testHardwareKeyboardRouting() throws {
        #if targetEnvironment(simulator)
        guard let port = ProcessInfo.processInfo.environment["NERD_TEST_PORT"],
              let pin = ProcessInfo.processInfo.environment["NERD_TEST_PIN"] else { throw XCTSkip("Local SSH fixture required") }
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(button("workspace.new").isEnabled)
        app.typeKey("t", modifierFlags: .command)
        XCTAssertTrue(app.textFields["editor.host"].waitForExistence(timeout: 3))
        button("Cancel").tap()
        connect(name: "Keyboard", port: port, pin: pin)
        XCTAssertTrue(button("Esc").isEnabled)
        XCTAssertTrue(button("tab.1").isSelected)
        button("Ctrl").tap()
        XCTAssertEqual(button("Ctrl").value as? String, "Selected")
        app.typeKey("c", modifierFlags: [])
        XCTAssertNotEqual(button("Ctrl").value as? String, "Selected")
        app.typeKey("f", modifierFlags: .command)
        enter("find.query", text: "workspace")
        let match = app.staticTexts["find.result"]
        XCTAssertTrue(match.waitForExistence(timeout: 4))
        XCTAssertTrue(match.label.contains("/"))
        button("Next match").tap()
        button("Close find").tap()
        app.typeKey("n", modifierFlags: [.command, .shift])
        XCTAssertTrue(app.textViews["scratchpad.text"].waitForExistence(timeout: 4))
        button("Done").tap()
        app.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 3))
        button("Cancel").tap()
        button("Toggle keyboard").tap()
        app.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 3))
        button("Close shell").tap()
        XCTAssertTrue(app.buttons["tab.1"].waitForNonExistence(timeout: 3))
        #endif
    }

    #endif

    #if !NERD_APP_STORE
    func testWorkspace() async throws {
        #if targetEnvironment(simulator)
        let env = ProcessInfo.processInfo.environment
        guard let port = env["NERD_TEST_PORT"], let value = Int(port), (1024...65535).contains(value),
              let pin = env["NERD_TEST_PIN"], pin.hasPrefix("SHA256:") else {
            throw XCTSkip("Use iPad/Tools/acceptance.py with a fresh simulator.")
        }
        XCUIDevice.shared.orientation = .landscapeLeft
        #if NERD_STORE_PREVIEW
        // Capture the real entitled UI. Use only StoreKitTest's local catalog
        // on an empty simulator, without a production purchase or a UI override.
        try XCTSkipUnless(env["NERD_TEST_SHOWCASE"] == "1", "Use the isolated Pro gallery runner.")
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "NerdSSHell", withExtension: "storekit"))
        app.launchEnvironment["NERD_STORE_PREVIEW"] = "0"
        app.launch()
        XCTAssertTrue(button("workspace.new").isEnabled)
        let profiles = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'profile.'"))
        try XCTSkipUnless(profiles.count == 0, "Use a fresh simulator for the gallery.")
        let session = try SKTestSession(contentsOf: fixture)
        try XCTSkipUnless(session.allTransactions().isEmpty, "Use an empty local StoreKit history.")
        let wasDisabled = session.disableDialogs
        session.disableDialogs = true
        defer { session.disableDialogs = wasDisabled }
        guard session.disableDialogs else { return XCTFail("Missing StoreKit test session.") }
        app.launchEnvironment["NERD_STORE_PREVIEW"] = "1"
        app.launch()
        let access = button("access.button")
        XCTAssertEqual(access.label, "Get Pro")
        let full = try await session.buyProduct(identifier: "app.nerdsshell.ipad.preview.full")
        defer { XCTAssertNoThrow(try session.deleteTransaction(identifier: .init(full.id))) }
        guard full.environment == .xcode, full.productType == .nonConsumable,
              full.revocationDate == nil, access.wait(for: \.label, toEqual: "Pro", timeout: 10) else {
            return XCTFail("Could not verify the local Pro entitlement.")
        }
        #else
        app.launch()
        #endif
        XCTAssertTrue(button("workspace.new").isEnabled)
        capture("00-Connect")
        connect(name: "Atlas build", port: port, pin: pin)
        XCTAssertTrue(button("Esc").isEnabled)
        capture("01-Terminal")
        connect(name: "Service logs", port: port, pin: nil)
        XCTAssertTrue(button("tab.2").isEnabled)
        XCTAssertTrue(button("tab.2").isSelected)
        button("Split view").tap()
        XCTAssertTrue(button("Single pane").exists)
        capture("02-Split")
        button("Files").tap()
        let folder = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'workspace'")).firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 8))
        folder.tap()
        let readme = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'README.md'")).firstMatch
        let sourceFolder = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'src,'")).firstMatch
        if !readme.exists && sourceFolder.waitForExistence(timeout: 3) {
            capture("03-Files")
            sourceFolder.swipeUp()
        } else {
            capture("03-Files")
        }
        XCTAssertTrue(readme.waitForExistence(timeout: 6))
        readme.tap()
        XCTAssertTrue(button("Download").exists)
        button("Cancel").tap()
        button("Done").tap()
        button("Scratchpad").tap()
        let notes = app.textViews["scratchpad.text"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 5))
        notes.tap()
        notes.typeText("Review the search results.\nInclude the source path for each citation.")
        button("Review paste").tap()
        XCTAssertTrue(button("Paste into this terminal").isEnabled)
        capture("04-Review")
        button("Cancel").tap()
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(button("Single pane").exists)
        waitForPortraitLayout()
        capture("05-Portrait")
        app.typeKey("1", modifierFlags: .command)
        XCTAssertTrue(button("tab.1").isSelected)
        app.typeKey("]", modifierFlags: .command)
        XCTAssertTrue(button("tab.2").isSelected)
        button("close.2").tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 3))
        button("Cancel").tap()
        XCTAssertTrue(button("tab.2").exists)
        button("close.2").tap()
        button("Close shell").tap()
        XCTAssertTrue(app.buttons["tab.2"].waitForNonExistence(timeout: 4))
        XCTAssertTrue(button("tab.1").exists)
        connect(name: "Persistent work", port: port, pin: nil, persistent: true)
        XCTAssertTrue(button("attach.workspace").exists)
        capture("06-Persistent")
        button("attach.workspace").tap()
        XCTAssertTrue(button("Esc").isEnabled)
        button("close.3").tap()
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertTrue(app.buttons["tab.3"].waitForNonExistence(timeout: 4))
        app.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 4))
        button("Close shell").tap()
        XCTAssertTrue(app.buttons["tab.1"].waitForNonExistence(timeout: 4))
        app.typeKey("t", modifierFlags: .command)
        XCTAssertTrue(app.textFields["editor.host"].waitForExistence(timeout: 4))
        button("Cancel").tap()
        #else
        throw XCTSkip("Simulator only")
        #endif
    }
    #endif
}

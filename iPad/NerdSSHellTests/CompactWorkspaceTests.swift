#if DEBUG && !NERD_STORE_PREVIEW && !NERD_APP_STORE && targetEnvironment(simulator)
import NIOCore
import NIOSSH
import Security
import SwiftUI
import UIKit
import XCTest
@testable import NerdSSHell

@MainActor
final class CompactWorkspaceTests: XCTestCase {
    private let controls = ["connections", "access", "files", "split", "scratchpad", "settings", "new"]

    func testLiveToolbarFitsCompactAndWideWorkspaces() async throws {
        let peer = LoopbackPeer()
        let listener = try await peer.start { channel in
            channel.eventLoop.makeCompletedFuture {
                try channel.pipeline.syncOperations.addHandler(CompactShell())
            }
        }
        let service = "app.nerdsshell.ipad.layout-test." + UUID().uuidString
        let workspace = Workspace(library: SecureLibrary(service: service))
        defer {
            workspace.sessions.forEach { $0.stop("Layout test complete") }
            listener.close(promise: nil)
            let status = SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
            XCTAssertTrue(status == errSecSuccess || status == errSecItemNotFound)
        }

        let config = try Connection(name: "Layout", host: "127.0.0.1",
                                    port: XCTUnwrap(listener.localAddress?.port), username: "fixture")
        try workspace.library.approve(SSHAuthentication.fingerprint(peer.host.publicKey), for: config.endpoint)
        let tab = try workspace.launch(config, password: "test", save: false, split: false)
        let deadline = ContinuousClock.now + .seconds(10)
        while !tab.isLive && !tab.phase.isStopped && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        guard tab.isLive else { return XCTFail("Layout fixture did not open a verified shell") }

        // A child hosting controller provides exact point widths independently of
        // the device orientation. Leave the app's existing key window alone.
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let root = UIViewController()
        window.rootViewController = root
        window.isHidden = false
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        for width: CGFloat in [320, 375, 380, 500, 600, 620, 710, 880, 1024] {
            try await checkToolbar(width: width, workspace: workspace, parent: root)
            XCTAssertTrue(workspace.active === tab && tab.isLive, "Session lost at \(width) pt")
        }
    }

    private func checkToolbar(width: CGFloat, workspace: Workspace, parent: UIViewController) async throws {
        // Collect actual SwiftUI layout frames in the toolbar's coordinate space.
        // A fresh host prevents a missing control from inheriting an earlier frame.
        var frames: [String: CGRect] = [:]
        let view = WorkspaceView(workspace: workspace) { frames[$0] = $1 }
            .environment(\.layoutDirection, .leftToRight)
            .environment(\.dynamicTypeSize, .large)
            .environment(\.scenePhase, .active)
            .preferredColorScheme(.dark)
            .tint(Palette.accent)
        let host = UIHostingController(rootView: view)
        host.safeAreaRegions = []
        parent.addChild(host)
        host.view.frame = CGRect(x: 0, y: 0, width: width, height: 720)
        parent.view.addSubview(host.view)
        host.didMove(toParent: parent)
        defer {
            host.willMove(toParent: nil)
            host.view.removeFromSuperview()
            host.removeFromParent()
        }

        let context = "\(Int(width)) pt"
        let deadline = ContinuousClock.now + .seconds(2)
        var previous: [String: CGRect] = [:]
        repeat {
            host.view.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
            if frames == previous, frames["toolbar"] != nil,
               controls.allSatisfy({ frames[$0] != nil }) { break }
            previous = frames
        } while ContinuousClock.now < deadline

        // Render only the isolated workspace, never the simulator screen.
        if [320, 375, 600, 1024].contains(width) {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let image = UIGraphicsImageRenderer(bounds: host.view.bounds, format: format).image {
                host.view.layer.render(in: $0.cgContext)
            }
            let attachment = XCTAttachment(image: image)
            attachment.name = "Active workspace at \(context)"
            attachment.lifetime = .keepAlways
            add(attachment)
        }

        let bar = try XCTUnwrap(frames["toolbar"], context)
        let tolerance: CGFloat = 0.5 // Allow rounding to a display pixel.
        XCTAssertEqual(bar.width, width, accuracy: tolerance, "Toolbar overflow at \(context)")
        var edge = bar.minX
        for name in controls {
            let frame = try XCTUnwrap(frames[name], "Missing \(name) at \(context)")
            XCTAssertTrue(bar.insetBy(dx: -tolerance, dy: -tolerance).contains(frame),
                          "\(name) clipped at \(context): \(frame) outside \(bar)")
            XCTAssertGreaterThanOrEqual(frame.minX + tolerance, edge, "\(name) overlaps its neighbor at \(context)")
            XCTAssertGreaterThanOrEqual(frame.width + tolerance, 44, "\(name) too narrow at \(context)")
            XCTAssertGreaterThanOrEqual(frame.height + tolerance, 44, "\(name) too short at \(context)")
            edge = frame.maxX
        }
    }
}

/// Accept the real terminal's initial grid and subsequent resize requests.
/// This synthetic server only displays a banner and cannot run commands.
private final class CompactShell: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    private var allocated = false

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        let channel = context.channel
        switch event {
        case let pty as SSHChannelRequestEvent.PseudoTerminalRequest where pty.wantReply && !allocated:
            allocated = true
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
        case let shell as SSHChannelRequestEvent.ShellRequest where shell.wantReply && allocated:
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
            let banner = ByteBuffer(string: "Connected to layout fixture\r\nfixture@layout $ ")
            channel.writeAndFlush(SSHChannelData(type: .channel, data: .byteBuffer(banner)), promise: nil)
        case is SSHChannelRequestEvent.WindowChangeRequest:
            break
        default:
            channel.triggerUserOutboundEvent(ChannelFailureEvent(), promise: nil)
        }
    }
}
#endif

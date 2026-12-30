import SwiftUI

@main
struct NerdSSHellApp: App {
    @State private var library = SecureLibrary()

    var body: some Scene {
        WindowGroup {
            WorkspaceView(library: library)
                .preferredColorScheme(.dark)
                .tint(Palette.accent)
        }
        .commands { TerminalCommands() }
    }
}

struct PrivacyCover: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    func body(content: Content) -> some View {
        content.overlay {
            if scenePhase != .active {
                ZStack {
                    Palette.background.ignoresSafeArea()
                    Brand()
                }.accessibilityHidden(true)
            }
        }
    }
}

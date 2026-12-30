import SwiftUI

enum Palette {
    static let background = Color(red: 0.038, green: 0.062, blue: 0.091)
    static let sidebar = Color(red: 0.061, green: 0.098, blue: 0.139)
    static let raised = Color(red: 0.091, green: 0.139, blue: 0.187)
    static let selection = Color(red: 0.031, green: 0.206, blue: 0.285)
    static let line = Color.white.opacity(0.11)
    static let muted = Color(red: 0.637, green: 0.708, blue: 0.774)
    static let accent = Color(red: 0.161, green: 0.785, blue: 0.985)
    static let active = Color(red: 0.325, green: 0.875, blue: 0.663)
}

struct Brand: View {
    static let mark: Image = {
        guard let url = Bundle.main.url(forResource: "app-dark-256", withExtension: "png"),
              let icon = UIImage(contentsOfFile: url.path) else { return Image(systemName: "terminal") }
        return Image(uiImage: icon)
    }()
    var compact = false
    var body: some View {
        HStack(spacing: 9) {
            Brand.mark.resizable().scaledToFit()
                .frame(width: compact ? 32 : 42, height: compact ? 32 : 42)
                .accessibilityHidden(true)
            if !compact {
                Text("NerdSSHell").font(.system(.title3, design: .rounded).weight(.bold))
                    .foregroundStyle(.white)
            }
        }
    }
}

struct ToolButton: View {
    let title: String
    let system: String
    var highlighted = false
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: system)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(highlighted ? Palette.accent : .primary)
                .frame(width: 44, height: 44)
                .background(highlighted ? Palette.selection : .clear, in: RoundedRectangle(cornerRadius: 10))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel(title).help(title)
    }
}

struct PrimaryButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.body.weight(.semibold))
            .foregroundStyle(Palette.background)
            .padding(.horizontal, 18).frame(minHeight: 46)
            .background(Palette.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .opacity(enabled ? configuration.isPressed ? 0.72 : 1 : 0.4)
            .contentShape(Rectangle())
    }
}

extension View {
    func privateTextInput() -> some View {
        self.autocorrectionDisabled().textInputAutocapitalization(.never)
            .writingToolsBehavior(.disabled)
    }

    func workspaceForm() -> some View {
        self.scrollContentBackground(.hidden).background(Palette.background)
            .navigationBarTitleDisplayMode(.inline).preferredColorScheme(.dark).tint(Palette.accent)
    }
}

struct FingerprintText: View {
    let fingerprint: String
    var body: some View {
        Text(verbatim: fingerprint)
            .font(.system(.callout, design: .monospaced))
            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(.white).padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.black.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
    }
}

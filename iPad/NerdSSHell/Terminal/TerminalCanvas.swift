import SwiftUI
import UIKit

struct TerminalCanvas: UIViewRepresentable {
    let surface: TerminalSurface

    func makeUIView(context: Context) -> Host {
        let host = Host()
        host.clipsToBounds = true
        host.backgroundColor = .black
        host.mount(surface.view)
        return host
    }

    func updateUIView(_ host: Host, context: Context) {
        host.mount(surface.view)
    }

    static func dismantleUIView(_ host: Host, coordinator: ()) {
        host.mount(nil)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Host, context: Context) -> CGSize? {
        let size = proposal.replacingUnspecifiedDimensions(by: .zero)
        return size.width.isFinite && size.height.isFinite ? size : nil
    }

    /// The host fills its pane independently of the scroll view's content size.
    /// A previous SwiftUI host may be dismantled after its terminal has moved.
    final class Host: UIView {
        private weak var terminal: UIView?

        func mount(_ next: UIView?) {
            guard terminal !== next else { return }
            if let terminal, terminal.superview === self {
                if terminal.isFirstResponder { terminal.resignFirstResponder() }
                terminal.removeFromSuperview()
            }
            terminal = next
            if let next {
                addSubview(next)
                setNeedsLayout()
            }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard let terminal, terminal.superview === self,
                  bounds.width > 0, bounds.height > 0,
                  terminal.frame != bounds else { return }
            terminal.frame = bounds
        }
    }
}

import Foundation

enum TerminalPaste {
    enum Rejection: LocalizedError {
        case tooLarge
        case controlCharacters

        var errorDescription: String? {
            switch self {
            case .tooLarge:
                return "Clipboard text exceeds 1 MiB."
            case .controlCharacters:
                return "Clipboard text contains terminal control characters. Paste was blocked."
            }
        }
    }

    private static let maximumBytes = 1_048_576

    static func requiresReview(_ text: String) -> Bool {
        text.utf8.count > maximumBytes || text.unicodeScalars.contains { scalar in
            scalar.value < 32 || (127...159).contains(scalar.value) ||
                CharacterSet.newlines.contains(scalar)
        }
    }

    static func replacementForReview(_ data: ArraySlice<UInt8>) -> String? {
        // Single-byte events include legitimate Return, Tab and Ctrl keys.
        guard data.count > 1 else { return nil }
        if data.first == 0x1b, data.count <= maximumBytes {
            // VT replies, cursor keys, and Option-key chords start with ESC.
            // Refuse either paste delimiter and review embedded Returns.
            let delimiter = data.starts(with: "\u{1b}[200~".utf8) || data.starts(with: "\u{1b}[201~".utf8)
            let multiline = data.count > 2 && (data.contains(10) || data.contains(13))
            guard delimiter || multiline else { return nil }
        }
        guard let text = String(bytes: data, encoding: .utf8), requiresReview(text) else { return nil }
        return text
    }

    // Keep review text byte-for-byte intact. Check scalars because a single
    // Swift Character can contain both CR and LF, or multiple Unicode scalars.
    static func validate(_ text: String) throws -> String {
        guard text.utf8.count <= maximumBytes else { throw Rejection.tooLarge }
        for scalar in text.unicodeScalars {
            switch scalar.value {
            case 0...8, 11, 12, 14...31, 127...159:
                throw Rejection.controlCharacters
            default:
                break
            }
        }
        return text
    }

    // The submission boundary checks the reviewed value again. Only this
    // encoder can introduce ESC. Never turn a CRLF pair into two Returns.
    static func encode(_ approved: String, bracketed: Bool) throws -> Data {
        let text = try validate(approved)
        guard !text.isEmpty else { return Data() }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n")
        if bracketed {
            return Data(("\u{1b}[200~" + lines + "\u{1b}[201~").utf8)
        }
        return Data(lines.replacingOccurrences(of: "\n", with: "\r").utf8)
    }
}

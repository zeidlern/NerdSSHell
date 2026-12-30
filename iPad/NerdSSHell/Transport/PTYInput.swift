import Foundation
import NIOCore

/// Charge each complete event to the queue until its last chunk has drained.
/// At most one 32 KiB chunk may have uncertain delivery after a stall.
struct PTYInput {
    static let byteLimit = 2 * 1024 * 1024
    static let eventLimit = 1024
    static let chunkLimit = 32 * 1024
    private var queue = CircularBuffer<Data>()
    private var queuedBytes = 0
    private var offset = 0
    private var writing = 0
    private var stalled = false

    mutating func enqueue(_ bytes: Data) -> Bool {
        guard !bytes.isEmpty, !stalled, queue.count < Self.eventLimit,
              bytes.count <= Self.byteLimit - queuedBytes else { return false }
        queue.append(bytes)
        queuedBytes += bytes.count
        return true
    }

    mutating func beginWrite() -> Data? {
        guard writing == 0, !stalled, let first = queue.first else { return nil }
        writing = min(first.count - offset, Self.chunkLimit)
        return first.dropFirst(offset).prefix(writing)
    }

    mutating func completeWrite() {
        if stalled {
            self = PTYInput()
            return
        }
        guard writing > 0, let first = queue.first else { return }
        offset += writing
        writing = 0
        if offset == first.count {
            queuedBytes -= queue.removeFirst().count
            offset = 0
        }
    }

    mutating func stall() {
        queue.removeAll()
        queuedBytes = 0
        stalled = true
    }
}

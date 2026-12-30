import Foundation
import NIOCore
import NIOSSH

/// One handler per SSH session channel. All mutable state stays on its event loop.
final class PTYHandler: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    enum Event {
        case ready(Channel)
        case output(Data)
    }
    typealias Events = AsyncThrowingStream<Event, Error>

    private enum Phase { case requestingPTY, requestingProgram, running, finished }
    private var phase = Phase.requestingPTY
    private var batch = Data()
    private var exitStatus = 0
    private let command: String?
    private let request: SSHChannelRequestEvent.PseudoTerminalRequest
    private let events: Events.Continuation
    private let deadline: Scheduled<Void>

    private init(command: String?, columns: Int, rows: Int,
                 events: Events.Continuation, deadline: Scheduled<Void>) {
        self.command = command
        self.events = events
        self.deadline = deadline
        request = .init(wantReply: true, term: "xterm-256color",
                        terminalCharacterWidth: min(1024, max(1, columns)),
                        terminalRowHeight: min(1024, max(1, rows)),
                        terminalPixelWidth: 0, terminalPixelHeight: 0,
                        terminalModes: SSHTerminalModes([:]))
    }

    static func open(on socket: Channel, command: String?, columns: Int, rows: Int) -> Events {
        // Manual reads allow one pending batch plus the final data flushed at close.
        let (stream, events) = Events.makeStream(bufferingPolicy: .bufferingOldest(4))
        SSHSession.open(on: socket, autoRead: false, fail: { events.finish(throwing: $0) }) { deadline in
            PTYHandler(command: command, columns: columns, rows: rows, events: events, deadline: deadline)
        }
        return stream
    }

    func channelActive(context: ChannelHandlerContext) {
        context.triggerUserOutboundEvent(request, promise: nil)
    }

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        switch event {
        case is ChannelSuccessEvent:
            switch phase {
            case .requestingPTY:
                phase = .requestingProgram
                if let command {
                    context.triggerUserOutboundEvent(
                        SSHChannelRequestEvent.ExecRequest(command: command, wantReply: true), promise: nil
                    )
                } else {
                    context.triggerUserOutboundEvent(SSHChannelRequestEvent.ShellRequest(wantReply: true), promise: nil)
                }
            case .requestingProgram:
                phase = .running
                deadline.cancel()
                events.yield(.ready(context.channel))
            case .running, .finished:
                break
            }
        case is ChannelFailureEvent:
            finish(SSHTransportError.requestRejected)
        case let status as SSHChannelRequestEvent.ExitStatus:
            exitStatus = status.exitStatus
        case ChannelEvent.inputClosed:
            finish()
        default:
            context.fireUserInboundEventTriggered(event)
        }
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        guard phase != .finished else { return }
        let message = unwrapInboundIn(data)
        guard case .byteBuffer(let bytes) = message.data,
              bytes.readableBytes <= 4 * 1024 * 1024 - batch.count else {
            finish(SSHTransportError.outputOverflow)
            return
        }
        batch.append(contentsOf: bytes.readableBytesView)
    }

    func channelReadComplete(context: ChannelHandlerContext) {
        if batch.isEmpty, phase == .running { context.read() }
        flushBatch()
    }

    private func flushBatch() {
        guard !batch.isEmpty else { return }
        let result = events.yield(.output(batch))
        batch = Data()
        if case .dropped = result { finish(SSHTransportError.outputOverflow) }
    }

    private func finish(_ error: Error? = nil) {
        guard phase != .finished else { return }
        deadline.cancel()
        flushBatch()
        phase = .finished
        events.finish(throwing: error ?? (exitStatus == 0 ? nil : SSHTransportError.processFailed(exitStatus)))
    }

    func errorCaught(context: ChannelHandlerContext, error: Error) { finish(error) }
    func channelInactive(context: ChannelHandlerContext) { finish() }
    func handlerRemoved(context: ChannelHandlerContext) { finish() }
}

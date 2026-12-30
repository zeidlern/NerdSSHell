import Foundation
import NIOCore
import NIOSSH

enum SSHSession {
    static func open(on socket: Channel, autoRead: Bool,
                     fail: @escaping @Sendable (Error) -> Void,
                     makeHandler: @escaping @Sendable (Scheduled<Void>) -> ChannelHandler) {
        socket.eventLoop.execute {
            do {
                let ssh = try socket.pipeline.syncOperations.handler(type: NIOSSHHandler.self)
                let deadline = socket.eventLoop.scheduleTask(in: .seconds(15)) {
                    fail(SSHTransportError.requestTimeout)
                    socket.close(promise: nil)
                }
                let opened = socket.eventLoop.makePromise(of: Channel.self)
                opened.futureResult.whenFailure { error in
                    deadline.cancel()
                    fail(error)
                }
                ssh.createChannel(opened, channelType: .session) { child, _ in
                    child.setOption(ChannelOptions.autoRead, value: autoRead).flatMap {
                        child.setOption(ChannelOptions.allowRemoteHalfClosure, value: true)
                    }.flatMapThrowing {
                        try child.pipeline.syncOperations.addHandler(makeHandler(deadline))
                    }
                }
            } catch {
                fail(error)
            }
        }
    }
}

/// A bounded SSH exec exchange. Keep stderr out of user-visible data and errors,
/// but charge every byte to the limit. SSH EOF can precede the exit-status message.
final class SSHExecHandler: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData

    private let command: String
    private let response: EventLoopPromise<String>
    private let deadline: Scheduled<Void>
    private var accepted = false
    private var exitStatus: Int?
    private var stdout = Data()
    private var remaining = 256 * 1024

    init(command: String, response: EventLoopPromise<String>, deadline: Scheduled<Void>) {
        self.command = command
        self.response = response
        self.deadline = deadline
    }

    func channelActive(context: ChannelHandlerContext) {
        context.triggerUserOutboundEvent(SSHChannelRequestEvent.ExecRequest(command: command, wantReply: true),
                                         promise: nil)
    }

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        switch event {
        case is ChannelSuccessEvent where !accepted:
            accepted = true
        case is ChannelFailureEvent:
            response.fail(SSHTransportError.requestRejected)
        case let status as SSHChannelRequestEvent.ExitStatus where accepted && exitStatus == nil:
            exitStatus = status.exitStatus
        case is ChannelSuccessEvent, is SSHChannelRequestEvent.ExitStatus, is SSHChannelRequestEvent.ExitSignal:
            response.fail(SSHTransportError.invalidResponse)
        default:
            context.fireUserInboundEventTriggered(event)
        }
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let message = unwrapInboundIn(data)
        guard case .byteBuffer(let bytes) = message.data, bytes.readableBytes <= remaining else {
            response.fail(SSHTransportError.outputOverflow)
            return
        }
        remaining -= bytes.readableBytes
        if message.type == .channel { stdout.append(contentsOf: bytes.readableBytesView) }
    }

    func errorCaught(context: ChannelHandlerContext, error: Error) {
        response.fail(error)
    }

    func channelInactive(context: ChannelHandlerContext) {
        deadline.cancel()
        guard accepted, let exitStatus else { return response.fail(SSHTransportError.invalidResponse) }
        guard exitStatus == 0 else { return response.fail(SSHTransportError.processFailed(exitStatus)) }
        guard let text = String(data: stdout, encoding: .utf8) else {
            return response.fail(SSHTransportError.invalidResponse)
        }
        response.succeed(text)
    }
}

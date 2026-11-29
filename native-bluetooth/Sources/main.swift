import AppKit
import CoreBluetooth
import Darwin
import Foundation

private let logLock = NSLock()
private var logURL: URL?

func log(_ message: String) {
    logLock.lock()
    defer { logLock.unlock() }
    guard let logURL else { return }
    let line = "\(ISO8601DateFormatter().string(from: Date())) \(message)\n"
    if !FileManager.default.fileExists(atPath: logURL.path) {
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
    }
    if let handle = try? FileHandle(forWritingTo: logURL) {
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: Data(line.utf8))
        try? handle.close()
    }
}

private func response(_ value: [String: Any]) -> Data {
    let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{\"ok\":false}".utf8)
    return data + Data([10])
}

private func run(_ request: [String: Any]) -> [String: Any] {
    guard let cmd = request["cmd"] as? String else { return ["ok": false, "error": "missing cmd"] }
    if cmd == "status" { return ["ok": true, "status": HIDPeripheral.shared.status()] }
    if cmd == "shutdown" { return ["ok": true] }
    guard let raw = request["uuid"] as? String, let uuid = UUID(uuidString: raw) else {
        return ["ok": false, "accepted": false, "error": "valid explicit CBCentral UUID required"]
    }
    guard let generation = request["generation"] as? NSNumber, CFGetTypeID(generation) != CFBooleanGetTypeID(),
          generation.int64Value >= 0, generation.doubleValue == Double(generation.int64Value) else {
        return ["ok": false, "accepted": false, "error": "valid status generation required"]
    }
    func integer(_ key: String, _ range: ClosedRange<Int>) -> Int? {
        guard let value = request[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
        let double = value.doubleValue
        guard double.isFinite, double.rounded() == double,
              double >= Double(range.lowerBound), double <= Double(range.upperBound) else { return nil }
        return Int(double)
    }
    func failed() -> [String: Any] {
        ["ok": false, "accepted": false,
         "error": "target is unknown, report not subscribed, stale generation, or CoreBluetooth is busy",
         "status": HIDPeripheral.shared.status()]
    }
    var accepted = false
    switch cmd {
    case "move":
        guard let dx = integer("dx", -127...127), let dy = integer("dy", -127...127) else {
            return ["ok": false, "accepted": false, "error": "dx and dy must be integers from -127 to 127"]
        }
        accepted = HIDPeripheral.shared.send(.relativeMouse,
            [0, UInt8(bitPattern: Int8(dx)), UInt8(bitPattern: Int8(dy)), 0],
            to: uuid, generation: generation.int64Value, preserveButton: true)
    case "point":
        guard let x = integer("x", 0...32767), let y = integer("y", 0...32767) else {
            return ["ok": false, "accepted": false, "error": "x and y must be integers from 0 to 32767"]
        }
        accepted = HIDPeripheral.shared.send(.absolutePointer,
            [0, UInt8(x & 0xff), UInt8((x >> 8) & 0xff), UInt8(y & 0xff), UInt8((y >> 8) & 0xff)],
            to: uuid, generation: generation.int64Value, preserveButton: true)
    case "button":
        guard let down = request["down"] as? Bool else {
            return ["ok": false, "accepted": false, "error": "down must be true or false"]
        }
        accepted = HIDPeripheral.shared.send(.relativeMouse, [down ? 1 : 0, 0, 0, 0],
                                             to: uuid, generation: generation.int64Value, button: down)
    case "click":
        guard HIDPeripheral.shared.send(.relativeMouse, [1, 0, 0, 0],
                                        to: uuid, generation: generation.int64Value, button: true) else { return failed() }
        Thread.sleep(forTimeInterval: 0.04)
        var released = false
        for _ in 0..<5 {
            released = HIDPeripheral.shared.send(.relativeMouse, [0, 0, 0, 0],
                                                 to: uuid, generation: generation.int64Value, button: false)
            if released { break }
            Thread.sleep(forTimeInterval: 0.04)
        }
        if !released { log("WARNING click release not accepted for \(uuid.uuidString)") }
        return ["ok": released, "accepted": released, "downAccepted": true,
                "releaseAccepted": released,
                "error": released ? "" : "button release not accepted; retry button down=false if still subscribed",
                "status": HIDPeripheral.shared.status()]
    default:
        return ["ok": false, "accepted": false, "error": "unknown cmd"]
    }
    if !accepted { return failed() }
    return ["ok": true, "accepted": true, "status": HIDPeripheral.shared.status()]
}

private func serve(at socketPath: String) {
    defer { DispatchQueue.main.async { NSApplication.shared.terminate(nil) } }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { log("socket create failed: \(errno)"); return }
    defer { close(fd) }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let path = socketPath.utf8CString
    guard path.count <= MemoryLayout.size(ofValue: address.sun_path) else { log("socket path too long"); return }
    withUnsafeMutableBytes(of: &address.sun_path) { raw in
        for (i, byte) in path.enumerated() { raw[i] = UInt8(bitPattern: byte) }
    }
    var old = stat()
    if lstat(socketPath, &old) == 0 {
        guard (old.st_mode & mode_t(S_IFMT)) == mode_t(S_IFSOCK), old.st_uid == getuid() else {
            log("refusing to replace non-owned or non-socket path")
            return
        }
        let probe = socket(AF_UNIX, SOCK_STREAM, 0)
        if probe >= 0 {
            let connected = withUnsafePointer(to: &address) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    connect(probe, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
                }
            }
            close(probe)
            if connected == 0 { log("existing helper socket is live"); return }
        }
        guard unlink(socketPath) == 0 else { log("could not remove stale socket: \(errno)"); return }
    }
    let previousMask = umask(0o077)
    let bound = withUnsafePointer(to: &address) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    umask(previousMask)
    guard bound == 0 else { log("socket bind failed: \(errno)"); return }
    defer { unlink(socketPath) }
    guard chmod(socketPath, 0o600) == 0, listen(fd, 8) == 0 else {
        log("socket setup failed: \(errno)")
        return
    }
    log("control socket ready at \(socketPath)")
    while true {
        let client = accept(fd, nil, nil)
        if client < 0 { if errno == EINTR { continue }; break }
        var noSigPipe: Int32 = 1
        setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var bytes: [UInt8] = []
        var byte: UInt8 = 0
        var terminated = false
        while bytes.count < 4096 {
            if read(client, &byte, 1) != 1 { break }
            if byte == 10 { terminated = true; break }
            bytes.append(byte)
        }
        let result: [String: Any]
        var shutdown = false
        if terminated, let parsed = try? JSONSerialization.jsonObject(with: Data(bytes)) as? [String: Any] {
            result = run(parsed)
            shutdown = parsed["cmd"] as? String == "shutdown" && result["ok"] as? Bool == true
            if parsed["cmd"] as? String != "status" {
                log("command \(parsed["cmd"] ?? "?") for \(parsed["uuid"] ?? "?"): ok=\(result["ok"] ?? false)")
            }
        } else {
            result = ["ok": false, "error": "invalid JSON or request too long"]
        }
        let output = response(result)
        output.withUnsafeBytes { raw in _ = write(client, raw.baseAddress, raw.count) }
        close(client)
        if shutdown { return }
    }
}

final class HelperDelegate: NSObject, NSApplicationDelegate {
    private var parentPID: Int32 = 0
    private var parentTimer: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        log("app launched")
        let arguments = ProcessInfo.processInfo.arguments
        guard let socketIndex = arguments.firstIndex(of: "--socket"), arguments.indices.contains(socketIndex + 1),
              arguments[socketIndex + 1].hasPrefix("/"),
              let parentIndex = arguments.firstIndex(of: "--parent-pid"), arguments.indices.contains(parentIndex + 1),
              let parsedPID = Int32(arguments[parentIndex + 1]), parsedPID > 1 else {
            log("absolute --socket and positive --parent-pid required")
            NSApplication.shared.terminate(nil)
            return
        }
        parentPID = parsedPID
        guard kill(parentPID, 0) == 0 || errno == EPERM else {
            log("parent not running")
            NSApplication.shared.terminate(nil)
            return
        }
        parentTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            guard let self else { return }
            if kill(self.parentPID, 0) != 0 && errno == ESRCH {
                log("parent process gone; terminating")
                NSApplication.shared.terminate(nil)
            }
        }
        HIDPeripheral.shared.start()
        let path = arguments[socketIndex + 1]
        DispatchQueue.global(qos: .userInitiated).async { serve(at: path) }
    }

    func applicationWillTerminate(_ notification: Notification) {
        parentTimer?.invalidate()
        log("app terminating")
    }
}

let arguments = ProcessInfo.processInfo.arguments
if let index = arguments.firstIndex(of: "--socket"), arguments.indices.contains(index + 1) {
    logURL = URL(fileURLWithPath: arguments[index + 1] + ".log")
}
let app = NSApplication.shared
let delegate = HelperDelegate()
app.delegate = delegate
// Regular app identity permits the macOS Bluetooth inbound pairing dialog.
// LaunchServices opens with -g; no window is shown during normal use.
app.setActivationPolicy(.regular)
app.run()

import Foundation
import CoreGraphics

// C1 C6 T1: disposable runner only. Observe window metadata, never read the response or grant access.
guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else { exit(2) }
let item = ["-s", "com.xiehuiyi.prompt-test." + UUID().uuidString, "-a", "ui-test"]
func security(_ args: [String]) throws -> Process {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/security")
    process.arguments = args
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    return process
}
func prompts() -> Set<Int> {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return Set(windows.compactMap { info -> Int? in
        let owner = info[kCGWindowOwnerName as String] as? String ?? ""
        guard ["SecurityAgent", "SecurityAgentHelper", "CoreServicesUIAgent", "Keychain Access"].contains(owner),
              let frame = info[kCGWindowBounds as String] as? [String: Any],
              (frame["Width"] as? Double ?? 0) > 120, (frame["Height"] as? Double ?? 0) > 60 else { return nil }
        return info[kCGWindowNumber as String] as? Int
    })
}

func observe() throws -> Bool {
    let add = try security(["add-generic-password"] + item + ["-T", "", "-w", "public-test-marker"])
    add.waitUntilExit()
    guard add.terminationStatus == 0 else { return false }
    defer {
        if let cleanup = try? security(["delete-generic-password"] + item) {
            for _ in 0..<20 where cleanup.isRunning { Thread.sleep(forTimeInterval: 0.1) }
            if cleanup.isRunning { cleanup.terminate() }
        }
    }
    let before = prompts()
    let read = try security(["find-generic-password"] + item + ["-w"])
    defer { if read.isRunning { read.terminate() } }
    for _ in 0..<50 {
        Thread.sleep(forTimeInterval: 0.2)
        if !read.isRunning { return false }
        if !prompts().subtracting(before).isEmpty { return true }
    }
    return false
}

if try observe() {
    print("C6 T1: observed new on-screen authorization window for a consent-required Keychain test item. No approval given.")
} else {
    print("::warning::C6 T1: could not confirm the system authorization window. Manual verification still needed.")
}

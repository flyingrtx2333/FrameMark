import os

/// Static interval names only: never log prompts, media paths, tokens or account information.
enum PerformanceTrace {
    static let signposter = OSSignposter(subsystem: "com.flyingrtx.framemark", category: "Performance")
}

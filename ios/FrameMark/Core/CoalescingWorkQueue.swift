import Foundation

/// Bounded, cancellable shared work. A cancelled consumer never cancels another consumer's request.
actor CoalescingWorkQueue<Value: Sendable> {
    enum QueueError: Error { case full }
    struct Statistics: Sendable { let running: Int; let queued: Int; let consumers: Int }
    private struct Job {
        let key: String
        let operation: @Sendable () async throws -> Value
        var consumers: [UUID: CheckedContinuation<Value, Error>]
    }
    private let limit: Int
    private let maximumQueued: Int
    private var jobs: [UUID: Job] = [:]
    private var keys: [String: UUID] = [:]
    private var consumers: [UUID: UUID] = [:]
    private var pending: [UUID] = []
    private var running: [UUID: Task<Void, Never>] = [:]

    init(limit: Int, maximumQueued: Int = 64) {
        precondition(limit > 0 && maximumQueued > 0)
        self.limit = limit
        self.maximumQueued = maximumQueued
    }

    func value(for key: String, operation: @escaping @Sendable () async throws -> Value) async throws -> Value {
        let consumer = UUID()
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                guard !Task.isCancelled else { continuation.resume(throwing: CancellationError()); return }
                if let id = keys[key], var job = jobs[id] {
                    job.consumers[consumer] = continuation
                    jobs[id] = job
                    consumers[consumer] = id
                } else {
                    guard pending.count < maximumQueued else { continuation.resume(throwing: QueueError.full); return }
                    let id = UUID()
                    jobs[id] = Job(key: key, operation: operation, consumers: [consumer: continuation])
                    keys[key] = id
                    consumers[consumer] = id
                    pending.append(id)
                    drain()
                }
            }
        } onCancel: {
            Task { await self.cancel(consumer: consumer) }
        }
    }

    func statistics() -> Statistics {
        Statistics(running: running.count, queued: pending.count, consumers: consumers.count)
    }

    private func cancel(consumer: UUID) {
        guard let id = consumers.removeValue(forKey: consumer), var job = jobs[id],
              let continuation = job.consumers.removeValue(forKey: consumer) else { return }
        continuation.resume(throwing: CancellationError())
        if !job.consumers.isEmpty { jobs[id] = job; return }
        jobs.removeValue(forKey: id)
        if keys[job.key] == id { keys.removeValue(forKey: job.key) }
        pending.removeAll { $0 == id }
        // Do not release a running slot until the worker actually exits, even after cancellation.
        running[id]?.cancel()
        drain()
    }

    private func drain() {
        while running.count < limit, !pending.isEmpty {
            let id = pending.removeFirst()
            guard let job = jobs[id] else { continue }
            let operation = job.operation
            running[id] = Task.detached(priority: .utility) {
                let result: Result<Value, Error>
                do {
                    try Task.checkCancellation()
                    let value = try await operation()
                    try Task.checkCancellation()
                    result = .success(value)
                } catch { result = .failure(error) }
                await self.finish(id: id, result: result)
            }
        }
    }

    private func finish(id: UUID, result: Result<Value, Error>) {
        running.removeValue(forKey: id)
        if let job = jobs.removeValue(forKey: id) {
            if keys[job.key] == id { keys.removeValue(forKey: job.key) }
            for (consumer, continuation) in job.consumers {
                consumers.removeValue(forKey: consumer)
                continuation.resume(with: result)
            }
        }
        drain()
    }
}

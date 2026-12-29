import Foundation
import HimawariCore

public typealias PlaceWords = @Sendable (_ threadId: String, _ messageId: String, _ jobRunId: String?) async throws -> Void

struct ReceiptJob: Identifiable, Equatable {
    let id: String
    let name: String
}

extension ChatStore {
    func receipts(in threadId: String) -> [String: RoundProgress.Receipt] {
        var receipts: [String: RoundProgress.Receipt] = [:]
        for run in details[threadId]?.runs ?? [] {
            guard let progress = run.progress, let messageId = progress.messageId, let receipt = progress.receipt else { continue }
            receipts[messageId] = receipt
        }
        return receipts
    }

    func receiptRow(_ receipt: RoundProgress.Receipt, of messageId: String, in threadId: String) -> ReceiptRow {
        ReceiptRow(
            messageId: messageId,
            kind: receipt.kind,
            job: jobName(receipt.jobRunId, askedIn: receipt.jobMessageId, in: threadId),
            heardAt: receipt.heardAt
        )
    }

    func wordsSaid(_ messageId: String, in threadId: String) -> String {
        message(messageId, in: threadId).flatMap { texts[$0.contentRef] }.map(MessageReply.quoteLine) ?? ""
    }

    func jobName(_ runId: String, askedIn question: String?, in threadId: String) -> String {
        let said = question.map { wordsSaid($0, in: threadId) } ?? ""
        if !said.isEmpty { return said }
        return backgroundWork?.rounds.first { $0.runId == runId }?.title ?? L.text("receipt.unnamed")
    }

    func followedFrom(_ messageId: String, job runId: String, heardAt: Date, in threadId: String) -> String {
        let time = heardAt.formatted(.dateTime.hour().minute())
        let own = details[threadId]?.runs.last { $0.progress?.messageId == messageId }
        if own?.handedToItsJob != true { return L.format("receipt.from.done", time) }
        guard let step = steps(ofRun: runId).last(where: { $0.startedAt <= heardAt }) else { return L.format("receipt.from.start", time) }
        return L.format("receipt.from.step", step.said, time)
    }

    func jobsTheseWordsMayChange(_ messageId: String, receipt: RoundProgress.Receipt, in threadId: String) -> [ReceiptJob] {
        var jobs = ongoing(in: threadId).jobs.filter { $0.question != messageId }.compactMap { job -> ReceiptJob? in
            guard let round = job.round, round.threadId == threadId else { return nil }
            return ReceiptJob(id: round.id, name: jobName(round.id, askedIn: job.question, in: threadId))
        }
        if !jobs.contains(where: { $0.id == receipt.jobRunId }) {
            jobs.insert(ReceiptJob(id: receipt.jobRunId, name: jobName(receipt.jobRunId, askedIn: receipt.jobMessageId, in: threadId)), at: 0)
        }
        return jobs
    }
}

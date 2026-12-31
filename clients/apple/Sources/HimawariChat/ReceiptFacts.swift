import Foundation
import HimawariCore

public typealias PlaceWords = @Sendable (_ threadId: String, _ messageId: String, _ jobRunId: String?) async throws -> Void

struct ReceiptJob: Identifiable, Equatable {
    let id: String
    let name: String
}

struct ReceiptRow: Equatable {
    enum Note: Equatable {
        case sending
        case waitingForStep
        case heard(job: String?)
        case jobDone
        case notMoved
    }

    let messageId: String
    let note: Note
}

struct WordsChoices: Equatable {
    let mayStandApart: Bool
    let jobs: [ReceiptJob]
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

    func receiptRows(in threadId: String) -> [String: ReceiptRow] {
        var rows: [String: ReceiptRow] = [:]
        for run in details[threadId]?.runs ?? [] {
            guard let progress = run.progress, let messageId = progress.messageId, let receipt = progress.receipt else { continue }
            let told: ReceiptRow.Note? = wordsNotMoved.contains(messageId) ? .notMoved : note(receipt, of: run, in: threadId)
            rows[messageId] = told.map { ReceiptRow(messageId: messageId, note: $0) }
        }
        return rows
    }

    private func note(_ receipt: RoundProgress.Receipt, of own: ThreadRunSummary, in threadId: String) -> ReceiptRow.Note? {
        switch receipt.kind {
        case .sending: return .sending
        case .waitingForStep: return .waitingForStep
        case .separate: return nil
        case .jobDone: return own.hasEnded || own.progress?.answer != nil ? nil : .jobDone
        case .joined:
            guard let heardAt = receipt.heardAt, let job = run(receipt.jobRunId, in: threadId), job.status != "completed", !wroteNewWords(receipt, since: heardAt, in: threadId) else { return nil }
            let several = ongoing(in: threadId).underWay.count > 1
            return .heard(job: several ? jobName(receipt.jobRunId, askedIn: receipt.jobMessageId, in: threadId) : nil)
        }
    }

    private func wroteNewWords(_ receipt: RoundProgress.Receipt, since heardAt: Date, in threadId: String) -> Bool {
        let rounds = (details[threadId]?.runs ?? []).filter { run in
            run.runId == receipt.jobRunId || (receipt.jobMessageId != nil && run.progress?.forMessageId == receipt.jobMessageId)
        }
        if rounds.contains(where: { ($0.progress?.answer?.startedAt).map { $0 > heardAt } ?? false }) { return true }
        let runIds = Set(rounds.map(\.runId))
        return messages(in: threadId).contains { said in
            said.role == .agent && said.runId.map(runIds.contains) == true && (BubbleDates.date(said.committedAt).map { $0 > heardAt } ?? false)
        }
    }

    func choices(for messageId: String, receipt: RoundProgress.Receipt, in threadId: String) -> WordsChoices {
        let apart = receipt.kind == .separate
        let jobs = jobsTheseWordsMayChange(messageId, receipt: receipt, in: threadId)
        return WordsChoices(mayStandApart: !apart, jobs: apart ? jobs : jobs.filter { $0.id != receipt.jobRunId })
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
        var jobs = ongoing(in: threadId).underWay.filter { $0.question != messageId }.compactMap { job -> ReceiptJob? in
            guard let round = job.round, round.threadId == threadId else { return nil }
            return ReceiptJob(id: round.id, name: jobName(round.id, askedIn: job.question, in: threadId))
        }
        if !jobs.contains(where: { $0.id == receipt.jobRunId }) {
            jobs.insert(ReceiptJob(id: receipt.jobRunId, name: jobName(receipt.jobRunId, askedIn: receipt.jobMessageId, in: threadId)), at: 0)
        }
        return jobs
    }
}

import HimawariCore
import HimawariDesign
import SwiftUI

struct ModelJobsPage: View {
    let store: PersonalStore

    var body: some View {
        GroupedPage(M.modelJobsTitle) {
            if let jobs = store.modelJobs {
                Section {
                    ForEach(M.chatJobs, id: \.self) { job in
                        LabeledContent(job) { chatModel }
                    }
                } header: {
                    Text(M.chatJobsTitle).foregroundStyle(Color.hmMuted)
                }
                Section {
                    ForEach(jobs.jobs) { job in
                        if let title = M.modelJob(job.job) {
                            row(job, title: title)
                        }
                    }
                } header: {
                    Text(M.ownJobsTitle).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .task { await store.refreshModelList() }
    }

    private var chatModel: some View {
        Text(store.chatModelName ?? M.automatic).foregroundStyle(Color.hmMuted)
    }

    @ViewBuilder
    private func row(_ job: ModelJobs.Job, title: String) -> some View {
        if let exam = job.exam {
            NavigationLink(value: HerPage.Page.modelJob(job.job)) {
                LabeledContent {
                    Text(job.name ?? "").foregroundStyle(Color.hmMuted)
                } label: {
                    DetailLabel(title, detail: M.examScore(exam))
                }
            }
            .accessibilityIdentifier("model.job.\(job.job)")
        } else {
            LabeledContent {
                chatModel
            } label: {
                DetailLabel(title, detail: M.notExamined)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("model.job.\(job.job)")
        }
    }
}

struct ModelJobPage: View {
    let store: PersonalStore
    let job: String

    var body: some View {
        GroupedPage(M.modelJob(job) ?? "") {
            if let exam = store.modelJob(job)?.exam {
                Section {
                    ForEach(Array(exam.standings.enumerated()), id: \.offset) { index, standing in
                        HStack {
                            LabeledContent {
                                Text(M.standingScore(standing)).foregroundStyle(Color.hmMuted)
                            } label: {
                                DetailLabel(standing.name, detail: M.standingTime(standing))
                            }
                            if index == 0 {
                                RowIcon(.check, statusColor: .accentColor)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(index == 0 ? .isSelected : [])
                        .accessibilityIdentifier("model.standing.\(index)")
                    }
                } header: {
                    Text(M.examHeader(exam)).foregroundStyle(Color.hmMuted)
                } footer: {
                    if let reason = M.examReason(exam) {
                        Text(reason).foregroundStyle(Color.hmMuted)
                    }
                }
                Section {
                    DetailLabel(M.whenRejected, detail: M.redoneByChatModel)
                }
            }
        }
    }
}

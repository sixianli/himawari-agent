#if DEBUG
import Foundation
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariSenses
import HimawariListenUI
import HimawariManage
import HimawariShare
import SwiftUI

enum DemoScene: String, CaseIterable {
    case chat = "04-chat"
    case main = "next-2-main"
    case memory = "05-memory"
    case memoryWithoutRules = "05-memory-without-rules"
    case memoryTopic = "next-22-memory-topic"
    case memoryPaused = "next-22-memory-paused"
    case memoryDetail = "06-memory-detail"
    case memoryEdit = "18-memory-more-1-edit"
    case deviceAbilities = "19-settings-more-1-abilities"
    case her = "next-3-her"
    case herSettings = "next-3-her-settings"
    case herPersonalization = "next-3-her-personalization"
    case herVoice = "next-3-her-voice"
    case herDataAndApps = "next-3-her-data"
    case herConnectAgent = "next-3-her-connect-agent"
    case herGmail = "next-3-her-gmail"
    case herApp = "next-3-her-app"
    case herYourData = "next-3-her-your-data"
    case herApprovals = "next-3-her-approvals"
    case herWaiting = "next-15-her-waiting"
    case herApprovalFromPush = "next-20-her-approval-from-push"
    case herApprovalsOffline = "next-20-her-approvals-offline"
    case herApprovalsRefused = "next-20-her-approvals-refused"
    case herApprovalsUnread = "next-20-her-approvals-unread"
    case herAgent = "next-15-her-agent"
    case herAgentMemories = "next-15-her-agent-memories"
    case herCalendar = "next-15-her-calendar"
    case herCalendarIntro = "next-15-her-calendar-intro"
    case herCalendarUnread = "next-15-her-calendar-unread"
    case herPhotos = "next-15-her-photos"
    case herPhoneFolders = "next-15-her-phone-folders"
    case herPhoneFolder = "next-15-her-phone-folder"
    case herMacMessages = "next-15-her-mac-messages"
    case herMacFolders = "next-15-her-mac-folders"
    case herReminders = "next-15-her-reminders"
    case herDevices = "next-3-her-devices"
    case herNotifications = "next-3-her-notifications"
    case herAllowances = "next-3-her-allowances"
    case herAllowancesEmpty = "next-3-her-allowances-empty"
    case herAllowance = "next-3-her-allowance"
    case memoryVersions = "next-4-memory-versions"
    case memoryTrash = "next-4-memory-trash"
    case memoryTidyUps = "next-13-memory-tidy-ups"
    case memoryBatch = "next-13-memory-batch"
    case memorySources = "next-22-memory-sources"
    case memoryFromFile = "next-22-memory-from-file"
    case memoryFromMail = "next-22-memory-from-mail"
    case memoryFile = "next-22-memory-file"
    case memoryRecheck = "next-22-memory-recheck"
    case chatMemoryNotice = "next-13-chat-memory-notice"
    case chatOwed = "next-21-chat-owed"
    case chatRealLength = "next-27-chat-real-length"
    case herOwed = "next-21-her-owed"
    case herOwedReady = "next-21-her-owed-ready"
    case herOwedThing = "next-21-her-owed-thing"
    case herOwedThingReady = "next-21-her-owed-thing-ready"
    case herOwedPast = "next-21-her-owed-past"
    case herWithOwed = "next-21-her-with-owed"
    case chatWaiting = "next-30-chat-waiting"
    case herOwedWaiting = "next-30-her-owed-waiting"
    case chatProjectDone = "next-19-chat-project-done"
    case chatProjectLacking = "next-19-chat-project-lacking"
    case chatProjectWorking = "next-19-chat-project-working"
    case chatHeld = "next-16-chat-held"
    case chatLive = "next-17-chat-live"
    case chatLiveSlow = "next-17-chat-live-slow"
    case chatLiveLong = "next-17-chat-live-long"
    case chatLiveTokens = "next-17-chat-live-tokens"
    case chatArrivals = "next-17-chat-arrivals"
    case chatRounds = "motion-chat-rounds"
    case chatFruits = "next-17-chat-fruits"
    case chatLongAnswer = "next-17-chat-long-answer"
    case chatQuotedWords = "next-17-chat-quoted-words"
    case chatMixedWords = "next-22-chat-mixed-words"
    case chatMixedQuotes = "next-31-chat-mixed-quotes"
    case chatDrawings = "next-32-chat-drawings"
    case chatManyDrawings = "next-32-chat-many-drawings"
    case chatAccessCards = "next-33-chat-access-cards"
    case chatDeleteFiles = "next-32-chat-delete-files"
    case chatDeleteFilesForGood = "next-32-chat-delete-files-for-good"
    case chatFileChanges = "next-18-chat-file-changes"
    case chatAttachmentsTwo = "next-18-chat-attachments-2"
    case chatAttachmentsFour = "next-18-chat-attachments-4"
    case chatAttachmentsTen = "next-18-chat-attachments-10"
    case chatModelSubstituted = "next-19-chat-model-substituted"
    case chatModelRefused = "next-19-chat-model-refused"
    case chatModelQuotaUsedUp = "next-19-chat-model-quota-used-up"
    case chatHeldFile = "next-19-chat-held-file"
    case chatFromLine = "next-20-chat-from-line"
    case herChatApp = "next-20-her-chat-app"
    case herChatAppSetup = "next-20-her-chat-app-setup"
    case herOfferedApps = "next-20-her-offered-apps"
    case herAppClient = "next-20-her-app-client"
    case herAppUnheard = "next-28-her-app-unheard"
    case chatBookingCard = "next-20-chat-booking-card"
    case chatSignUpCard = "next-20-chat-sign-up-card"
    case chatAppCard = "next-33-chat-app-card"
    case chatAppCardNamed = "next-33-chat-app-card-named"
    case chatLetter = "next-20-chat-letter"
    case chatPaymentCard = "next-23-chat-payment-card"
    case chatPaymentChanged = "next-23-chat-payment-changed"
    case chatFileNote = "next-20-chat-file-note"
    case chatFileNotes = "next-20-chat-file-notes"
    case chatHandOverLive = "next-20-chat-hand-over-live"
    case chatHandOverTakeOver = "next-20-chat-hand-over-take-over"
    case chatHandOverStepMoves = "next-20-chat-hand-over-step-moves"
    case chatBrowserStarts = "next-20-chat-browser-starts"
    case chatMacCard = "next-21-chat-mac-card"
    case chatMacAwayCard = "next-21-chat-mac-away-card"
    case chatPhoneAppCard = "next-27-chat-phone-app-card"
    case phoneAppLockScreen = "next-27-phone-app-lock-screen"
    case phoneAppFinger = "next-27-phone-app-finger"
    case phoneAppAtWork = "next-27-phone-app-at-work"
    case phoneAppBesideAnother = "next-27-phone-app-beside-another"
    case phoneAppSharing = "next-27-phone-app-sharing"
    case herAbout = "next-6-her-about"
    case herAboutRecallPickSlow = "next-23-her-about-recall-pick-slow"
    case herAboutProcessorBusy = "next-23-her-about-processor-busy"
    case herAboutModelDown = "next-23-her-about-model-down"
    case herTimers = "next-9-timers"
    case herTimersEmpty = "next-9-timers-empty"
    case herTimersReminders = "next-9-timers-reminders"
    case herTimerRecurring = "next-9-timer-recurring"
    case herTimerReminder = "next-9-timer-reminder"
    case herTimerPaused = "next-9-timer-paused"
    case herTimerCondition = "next-9-timer-condition"
    case herTimersConditionDone = "next-9-timers-condition-done"
    case herNoTimers = "next-9-her-no-timers"
    case herMailbox = "next-20-mailbox"
    case herMailboxOff = "next-20-mailbox-off"
    case herMailboxReceived = "next-20-mailbox-received"
    case herMailboxEmpty = "next-20-mailbox-received-empty"
    case herMailboxForwarded = "next-20-mailbox-forwarded"
    case herMailboxStranger = "next-20-mailbox-stranger"
    case herMailboxSent = "next-20-mailbox-sent"
    case herMailboxLetterSent = "next-20-mailbox-letter-sent"
    case herMailboxSignature = "next-20-mailbox-signature"
    case herMailboxReceiveOnly = "next-20-mailbox-receive-only"
    case herMailboxAccounts = "next-20-mailbox-accounts"
    case herMailboxNoAccounts = "next-20-mailbox-accounts-empty"
    case herMailboxAccount = "next-20-mailbox-account"
    case herNoMailbox = "next-20-her-no-mailbox"
    case herPhone = "next-23-phone"
    case herPhoneOff = "next-23-phone-off"
    case herPhoneCalls = "next-23-phone-calls"
    case herPhoneCallsEmpty = "next-23-phone-calls-empty"
    case herPhoneCall = "next-23-phone-call"
    case herPhoneMessage = "next-23-phone-message"
    case herPhoneShops = "next-23-phone-shops"
    case herPhoneShopsEmpty = "next-23-phone-shops-empty"
    case herPhoneLimit = "next-23-phone-limit"
    case herNoPhone = "next-23-her-no-phone"
    case chatPhoneCard = "next-23-chat-phone-card"
    case chatPhoneCardLater = "next-23-chat-phone-card-later"
    case phoneLive = "next-23-phone-live"
    case phoneLiveQuestion = "next-23-phone-live-question"
    case phoneLiveSpeaking = "next-23-phone-live-speaking"
    case phoneLockScreen = "next-23-phone-lock-screen"
    case herName = "next-10-her-name"
    case herModel = "next-10-her-model"
    case herModelRefused = "next-10-her-model-refused"
    case herModelAutomatic = "next-22-her-model-automatic"
    case herModelRefusedList = "next-22-her-model-refused-list"
    case herModelJobs = "next-22-her-model-jobs"
    case herModelJobsUnexamined = "next-22-her-model-jobs-unexamined"
    case herModelJob = "next-22-her-model-job"
    case herAppearance = "next-14-her-appearance"
    case herBubbleColor = "next-14-her-bubble-color"
    case herFiles = "next-15-her-files"
    case herProjects = "next-19-projects"
    case herWithProjects = "next-19-her-with-projects"
    case herProjectDone = "next-19-project-done"
    case herProjectLacking = "next-19-project-lacking"
    case herProjectWorking = "next-19-project-working"
    case herProjectOutput = "next-19-project-output"
    case herProjectChanges = "next-19-project-changes"
    case herProjectLines = "next-19-project-lines"
    case herProjectPlan = "next-19-project-plan"
    case herProjectPlanEmpty = "next-19-project-plan-empty"
    case projectTalk = "next-19-project-talk"
    case projectTalkPlanning = "next-19-project-talk-planning"
    case projectLineTalk = "next-19-project-line-talk"
    case projectLineTalkDone = "next-19-project-line-talk-done"
    case chatProjectLed = "next-19-chat-project-led"
    case herProjectLineAsking = "next-19-project-line-asking"
    case herProjectLineReady = "next-19-project-line-ready"
    case chatProjectLines = "next-19-chat-project-lines"
    case herFilesPhotos = "next-15-her-files-photos"
    case herFilesWorking = "next-15-her-files-working"
    case herFileInfo = "next-15-her-file-info"
    case vaultPayments = "next-23-vault-payments"
    case vaultNoPayments = "next-23-vault-no-payments"
    case vaultFiles = "next-31-vault-files"
    case vaultNoFiles = "next-31-vault-no-files"
    case herDoneActions = "next-16-done-actions"
    case herDoneActionsEmpty = "next-16-done-actions-empty"
    case herDoneActionUndo = "next-16-done-action-undo"
    case herDoneActionTry = "next-16-done-action-try"
    case herDoneActionSent = "next-16-done-action-sent"
    case herDoneActionChanged = "next-16-done-action-changed"
    case herDoneActionBatch = "next-16-done-action-batch"
    case herDoneActionMemory = "next-16-done-action-memory"
    case herDoneActionFile = "next-18-done-action-file"
    case herSkills = "next-20-her-skills"
    case herSkill = "next-20-her-skill"
    case herSkillBundled = "next-20-her-skill-bundled"
    case herSkillVersions = "next-20-her-skill-versions"
    case herSkillChanges = "next-20-her-skill-changes"
    case herSkillTrial = "next-22-her-skill-trial"
    case herSkillTrialWork = "next-22-her-skill-trial-work"
    case herSkillImport = "next-23-her-skill-import"
    case herSkillPackage = "next-23-her-skill-package"
    case herSoul = "next-26-her-soul"
    case herSoulTooLong = "next-26-her-soul-too-long"
    case herSoulProposal = "next-26-her-soul-proposal"
    case herSoulVersions = "next-26-her-soul-versions"
    case herSoulVersion = "next-26-her-soul-version"
    case chatSoulChanged = "next-26-chat-soul-changed"
    case chatSoulOlder = "next-26-chat-soul-older"
    case chatSkillSaved = "next-20-chat-skill-saved"
    case chatSkillOffers = "next-21-chat-skill-offers"
    case chatSkillNamed = "next-21-chat-skill-named"
    case chatSkillSent = "next-21-chat-skill-sent"
    case herFileVersions = "next-18-her-file-versions"
    case herFileChanges = "next-18-her-file-changes"
    case herFileChangesImage = "next-18-her-file-changes-image"
    case herFileChangesTooLarge = "next-18-her-file-changes-too-large"
    case herTransfer = "next-10-her-transfer"
    case herExport = "next-20-her-export"
    case herExportReady = "next-20-her-export-ready"
    case herExportFailed = "next-20-her-export-failed"
    case chatDeleteRounds = "next-21-chat-delete-rounds"
    case chatDeleteOffered = "next-21-chat-delete-offered"
    case chatDeleteRealLength = "next-21-chat-delete-real-length"
    case chatPickRounds = "next-21-chat-pick-rounds"
    case herChatDays = "next-21-her-chat-days"
    case herChatDaysEmpty = "next-21-her-chat-days-empty"
    case herChatTrash = "next-21-her-chat-trash"
    case herChatTrashEmpty = "next-21-her-chat-trash-empty"
    case herChatTrashRealLength = "next-21-her-chat-trash-real-length"
    case herTrashedChat = "next-21-her-trashed-chat"
    case herDeleteAccount = "next-22-her-delete-account"
    case accountClosing = "next-22-account-closing"
    case accountErasing = "next-22-account-erasing"
    case accountErased = "next-22-account-erased"
    case herImportPreview = "next-10-her-import-preview"
    case herServerStatus = "next-10-her-server-status"
    case herServerStatusModelDown = "next-10-her-server-status-model-down"
    case herServerStatusMemoryStopped = "next-17-her-server-status-memory-stopped"
    case herMemoryBackground = "next-17-memory-background"
    case herMemoryBackgroundBacklog = "next-17-memory-background-backlog"
    case herMemoryBackgroundRetry = "next-17-memory-background-retry"
    case herMemoryBackgroundStopped = "next-17-memory-background-stopped"
    case herDeveloper = "next-14-her-developer"
    case herNoDeveloper = "next-14-her-no-developer"
    case herDeveloperFailed = "next-14-her-developer-failed"
    case herDeveloperFirstText = "next-14-her-developer-ttft"
    case herDeveloperApp = "next-14-her-developer-app"
    case herDeveloperHang = "next-14-her-developer-hang"
    case herDeveloperMemory = "next-14-her-developer-memory"
    case herDeveloperMemoryClean = "next-14-her-developer-memory-clean"
    case herDeveloperRun = "next-14-her-developer-run"
    case herDeveloperStep = "next-14-her-developer-step"
    case herDeveloperStepMaterials = "next-14-her-developer-step-materials"
    case herDeveloperStepTools = "next-14-her-developer-step-tools"
    case herDeveloperStepToolsMerged = "next-14-her-developer-step-tools-merged"
    case herDeveloperCache = "next-14-her-developer-cache"
    case herDeveloperCacheClean = "next-14-her-developer-cache-clean"
    case herDeveloperMiss = "next-14-her-developer-miss"
    case herDeveloperMissCall = "next-14-her-developer-misscall"
    case herDeveloperMoney = "next-14-her-developer-money"
    case herDeveloperServer = "next-14-her-developer-server"
    case herDeveloperCalm = "next-14-her-developer-calm"
    case herDeveloperFirstTextFew = "next-14-her-developer-ttft-few"
    case herDeveloperRunSent = "next-14-her-developer-run-sent"
    case herDeveloperRuns = "next-14-her-developer-runs"
    case herDeveloperProactive = "next-14-her-developer-proactive"
    case herDeveloperErrands = "next-14-her-developer-errands"
    case herDeveloperJobs = "next-14-her-developer-jobs"
    case herDeveloperRecall = "next-14-her-developer-recall"
    case herDeveloperChanges = "next-14-her-developer-changes"
    case herDeveloperToolError = "next-14-her-developer-toolerror"
    case herDeveloperToolErrorNone = "next-14-her-developer-toolerror-none"
    case chatEmptyFlower = "next-6-chat-empty"
    case backgroundEntry = "next-8-background"
    case backgroundNone = "next-8-background-none"
    case backgroundReadingBack = "next-8-background-reading-back"
    case backgroundSheet = "next-8-background-sheet"
    case backgroundSubthread = "next-8-background-subthread"
    case backgroundExchanges = "next-8-background-exchanges"
    case backgroundQuiet = "next-8-background-quiet"
    case backgroundOwn = "next-8-background-own"
    case backgroundOwnQuiet = "next-8-background-own-quiet"
    case taskRounds = "next-8-tasks"
    case taskRoundSplit = "next-8-tasks-round-split"
    case taskRoundPlain = "next-8-tasks-round-plain"
    case stepJSON = "next-8-step-json"
    case stepWords = "next-8-step-words"
    case stepFailed = "next-8-step-failed"
    case stepResults = "next-8-step-results"
    case stepPhotos = "next-8-step-photos"
    case stepPhotosElsewhere = "next-8-step-photos-elsewhere"
    case stepFiles = "next-8-step-files"
    case stepMessages = "next-8-step-messages"
    case stepMessagesAway = "next-8-step-messages-away"
    case onlineRound = "online-computer-round"
    case onlineComputer = "online-computer"
    case onlineBlocked = "online-computer-blocked"
    case onlineFileCard = "online-computer-file-card"
    case onlineSubmitCard = "online-computer-submit-card"
    case deletePerception = "next-7-delete-perception"
    case deletePerceptionDays = "next-7-delete-perception-days"
    case deletePerceptionEpisode = "next-7-delete-perception-episode"
    case signIn = "11-sign-in"
    case signInCode = "15-sign-in-1-code"
    case signInCodeInvalid = "15-sign-in-2-code-invalid"
    case signInCodeExpired = "15-sign-in-3-code-expired"
    case signInServer = "15-sign-in-4-server"
    case signInNoPasskey = "15-sign-in-5-no-passkey"
    case signInRemoved = "15-sign-in-6-removed"
    case chatEmpty = "16-chat-states-1-empty"
    case chatSending = "16-chat-states-3-sending"
    case chatOffline = "16-chat-states-4-offline"
    case chatAnswering = "16-chat-states-5-answering"
    case chatSteps = "16-chat-states-6-steps"
    case chatAnsweringOffline = "16-chat-states-7-answering-offline"
    case chatWritingFile = "16-chat-states-8-writing-file"
    case chatResultUnconfirmed = "16-chat-states-9-result-unconfirmed"
    case chatFailedBeforeStarting = "16-chat-states-10-failed"
    case chatPreparing = "16-chat-states-11-preparing"
    case chatThinking = "16-chat-states-12-thinking"
    case chatThinkingAbout = "16-chat-states-13-thinking-about"
    case chatOpening = "16-chat-states-14-opening"
    case chatAskingAgain = "16-chat-states-15-asking-again"
    case chatStalled = "16-chat-states-16-stalled"
    case chatFormat = "next-2-chat-format"
    case chatFormatStreaming = "next-2-chat-format-streaming"
    case chatTable = "next-2-chat-table"
    case chatTableRecords = "next-2-chat-table-records"
    case chatRich = "next-5-chat-rich"
    case chatJSON = "next-5-chat-json"
    case chatSelectText = "next-5-chat-select-text"
    case chatCopied = "next-5-chat-copied"
    case chatSentTimes = "next-5-chat-sent-times"
    case chatReplied = "next-5-chat-replied"
    case chatReplying = "next-5-chat-replying"
    case chatOptions = "next-2-chat-options"
    case chatOptionsTwoCandidates = "next-23-chat-options-two-candidates"
    case chatOptionsUnreachable = "next-2-chat-options-unreachable"
    case chatOptionChosen = "next-2-chat-options-chosen"
    case chatAttach = "next-2-chat-attach"
    case composerWords = "next-21-composer-words"
    case composerLines = "next-21-composer-lines"
    case composerDictating = "next-21-composer-dictating"
    case composerWorking = "next-21-composer-working"
    case composerFull = "next-21-composer-full"
    case composerKept = "next-21-composer-kept"
    case voiceEntry = "voice-1-entry"
    case voiceConnecting = "voice-2-connecting"
    case voiceCut = "voice-3-cut"
    case voiceSomeoneElse = "voice-10-someone-else"
    case voiceWorking = "voice-4-working"
    case voiceAsking = "voice-5-asking"
    case voiceReconnecting = "voice-6-reconnecting"
    case voiceLockScreen = "voice-7-lock-screen"
    case voiceThinking = "voice-8-thinking"
    case voiceToldToLeave = "voice-9-told-to-leave"
    case voiceLongCall = "voice-11-long-call"
    case voiceCamera = "voice-12-camera"
    case voiceScreen = "voice-13-screen"
    case chatPassword = "next-24-chat-password"
    case chatPasswordHeld = "next-24-chat-password-held"
    case chatPasswordInside = "next-24-chat-password-inside"
    case chatPasswordCard = "next-24-chat-password-card"
    case passwordCardPage = "next-24-password-card-page"
    case passwordCardByHand = "next-24-password-card-by-hand"
    case chatPasswordForFile = "next-24-chat-password-for-file"
    case chatPasswordForFileSaved = "next-31-chat-password-for-file-saved"
    case chatPasswordForFileUnfit = "next-31-chat-password-for-file-unfit"
    case chatPasswordForVault = "next-24-chat-password-for-vault"
    case chatPhotoSending = "next-19-chat-photo-sending"
    case chatPhotoOffline = "next-19-chat-photo-offline"
    case sensesOverview = "19-senses-1-overview"
    case sensesIntro = "19-senses-2-intro"
    case sensesSystemPrompt = "19-senses-3-system-prompt"
    case sensesDetail = "19-senses-4-detail"
    case sensesDenied = "19-senses-5-denied"
    case sensesCalendarOff = "19-senses-7-calendar-off"
    case sensesHealth = "19-senses-8-health"
    case sensesHealthOff = "19-senses-9-health-off"
    case sensesHealthUsed = "19-senses-10-health-used"
    case sensesHealthPermission = "19-senses-11-health-system-prompt"
    case actionsDetail = "17-today-more-2-detail"
    case actionsDetailFace = "17-today-more-3-detail-face-id"
    case actionsApprovals = "17-today-more-1-approvals"
    case actionsPrimer = "19-settings-more-2-permission-primer"
    case actionsPrimerDenied = "19-settings-more-3-permission-denied"
    case listenIntro = "23-listen-1"
    case listenIntroDenied = "23-listen-1b"
    case listenEnroll = "23-listen-2"
    case listenLive = "23-listen-3"
    case listenInterrupted = "23-listen-3b"
    case listenStopped = "23-listen-6"
    case standbyLockScreen = "23-listen-7-standby"
    case browserOpening = "next-21-browser-opening"
    case browserUnanswered = "next-21-browser-unanswered"
    case browserRefused = "next-21-browser-refused"
    case browserOnPhone = "next-21-browser-on-phone"
    case browserSlider = "next-21-browser-slider"
    case browserWorking = "next-22-browser-working"
    case chatOnYourMac = "next-22-chat-on-your-mac"
    case chatOrdinaryStep = "next-22-chat-ordinary-step"
    case jobsWaiting = "next-23-jobs-waiting"
    case jobsWorking = "next-23-jobs-working"
    case jobsQueued = "next-23-jobs-queued"
    case jobsFailed = "next-23-jobs-failed"
    case jobsFinished = "next-23-jobs-finished"
    case jobsSeveral = "next-23-jobs-several"
    case wordsJoined = "next-24-words-joined"
    case wordsSeparate = "next-24-words-separate"
    case wordsHeld = "next-24-words-held"
    case wordsJustDone = "next-24-words-just-done"
    case twoQuestions = "next-26-two-questions"
    case answerOutOfSight = "next-26-answer-out-of-sight"
    case answeredBelow = "next-26-answered-below"
    case busyDay = "next-31-chat-busy"
    case busyDayTasks = "next-31-tasks-busy"
    case waitingDay = "next-31-chat-waiting"
    case waitingDayTasks = "next-31-tasks-waiting"
    case quietDay = "next-31-chat-quiet"
    case quietDayTasks = "next-31-tasks-quiet"
    case manyDay = "next-31-chat-many"
    case manyDayTasks = "next-31-tasks-many"
    case emptyDay = "next-31-chat-empty"
    case emptyDayTasks = "next-31-tasks-empty"
    case handoverTyping = "19-senses-6-share-sheet"
    case handoverTooMany = "19-senses-6b-share-too-many"
    case handoverEntryOff = "19-senses-6d-share-entry-off"
    case handoverRemoved = "19-senses-6e-share-removed"
    case handoverUnpaired = "19-senses-6f-share-unpaired"
    case handoverAppLanguage = "19-senses-6g-share-app-language"
    case handoverSaidBefore = "19-senses-6h-share-said-before"
    case handoverFirstTimeOnASite = "19-senses-6i-share-first-time-on-a-site"
    case handoverExportedChat = "19-senses-6j-share-exported-chat"
    case safariGuide = "22-gaps-1-safari-guide"
    case safariOn = "22-gaps-1b-safari-on"
    case shareEntry = "19-senses-share-entry"
    case lookHerPage = "looks-1-her"
    case lookFirst = "looks-2-first"
    case lookEmptyChat = "looks-3-empty-chat"
    case lookWorking = "looks-4-working"
    case lookLockScreen = "looks-5-lock-screen"
    case lookFromPhoto = "looks-6-from-photo"
    case lookFromFace = "looks-7-from-face"
    case lookRefused = "looks-8-refused"
    case lookFirstFromPhoto = "looks-9-first-from-photo"
    case lookMine = "looks-10-mine"
    case motionSheet = "motion-sheet"
    case motionBeeWeb = "motion-bee-web"
    case motionBeeMail = "motion-bee-mail"
    case motionBeeFile = "motion-bee-file"
    case motionBeeRound = "motion-bee-round"
    case motionScroll = "motion-scroll-under-glass"
    case motionBrowserOpening = "motion-browser-opening"

    static let argument = "-HimawariDemoScene"
    static let demoHost = "himawari.example.com"
    static let shownMarker = "himawari-demo-scene-shown"
    static var requested: DemoScene? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: argument), arguments.indices.contains(index + 1) else { return nil }
        return DemoScene(rawValue: arguments[index + 1])
    }

    static let appearanceArgument = "-HimawariDemoAppearance"
    static var requestedColorScheme: ColorScheme? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: appearanceArgument), arguments.indices.contains(index + 1) else { return nil }
        switch arguments[index + 1] {
        case "dark": return .dark
        case "light": return .light
        default: return nil
        }
    }
}

struct DemoSceneView: View {
    let scene: DemoScene
    @Environment(\.scenePhase) private var scenePhase
    @State private var voice = DemoVoice(words: DemoChatFixtures.spokenWords)

    var body: some View {
        content
            .environment(\.listClock, DemoChatFixtures.now)
            .environment(\.stillFrames, !scene.rawValue.hasPrefix("motion-"))
            .environment(\.chatVoice, voice)
            .environment(\.serviceLogos, .demo)
            .preferredColorScheme(DemoScene.requestedColorScheme)
            .task(id: scenePhase) {
                guard scenePhase == .active else { return }
                repeat {
                    try? await Task.sleep(for: .milliseconds(300))
                    guard !Task.isCancelled else { return }
                } while !AvatarPlayback.everyStillAvatarIsDrawn
                let marker = FileManager.default.temporaryDirectory.appendingPathComponent(DemoScene.shownMarker)
                try? Data(scene.rawValue.utf8).write(to: marker, options: .atomic)
            }
    }

    @ViewBuilder
    private var content: some View {
        if let screen = ManageDemoScreen(rawValue: scene.rawValue) {
            manage(screen)
        } else {
            other
        }
    }

    @ViewBuilder
    private func manage(_ screen: ManageDemoScreen) -> some View {
        switch screen {
        case .herCalendar, .herCalendarUnread: DemoHerSensesHost(screen: screen, scene: .overview)
        case .herPhotos: DemoHerSensesHost(screen: screen, scene: .photos)
        case .herCalendarIntro: DemoHerSensesHost(screen: screen, scene: .calendarIntro)
        default: ManageDemoView(screen, senses: nil)
        }
    }

    @ViewBuilder
    private var other: some View {
        switch scene {
        case .main:
            DemoMainPage()
        case .chatEmpty:
            chat(DemoChatState())
        case .actionsDetail:
            approvalDetail(at: 0)
        case .actionsDetailFace:
            approvalDetail(at: 1)
        case .actionsApprovals:
            NavigationStack {
                ApprovalsView(model: .demo(), openThread: { _ in }) {}
            }
        case .actionsPrimer:
            PermissionPrimerView(permission: DeviceActionsModel.demoPermission, ask: {}, close: {})
                .himawariScreenBackground()
        case .actionsPrimerDenied:
            PermissionPrimerView(permission: DeviceActionsModel.demoDeniedPermission, ask: {}, close: {})
                .himawariScreenBackground()
        case .chat:
            chat(DemoChatFixtures.answered())
        case .chatMemoryNotice:
            chat(DemoChatFixtures.memoryNoticed())
                .environment(\.chatOpensMemoryBatch, { _ in })
        case .chatDeleteRounds:
            DemoDeletableChat()
        case .chatDeleteRealLength:
            DemoRealLengthDeletion()
        case .chatDeleteOffered:
            DemoDeletableChat(offersDeletion: true)
        case .chatPickRounds:
            DemoDeletableChat()
                .environment(\.chatStartsPicking, [DemoChatFixtures.middleRunId])
        case .chatProjectDone:
            chat(DemoChatFixtures.aboutProject(ProjectsDemo.done))
                .environment(\.chatProjectCard, ProjectsDemo.chatCard)
        case .chatProjectLacking:
            chat(DemoChatFixtures.aboutProject(ProjectsDemo.lacking))
                .environment(\.chatProjectCard, ProjectsDemo.chatCard)
        case .chatProjectLines:
            chat(DemoChatFixtures.aboutProject(ProjectsDemo.several))
                .environment(\.chatProjectCard, ProjectsDemo.chatCard)
        case .projectTalk:
            projectTalk(ProjectsDemo.led, DemoChatFixtures.projectTalk())
        case .projectTalkPlanning:
            projectTalk(ProjectsDemo.planning, DemoChatFixtures.projectTalkStarted())
        case .projectLineTalk:
            projectLineTalk(ProjectsDemo.draggingLine, DemoChatFixtures.projectLineTalk())
        case .projectLineTalkDone:
            projectLineTalk(ProjectsDemo.finishedLine, DemoChatFixtures.empty())
        case .chatProjectLed:
            chat(DemoChatFixtures.aboutProject(ProjectsDemo.led))
                .environment(\.chatProjectCard, ProjectsDemo.chatCard)
        case .chatProjectWorking:
            chat(DemoChatFixtures.aboutProject(ProjectsDemo.working))
                .environment(\.chatProjectCard, ProjectsDemo.chatCard)
        case .chatSkillSaved:
            chat(DemoChatFixtures.skillSaved())
                .environment(\.chatOpensSkill, { _ in })
        case .chatSoulChanged:
            chat(DemoChatFixtures.soulChanged())
                .environment(\.chatOpensSoul, {})
                .environment(\.chatUndoesSoul, { _ in })
        case .chatSoulOlder:
            chat(DemoChatFixtures.soulChanged(inUse: false))
                .environment(\.chatOpensSoul, {})
                .environment(\.chatUndoesSoul, { _ in })
        case .chatSkillOffers:
            chat(DemoChatFixtures.skillSaved(), draft: "/")
                .environment(\.chatNamableSkills, { DemoChatFixtures.namableSkills })
        case .chatSkillNamed:
            chat(DemoChatFixtures.skillSaved(), draft: NamedSkill.compose(DemoChatFixtures.namableSkills.first, text: ""))
        case .chatSkillSent:
            chat(DemoChatFixtures.skillNamed())
        case .chatOwed:
            chat(DemoChatFixtures.owed())
                .environment(\.chatOpensOwed, { _ in })
        case .chatRealLength:
            DemoFileNoteChat(DemoChatFixtures.realLength())
        case .chatWaiting:
            chat(DemoChatFixtures.waiting())
                .environment(\.chatOpensOwed, { _ in })
        case .chatHeld:
            chat(DemoChatFixtures.held())
        case .chatLive:
            DemoLiveChat()
        case .chatLiveSlow:
            DemoLiveChat(turns: 1, interval: DemoChatFixtures.slowInterval)
        case .chatLiveLong:
            DemoLiveChat(turns: 60, firstWords: .milliseconds(80))
        case .chatLiveTokens:
            DemoLiveChat(turns: 60, answer: DemoChatFixtures.tokenAnswer, characters: DemoChatFixtures.tokenCharacters, interval: DemoChatFixtures.tokenInterval, finishesLikeTheServer: true, layoutTakes: DemoChatFixtures.tokenLayoutOnASlowerPhone)
        case .chatArrivals:
            DemoArrivingChat()
        case .chatRounds:
            DemoRoundsChat()
        case .chatFruits:
            chat(DemoChatFixtures.fruitList())
        case .chatLongAnswer:
            chat(DemoChatFixtures.longTrip())
        case .chatQuotedWords:
            chat(DemoChatFixtures.quotedWords())
        case .chatMixedWords:
            chat(DemoChatFixtures.mixedWords())
        case .chatDrawings:
            chat(DemoChatFixtures.drawings())
        case .chatManyDrawings:
            chat(DemoChatFixtures.manyDrawings())
                #if os(iOS)
                .overlay(alignment: .topLeading) { DrawingMeter() }
                #endif
        case .chatMixedQuotes:
            chat(DemoChatFixtures.mixedQuotes())
        case .chatModelRefused:
            chat(DemoChatFixtures.modelRefused())
        case .chatModelQuotaUsedUp:
            chat(DemoChatFixtures.modelQuotaUsedUp())
        case .chatModelSubstituted:
            chat(DemoChatFixtures.modelSubstituted())
                .environment(\.chatOpensModels, {})
        case .chatFileChanges:
            ChatView(store: .demo(DemoChatFixtures.changedFile()), threadId: DemoChatFixtures.osakaThreadId, fileChanges: ChatFileChangesLink.make(store: FileChangesDemo.store()))
        case .chatAttachmentsTwo:
            chat(DemoChatFixtures.attachments(photos: 0))
        case .chatAttachmentsFour:
            chat(DemoChatFixtures.attachments(photos: 2))
        case .chatAttachmentsTen:
            chat(DemoChatFixtures.attachments(photos: 8))
        case .chatDeleteFiles:
            DemoHeldFileChat(deleting: true)
        case .chatDeleteFilesForGood:
            DemoHeldFileChat(deleting: true, losing: true)
        case .chatHeldFile:
            DemoHeldFileChat()
        case .chatFromLine:
            DemoChatFromLine()
        case .chatBookingCard:
            DemoBookingChat()
        case .chatSignUpCard:
            DemoBookingChat(actions: .demoSignUp(), asked: DemoChatFixtures.signUp())
        case .chatAppCard:
            DemoBookingChat(actions: .demoAppPage(named: false), asked: DemoChatFixtures.appPage())
        case .chatAppCardNamed:
            DemoBookingChat(actions: .demoAppPage(named: true), asked: DemoChatFixtures.appPage())
        case .chatLetter:
            chat(DemoChatFixtures.forwardedLetter()).modifier(OpensLetters(mailbox: MailboxDemo.store()))
        case .chatPaymentCard:
            DemoPaymentChat(changed: false)
        case .chatPaymentChanged:
            DemoPaymentChat(changed: true)
        case .chatFileNote:
            DemoFileNoteChat(DemoChatFixtures.fileNote())
        case .chatFileNotes:
            DemoFileNoteChat(DemoChatFixtures.fileNotes())
        case .jobsWaiting:
            DemoJobsChat(.waiting)
        case .jobsWorking:
            DemoJobsChat(.working)
        case .jobsQueued:
            DemoJobsChat(.queued)
        case .jobsFailed:
            DemoJobsChat(.failed)
        case .jobsFinished:
            DemoJobsChat(.finished)
        case .jobsSeveral:
            DemoJobsChat(.several)
        case .wordsJoined:
            DemoWordsChat(.joined)
        case .wordsSeparate:
            DemoWordsChat(.separate)
        case .wordsHeld:
            DemoWordsChat(.held)
        case .wordsJustDone:
            DemoWordsChat(.justDone)
        case .twoQuestions:
            DemoTwoQuestionsChat(.bothOnScreen)
        case .answerOutOfSight:
            DemoTwoQuestionsChat(.firstOutOfSight)
        case .answeredBelow:
            DemoTwoQuestionsChat(.secondAnsweredFirst)
        case .busyDay:
            DemoJobsChat(day: .busy)
        case .busyDayTasks:
            DemoTasksPage(.busy)
        case .waitingDay:
            DemoJobsChat(day: .waiting)
        case .waitingDayTasks:
            DemoTasksPage(.waiting)
        case .quietDay:
            DemoJobsChat(day: .quiet)
        case .quietDayTasks:
            DemoTasksPage(.quiet)
        case .manyDay:
            DemoJobsChat(day: .many)
        case .manyDayTasks:
            DemoTasksPage(.many)
        case .emptyDay:
            DemoJobsChat(day: .empty)
        case .emptyDayTasks:
            DemoTasksPage(.empty)
        case .lookHerPage:
            DemoWearing("cat") { ManageDemoView(.her, senses: nil) }
        case .lookFirst:
            DemoWearing("sunflower", firstMeeting: true) { DemoMainPage() }
        case .lookEmptyChat:
            DemoWearing("robot") { chat(DemoChatFixtures.empty()) }
        case .lookWorking:
            DemoWearing("cat") { chat(DemoChatFixtures.working(.readsMail)) }
        case .lookLockScreen:
            DemoWearing("fox") { DemoVoiceLockScreen(clock: DemoChatFixtures.now) }
        case .lookFromPhoto:
            DemoWearing("cat", drawing: .mug) { ManageDemoView(.her, senses: nil) }
        case .lookFromFace:
            DemoWearing("cat", drawing: .mug, photoProblem: .face) { ManageDemoView(.her, senses: nil) }
        case .lookRefused:
            DemoWearing("cat", drawing: .refused) { ManageDemoView(.her, senses: nil) }
        case .lookFirstFromPhoto:
            DemoWearing("sunflower", firstMeeting: true, drawing: .mug) { DemoMainPage() }
        case .lookMine:
            DemoWearing("mug", drawing: .mug) { ManageDemoView(.her, senses: nil) }
        case .chatHandOverLive:
            DemoHandOverChat()
        case .chatHandOverTakeOver:
            DemoHandOverChat(asksForPassword: false)
        case .chatHandOverStepMoves:
            DemoHandOverChat(stepLeavesWaiting: true)
        case .chatBrowserStarts:
            DemoBrowserStartsChat()
        case .chatMacCard:
            DemoMacChromeChat(away: false)
        case .chatMacAwayCard:
            DemoMacChromeChat(away: true)
        case .chatAccessCards:
            DemoAccessChat()
        case .chatPhoneAppCard:
            DemoPhoneAppChat()
        case .phoneAppLockScreen:
            DemoPhoneAppLockScreen()
        case .phoneAppSharing:
            DemoPhoneSharingPage()
        case .phoneAppAtWork:
            #if os(iOS)
            DemoPhoneAtWork { chat(DemoChatFixtures.working(.tapsThePhone)) }
            #else
            chat(DemoChatFixtures.working(.tapsThePhone))
            #endif
        case .phoneAppBesideAnother:
            #if os(iOS)
            DemoPhoneAtWork(besideStandby: true) { chat(DemoChatFixtures.working(.tapsThePhone)) }
            #else
            chat(DemoChatFixtures.working(.tapsThePhone))
            #endif
        case .phoneAppFinger:
            #if os(iOS)
            DemoFeltFinger()
            #else
            EmptyView()
            #endif
        case .chatSending:
            chat(DemoChatFixtures.sending())
        case .chatOffline:
            chat(DemoChatFixtures.offline())
        case .chatAnswering:
            chat(DemoChatFixtures.answering())
        case .chatWritingFile:
            chat(DemoChatFixtures.writingFile())
                .environment(\.chatStopRun, { _, _ in })
        case .chatOnYourMac:
            chat(DemoChatFixtures.bookingOnYourMac())
        case .chatOrdinaryStep:
            chat(DemoChatFixtures.ordinaryStep())
        case .chatAnsweringOffline:
            chat(DemoChatFixtures.answeringOffline())
        case .chatResultUnconfirmed:
            chat(DemoChatFixtures.resultUnconfirmed())
        case .chatFailedBeforeStarting:
            chat(DemoChatFixtures.failedBeforeStarting())
        case .chatPreparing:
            chat(DemoChatFixtures.preparing())
        case .chatThinking:
            chat(DemoChatFixtures.thinking())
        case .chatThinkingAbout:
            chat(DemoChatFixtures.thinking(about: "在比较周五下午几班去大阪的新干线"))
        case .chatOpening:
            chat(DemoChatFixtures.opening())
        case .chatAskingAgain:
            chat(DemoChatFixtures.askingAgain())
        case .chatStalled:
            chat(DemoChatFixtures.stalled())
        case .chatFormat:
            chat(DemoChatFixtures.formatted())
        case .chatFormatStreaming:
            chat(DemoChatFixtures.formattedStreaming())
        case .chatTable:
            chat(DemoChatFixtures.phraseTable())
        case .chatTableRecords:
            chat(DemoChatFixtures.laptopTable())
        case .chatRich:
            chat(DemoChatFixtures.rich())
        case .chatSelectText:
            chat(DemoChatFixtures.rich())
                .environment(\.chatOpensSelectText, "m2")
        case .chatCopied:
            chat(DemoChatFixtures.rich())
                .environment(\.chatShowsCopied, true)
        case .chatSentTimes:
            chat(DemoChatFixtures.answered())
                .environment(\.chatShowsSentTimes, true)
        case .chatEmptyFlower:
            chat(DemoChatFixtures.empty())
        case .backgroundEntry:
            DemoJobsChat(DemoChatFixtures.backgroundWork(), actions: .demo())
        case .backgroundNone:
            DemoJobsChat(DemoChatFixtures.backgroundWork(empty: true), actions: .demo(empty: true))
        case .backgroundReadingBack:
            DemoJobsChat(DemoChatFixtures.backgroundWorkReadingBack(), actions: .demo(empty: true))
                .environment(\.transcriptScrollsToTopAfter, 1)
        case .backgroundSheet:
            DemoTasksPage(state: DemoChatFixtures.backgroundWork())
        case .backgroundOwn:
            DemoTasksPage(state: DemoChatFixtures.ownBackgroundWork())
        case .backgroundOwnQuiet:
            NavigationStack {
                SubthreadPage(store: .demo(DemoChatFixtures.ownBackgroundWork()), subthreadId: DemoChatFixtures.backgroundOwnQuietId)
            }
        case .backgroundSubthread:
            subthread(DemoChatFixtures.backgroundFlightsId, opensExchanges: false)
        case .backgroundExchanges:
            subthread(DemoChatFixtures.backgroundFlightsId, opensExchanges: true)
        case .backgroundQuiet:
            NavigationStack {
                SubthreadPage(store: .demo(DemoChatFixtures.backgroundWork()), subthreadId: "thread-sub-0000000000000000000000000000000d")
            }
        case .taskRounds:
            NavigationStack {
                GroupedPage("") {
                    RoundDaySections(store: .demo(DemoChatFixtures.taskRounds()), threadId: DemoChatFixtures.osakaThreadId)
                }
            }
        case .taskRoundSplit:
            NavigationStack {
                RoundPage(store: .demo(DemoChatFixtures.taskRounds()), threadId: DemoChatFixtures.osakaThreadId, runId: DemoChatFixtures.splitRunId)
            }
        case .taskRoundPlain:
            NavigationStack {
                RoundPage(store: .demo(DemoChatFixtures.taskRounds()), threadId: DemoChatFixtures.osakaThreadId, runId: DemoChatFixtures.plainRunId)
            }
        case .stepJSON:
            DemoStepPage(.page)
        case .stepWords:
            DemoStepPage(.words)
        case .stepFailed:
            DemoStepPage(.failed)
        case .stepPhotos:
            DemoStepPage(.photos)
        case .stepPhotosElsewhere:
            DemoStepPage(.photosElsewhere)
        case .stepFiles:
            DemoStepPage(.files)
        case .stepMessages:
            DemoStepPage(.messages)
        case .stepMessagesAway:
            DemoStepPage(.messagesAway)
        case .stepResults:
            DemoStepResults()
        case .chatJSON:
            chat(DemoChatFixtures.json())
        case .onlineFileCard:
            DemoOnlineConsentChat(actions: .demoOnlineFile(), state: DemoChatFixtures.onlineConsent(asking: "看看图书馆有没有我想读的书", saying: "你的文件里有一份书单，我想拿它去图书馆网站上查。"))
        case .onlineSubmitCard:
            DemoOnlineConsentChat(actions: .demoOnlineSubmit(), state: DemoChatFixtures.onlineConsent(asking: "把刚才那张房租图做成网页，发到网上", saying: "网页做好了，发布前给你看一眼。"))
        case .onlineRound:
            NavigationStack {
                RoundPage(store: .demo(DemoChatFixtures.onlineComputer()), threadId: DemoChatFixtures.osakaThreadId, runId: DemoChatFixtures.onlineRoundRunId)
            }
        case .onlineComputer:
            NavigationStack {
                SubthreadPage(store: .demo(DemoChatFixtures.onlineComputer()), subthreadId: DemoChatFixtures.onlineComputerId)
            }
        case .onlineBlocked:
            NavigationStack {
                SubthreadPage(store: .demo(DemoChatFixtures.onlineComputer()), subthreadId: DemoChatFixtures.onlineBlockedId)
            }
        case .chatReplied:
            chat(DemoChatFixtures.replied())
        case .chatReplying:
            chat(DemoChatFixtures.answered())
                .environment(\.chatStartsReplyTo, "m2")
        case .chatOptions:
            chat(DemoChatFixtures.withOptions())
                .environment(\.chatChooseOption, { _, _, _ in })
        case .chatOptionsTwoCandidates:
            chat(DemoChatFixtures.withTwoCandidates())
                .environment(\.chatChooseOption, { _, _, _ in })
        case .chatOptionsUnreachable:
            chat(DemoChatFixtures.withOptions())
                .environment(\.chatChooseOption, { _, _, _ in throw URLError(.notConnectedToInternet) })
        case .chatOptionChosen:
            chat(DemoChatFixtures.optionChosen())
                .environment(\.chatChooseOption, { _, _, _ in })
        case .chatPhotoSending:
            chat(DemoChatFixtures.sendingPhoto(offline: false))
        case .chatPhotoOffline:
            chat(DemoChatFixtures.sendingPhoto(offline: true))
        case .chatAttach:
            chat(DemoChatFixtures.offline())
                .environment(\.chatOpensAttachSheet, true)
                .environment(\.chatReadsPhotoLibrary, false)
                .environment(\.chatStartsWithAttachments, DemoChatFixtures.chosenAttachments)
        case .composerWords:
            chat(DemoChatFixtures.answered(), draft: DemoChatFixtures.composerLine)
        case .composerLines:
            chat(DemoChatFixtures.answered(), draft: DemoChatFixtures.composerLines)
        case .composerDictating:
            chat(DemoChatFixtures.answered())
                .environment(\.chatStartsDictating, true)
        case .composerWorking:
            chat(DemoChatFixtures.writingFile(), draft: DemoChatFixtures.composerLine)
                .environment(\.chatStopRun, { _, _ in })
        case .composerFull:
            chat(DemoChatFixtures.answered(), draft: DemoChatFixtures.composerLine)
                .environment(\.chatStartsReplyTo, "m2")
                .environment(\.chatStartsWithAttachments, DemoChatFixtures.composerAttachments)
        case .composerKept:
            if let kept = try? FileLocalStore.applicationSupport(named: "himawari-demo-kept") {
                chat(DemoChatFixtures.answered(), keptIn: kept)
            }
        case .voiceEntry:
            DemoVoiceChat(moment: .entry)
        case .voiceConnecting:
            DemoVoiceChat(moment: .connecting)
        case .voiceCut:
            DemoVoiceChat(moment: .cut)
        case .voiceSomeoneElse:
            DemoVoiceChat(moment: .someoneElse)
        case .voiceWorking:
            DemoVoiceChat(moment: .working)
        case .voiceAsking:
            DemoVoiceChat(moment: .asking)
        case .voiceReconnecting:
            DemoVoiceChat(moment: .reconnecting)
        case .voiceLockScreen:
            DemoVoiceLockScreen(clock: DemoChatFixtures.now)
        case .voiceThinking:
            DemoVoiceChat(moment: .thinking)
        case .voiceToldToLeave:
            DemoVoiceChat(moment: .toldToLeave)
        case .voiceLongCall:
            DemoVoiceChat(moment: .longCall)
        case .voiceCamera:
            DemoVoiceChat(moment: .camera)
        case .voiceScreen:
            DemoVoiceChat(moment: .screen)
        case .chatPassword:
            DemoPasswordChat()
        case .chatPasswordHeld:
            DemoPasswordChat(written: "Blue7River")
        case .chatPasswordInside:
            DemoPasswordChat(written: "星の映画館的密码是Blue7River，看看有没有新券")
        case .chatPasswordCard:
            DemoPasswordChat.card(password: "Blue7River", kept: { _ in }, close: {})
        case .chatPasswordForFile:
            DemoPasswordForChat(use: PendingApproval.PasswordFor.file, asked: "看看这份工资单，这个月比上个月多了什么")
        case .chatPasswordForFileSaved:
            DemoPasswordForChat(use: PendingApproval.PasswordFor.file, asked: "这个月到手多少？", savedFits: true)
        case .chatPasswordForFileUnfit:
            DemoPasswordForChat(use: PendingApproval.PasswordFor.file, asked: "这个月到手多少？", savedFits: false)
        case .chatPasswordForVault:
            DemoPasswordForChat(use: PendingApproval.PasswordFor.vault, asked: "我想把图书馆网站的密码给你")
        case .passwordCardPage:
            PasswordCard(use: .page(host: "sign-in.example.com", fields: [.username, .password]), close: {}) { _ in nil }
        case .passwordCardByHand:
            PasswordCard(use: .vaultByHand, close: {}) { _ in nil }
        case .chatSteps:
            chat(DemoChatFixtures.answered())
                .environment(\.processStepsOpenAfter, 1)
        case .motionSheet:
            chat(DemoChatFixtures.answered())
                .environment(\.processStepsOpenAfter, 4)
        case .motionBeeWeb:
            chat(DemoChatFixtures.working(.searchesTheWeb))
        case .motionBeeMail:
            chat(DemoChatFixtures.working(.readsMail))
        case .motionBeeFile:
            chat(DemoChatFixtures.working(.editsAFile))
        case .motionBeeRound:
            DemoStepsChat()
        case .motionScroll:
            chat(DemoChatFixtures.longConversation())
                .environment(\.transcriptScrollsToTopAfter, 4)
        case .signIn:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost), path: [], quietAttempt: false)
        case .signInCode:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost), path: [.setupCode], quietAttempt: false)
        case .signInCodeInvalid:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost, setupProblem: .codeInvalid), path: [.setupCode], quietAttempt: false, typedCode: "K7QM-4XHP")
        case .signInCodeExpired:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost, setupProblem: .codeExpired), path: [.setupCode], quietAttempt: false, typedCode: "K7QM-4XHP")
        case .signInServer:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost), path: [], serverOpen: true, quietAttempt: false)
        case .signInNoPasskey:
            SignInView(model: .demo(.signedOut(.noPasskeyHere), host: DemoScene.demoHost), path: [], quietAttempt: false)
        case .browserOpening, .motionBrowserOpening:
            BrowserSightDemo.view(.opening)
        case .browserUnanswered:
            BrowserSightDemo.view(.unanswered)
        case .browserRefused:
            BrowserSightDemo.view(.refused)
        case .browserOnPhone:
            BrowserSightDemo.onPhone()
        case .chatPhoneCard:
            DemoPhoneCardChat()
        case .chatPhoneCardLater:
            DemoPhoneCardChat(overMonth: true, callsLater: true)
        case .phoneLive:
            PhoneCallDemo.view(.talking)
        case .phoneLiveQuestion:
            PhoneCallDemo.view(.question)
        case .phoneLiveSpeaking:
            PhoneCallDemo.view(.speaking)
        case .phoneLockScreen:
            DemoPhoneLockScreen(clock: DemoChatFixtures.now)
        case .browserSlider:
            BrowserSliderDemo.view()
        case .browserWorking:
            BrowserSightDemo.view(.working)
        case .handoverTyping:
            HandoverDemo.sheet(.typing)
        case .handoverTooMany:
            HandoverDemo.sheet(.tooMany)
        case .handoverEntryOff:
            HandoverDemo.sheet(.entryOff)
        case .handoverRemoved:
            HandoverDemo.sheet(.removed)
        case .handoverUnpaired:
            HandoverDemo.sheet(.unpaired)
        case .handoverAppLanguage:
            HandoverDemo.sheet(.appLanguage)
        case .handoverSaidBefore:
            HandoverDemo.sheet(.saidBefore)
        case .handoverFirstTimeOnASite:
            HandoverDemo.sheet(.firstTimeOnASite)
        case .handoverExportedChat:
            HandoverDemo.sheet(.exportedChat)
        case .safariGuide:
            HandoverDemo.entry(.safariGuide)
        case .safariOn:
            HandoverDemo.entry(.safariOn)
        case .shareEntry:
            HandoverDemo.entry(.shareOn)
        case .signInRemoved:
            SignInView(model: .demo(.signedOut(.removed), host: DemoScene.demoHost), path: [], quietAttempt: false)
        case .accountClosing:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost, account: .demoClosing(erasing: false)), path: [], quietAttempt: false)
        case .accountErasing:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost, account: .demoClosing(erasing: true)), path: [], quietAttempt: false)
        case .accountErased:
            SignInView(model: .demo(.signedOut(nil), host: DemoScene.demoHost, account: .demoErased(), accountErased: true), path: [], quietAttempt: false)
        case .sensesOverview:
            DemoSensesHost(scene: .overview)
        case .sensesIntro:
            DemoSensesHost(scene: .intro)
        case .sensesSystemPrompt:
            DemoSensesHost(scene: .systemPrompt)
        case .sensesDetail:
            DemoSensesHost(scene: .detail)
        case .sensesDenied:
            DemoSensesHost(scene: .denied)
        case .sensesCalendarOff:
            DemoSensesHost(scene: .calendarOff)
        case .sensesHealth:
            DemoSensesHost(scene: .health)
        case .sensesHealthOff:
            DemoSensesHost(scene: .healthOff)
        case .sensesHealthPermission:
            DemoSensesHost(scene: .healthPermission)
        case .sensesHealthUsed:
            DemoHealthUsedHost()
        case .deletePerception:
            DemoPerceptionDeletionHost(segment: .episodes, episode: nil)
        case .deletePerceptionDays:
            DemoPerceptionDeletionHost(segment: .days, episode: nil)
        case .deletePerceptionEpisode:
            DemoPerceptionDeletionHost(segment: .episodes, episode: "episode:00000000000000000000000000000002")
        case .vaultPayments, .vaultNoPayments, .vaultFiles, .vaultNoFiles:
            EmptyView()
        case .herPhotos, .herPhoneFolders, .herPhoneFolder, .herMacMessages, .herMacFolders, .herOfferedApps, .herAppClient, .herAppUnheard:
            EmptyView()
        case .herDeveloperStepTools, .herDeveloperStepToolsMerged:
            EmptyView()
        case .listenIntro, .listenIntroDenied, .listenEnroll, .listenLive, .listenInterrupted, .listenStopped, .standbyLockScreen:
            ListenDemoScene(scene: scene)
        case .herPhone, .herPhoneOff, .herPhoneCalls, .herPhoneCallsEmpty, .herPhoneCall, .herPhoneMessage, .herPhoneShops, .herPhoneShopsEmpty, .herPhoneLimit, .herNoPhone:
            EmptyView()
        case .memory, .memoryWithoutRules, .memoryTopic, .memoryPaused, .memoryDetail, .memoryEdit, .deviceAbilities, .her, .herSettings, .herApprovals, .herWaiting, .herApprovalFromPush, .herApprovalsOffline, .herApprovalsRefused, .herApprovalsUnread, .herAgent, .herAgentMemories, .herCalendar, .herCalendarIntro, .herCalendarUnread, .herReminders, .herPersonalization, .herVoice, .herDataAndApps, .herConnectAgent, .herGmail, .herApp, .herChatApp, .herChatAppSetup, .herYourData, .herDevices, .herNotifications, .herAllowances, .herAllowancesEmpty, .herAllowance, .memoryVersions, .memoryTrash, .memoryTidyUps, .memoryBatch, .memorySources, .memoryFromFile, .memoryFromMail, .memoryFile, .memoryRecheck, .herAbout, .herAboutRecallPickSlow, .herAboutProcessorBusy, .herAboutModelDown, .herTimers, .herTimersEmpty, .herTimersReminders, .herTimerRecurring, .herTimerReminder, .herTimerPaused, .herTimerCondition, .herTimersConditionDone, .herNoTimers, .herMailbox, .herMailboxOff, .herMailboxReceived, .herMailboxEmpty, .herMailboxForwarded, .herMailboxStranger, .herMailboxSent, .herMailboxLetterSent, .herMailboxSignature, .herMailboxReceiveOnly, .herMailboxAccounts, .herMailboxNoAccounts, .herMailboxAccount, .herNoMailbox, .herTransfer, .herImportPreview, .herServerStatus, .herServerStatusModelDown, .herServerStatusMemoryStopped, .herMemoryBackground, .herMemoryBackgroundBacklog, .herMemoryBackgroundRetry, .herMemoryBackgroundStopped, .herDeveloper, .herNoDeveloper, .herDeveloperFailed, .herDeveloperFirstText, .herDeveloperApp, .herDeveloperHang, .herDeveloperMemory, .herDeveloperMemoryClean, .herDeveloperRun, .herDeveloperStep, .herDeveloperStepMaterials, .herDeveloperCache, .herDeveloperCacheClean, .herDeveloperMiss, .herDeveloperMissCall, .herDeveloperMoney, .herDeveloperServer, .herDeveloperCalm, .herDeveloperFirstTextFew, .herDeveloperRunSent, .herDeveloperRuns, .herDeveloperProactive, .herDeveloperErrands, .herDeveloperJobs, .herDeveloperRecall, .herDeveloperChanges, .herDeveloperToolError, .herDeveloperToolErrorNone, .herName, .herModel, .herModelRefused, .herFiles, .herFilesPhotos, .herFilesWorking, .herFileInfo, .herProjects, .herWithProjects, .herProjectDone, .herProjectLacking, .herProjectWorking, .herProjectOutput, .herProjectChanges, .herProjectLines, .herProjectLineAsking, .herProjectLineReady, .herProjectPlan, .herProjectPlanEmpty, .herAppearance, .herBubbleColor, .herDoneActions, .herDoneActionsEmpty, .herDoneActionUndo, .herDoneActionTry, .herDoneActionSent, .herDoneActionChanged, .herFileVersions, .herFileChanges, .herFileChangesImage, .herFileChangesTooLarge, .herDoneActionBatch, .herDoneActionMemory, .herDoneActionFile, .herExport, .herExportFailed, .herExportReady, .herSkills, .herSkill, .herSkillBundled, .herSkillVersions, .herSkillChanges, .herModelAutomatic, .herModelRefusedList, .herModelJobs, .herModelJobsUnexamined, .herModelJob, .herSkillTrial, .herSkillTrialWork, .herSkillImport, .herSkillPackage, .herSoul, .herSoulTooLong, .herSoulProposal, .herSoulVersions, .herSoulVersion, .herOwed, .herOwedReady, .herOwedThing, .herOwedThingReady, .herOwedPast, .herWithOwed, .herChatTrash, .herChatTrashEmpty, .herChatTrashRealLength, .herTrashedChat, .herChatDays, .herChatDaysEmpty, .herOwedWaiting, .herDeleteAccount:
            EmptyView()
        }
    }

    private func approvalDetail(at index: Int) -> some View {
        let actions = DeviceActionsModel.demo()
        return NavigationStack {
            ApprovalDetailView(model: actions, approval: actions.pending[index], openThread: { _ in }) {}
        }
    }

    private func subthread(_ id: String, opensExchanges: Bool) -> some View {
        NavigationStack {
            SubthreadPage(store: .demo(DemoChatFixtures.backgroundWork()), subthreadId: id, exchangesOpen: opensExchanges)
        }
    }

    private func projectTalk(_ projectId: String, _ state: DemoChatState) -> some View {
        NavigationStack {
            ProjectsDemo.talkPage(projectId) { _, words in insidePage(state, words) }
        }
    }

    private func projectLineTalk(_ threadId: String, _ state: DemoChatState) -> some View {
        NavigationStack {
            ProjectsDemo.lineTalkPage(threadId) { _, words in insidePage(state, words) }
        }
    }

    private func insidePage(_ state: DemoChatState, _ words: ProjectChatWords) -> AnyView {
        AnyView(
            chat(state).insidePage(words) {}
        )
    }

    private func chat(_ state: DemoChatState, draft: String = "", keptIn local: LocalStore = MemoryLocalStore()) -> some View {
        DemoChatPage(state: state, draft: draft, keptIn: local)
            .environment(\.chatAttachLimits, .demo)
    }
}

extension AttachmentLimits {
    static let demo = AttachmentLimits(imageCharacters: 2_000_000, perMessage: 10, messageCharacters: 400_000, fileBytes: 209_715_200, chunkBytes: 786_048)
}

struct DemoFileNoteChat: View {
    @State private var files = FileChangesDemo.store()
    @State private var doneActions = FileChangesDemo.noteDoneActions()
    private let state: DemoChatState

    init(_ state: DemoChatState) {
        self.state = state
    }

    var body: some View {
        ChatView(store: .demo(state), threadId: DemoChatFixtures.osakaThreadId, openHerPage: {}, fileChanges: ChatFileChangesLink.make(store: files, doneActions: doneActions))
    }
}

struct DemoWearing<Page: View>: View {
    @State private var looks: Looks
    private let staging: LookStaging
    private let page: Page

    init(
        _ look: String,
        firstMeeting: Bool = false,
        drawing: DemoDrawing? = nil,
        photoProblem: LookProblem? = nil,
        @ViewBuilder page: () -> Page
    ) {
        _looks = State(initialValue: .demo(wearing: look, firstMeeting: firstMeeting, drawing: drawing))
        staging = LookStaging(finder: StagedLookFinder(problem: photoProblem), lens: StagedLookFinder.photo)
        self.page = page()
    }

    var body: some View {
        page
            .environment(\.looks, looks)
            .environment(\.lookStaging, staging)
    }
}

struct DemoMainPage: View {
    @State private var model = AppModel.demo(.active)
    @State private var chat = ChatStore.demo(DemoChatFixtures.answered())
    @State private var actions = DeviceActionsModel.demo()

    var body: some View {
        MainShell(model: model, chat: chat, actions: actions, threadId: DemoChatFixtures.osakaThreadId)
    }
}

struct DemoChatPage: View {
    @State private var store: ChatStore

    init(state: DemoChatState, draft: String, keptIn local: LocalStore) {
        let store = ChatStore.demo(state, keptIn: local)
        store.drafts.add(draft, to: DemoChatFixtures.osakaThreadId)
        _store = State(initialValue: store)
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatTryAgain, { [store] _, runId in await store.demoTryAgain(runId) })
    }
}

struct DemoHeldFileChat: View {
    @State private var store: ChatStore
    @State private var actions: DeviceActionsModel
    @State private var files: OwnerFilesStore

    init(deleting: Bool = false, losing: Bool = false) {
        _store = State(initialValue: .demo(deleting ? DemoChatFixtures.deletingFiles() : DemoChatFixtures.heldFile()))
        _actions = State(initialValue: deleting ? .demoHeldDeletion() : .demoHeldFile())
        _files = State(initialValue: deleting ? FileChangesDemo.heldDeletionStore(losing: losing) : FileChangesDemo.heldStore())
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, actions.runsToShow)
            .environment(\.heldFileStore, files)
    }
}

struct DemoDeletableChat: View {
    private let offersDeletion: Bool
    @State private var store: ChatStore
    @State private var gone = Set<String>()
    @State private var removals = 0
    private let client = ChatDeletionClient.demo()

    init(offersDeletion: Bool = false) {
        self.offersDeletion = offersDeletion
        _store = State(initialValue: ChatStore.demo(DemoChatFixtures.severalRounds(offersDeletion: offersDeletion)))
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatRoundDeletion, deletion)
    }

    private var deletion: ChatRoundDeletion {
        let real = ChatRoundDeletionLink.make(client: client)
        return ChatRoundDeletion(
            sheet: { pick, chooseMore, close, deleted in
                real.sheet(pick, chooseMore, close) { rounds in
                    let messages = store.messages(in: DemoChatFixtures.osakaThreadId)
                    let picked = messages.filter { rounds.pick.messageIds.contains($0.messageId) }
                    read(without: gone.union(picked.map(ChatRounds.id)))
                    deleted(rounds)
                }
            },
            putBack: { deletionId in
                try await real.putBack(deletionId)
                read(without: [])
            }
        )
    }

    private func read(without rounds: Set<String>) {
        gone = rounds
        removals += 1
        let state = DemoChatFixtures.severalRounds(removals: removals, without: rounds, offersDeletion: offersDeletion)
        Task { await store.demoRead(state) }
    }
}

struct DemoRealLengthDeletion: View {
    @State private var deleting = true
    private let pick = DemoChatFixtures.realLengthPick()

    var body: some View {
        DemoFileNoteChat(DemoChatFixtures.realLength())
            .sheet(isPresented: $deleting) {
                ChatRoundDeletionLink.make(client: .demoRealLength()).sheet(pick, {}, { deleting = false }, { _ in deleting = false })
            }
    }
}

struct DemoChatFromLine: View {
    @State private var actions = DeviceActionsModel.demoAskedInLine()

    var body: some View {
        ChatView(store: .demo(DemoChatFixtures.fromLine()), threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, Set(actions.pending.map(\.intent.runId)))
    }
}

struct DemoPhoneCardChat: View {
    @State private var actions: DeviceActionsModel

    init(overMonth: Bool = false, callsLater: Bool = false) {
        _actions = State(initialValue: .demoPhoneCard(runId: DemoChatFixtures.phoneCardRunId, overMonth: overMonth, callsLater: callsLater))
    }

    var body: some View {
        ChatView(store: .demo(DemoChatFixtures.phoneCard()), threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, Set(actions.pending.map(\.intent.runId)))
            .opensPhoneCalls(PhoneCallDemo.door(.talking))
    }
}

struct DemoBookingChat: View {
    @State private var actions: DeviceActionsModel
    private let asked: DemoChatState

    init(actions: DeviceActionsModel = .demoBooking(), asked: DemoChatState = DemoChatFixtures.booking()) {
        _actions = State(initialValue: actions)
        self.asked = asked
    }

    var body: some View {
        ChatView(store: .demo(asked), threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, Set(actions.pending.map(\.intent.runId)))
    }
}

struct DemoStepsChat: View {
    static let stepTakes: Duration = .seconds(5)
    static let restsFor: Duration = .seconds(10)

    @State private var chat = ChatStore.demo(DemoChatFixtures.working(.searchesTheWeb))

    var body: some View {
        ChatView(store: chat, threadId: DemoChatFixtures.osakaThreadId)
            .task {
                while !Task.isCancelled {
                    for step in DemoChatFixtures.Working.round {
                        DemoChatFixtures.goOn(with: step, in: chat)
                        try? await Task.sleep(for: Self.stepTakes)
                        guard !Task.isCancelled else { return }
                    }
                    DemoChatFixtures.goOn(with: nil, in: chat)
                    try? await Task.sleep(for: Self.restsFor)
                }
            }
    }
}

struct DemoOnlineConsentChat: View {
    let state: DemoChatState
    @State private var actions: DeviceActionsModel

    init(actions: DeviceActionsModel, state: DemoChatState) {
        self.state = state
        _actions = State(initialValue: actions)
    }

    var body: some View {
        ChatView(store: .demo(state), threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, Set(actions.pending.map(\.intent.runId)))
    }
}

private struct DemoApprovalCards: ViewModifier {
    let actions: DeviceActionsModel

    func body(content: Content) -> some View {
        content.environment(\.chatApprovalCard, { [actions] runId, openList, _ in
            AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
        })
    }
}

struct DemoJobsChat: View {
    @State private var store: ChatStore
    @State private var actions: DeviceActionsModel
    @State private var sheet: HerSheet?
    private let day: DemoDay

    init(day: DemoDay) {
        self.init(DemoChatFixtures.day(day), actions: day.actions, day: day)
    }

    init(_ scene: DemoChatFixtures.Jobs) {
        self.init(DemoChatFixtures.jobs(scene), actions: .demoOpensSite(runId: DemoChatFixtures.sitesRunId, waiting: scene == .waiting || scene == .several))
    }

    init(_ state: DemoChatState, actions: DeviceActionsModel, day: DemoDay = .full) {
        self.day = day
        let store = ChatStore.demo(state)
        store.demoNow = DemoChatFixtures.now
        _store = State(initialValue: store)
        _actions = State(initialValue: actions)
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId, openHerPage: { sheet = HerSheet(opening: nil) }, openTasks: { sheet = HerSheet(opening: HerOpening(.tasks)) })
            .environment(\.chatAwaitingOwner, actions.waitingCount)
            .environment(\.chatOwedReady, day.readyToAsk)
            .modifier(DemoApprovalCards(actions: actions))
            .environment(\.chatApprovalRuns, waiting)
            .environment(\.chatStopRun, { [store] _, run in store.demoStop(run.runId) })
            .environment(\.chatStopBackground, { [store] threadId, matter in store.demoStopBackground(threadId, matter: matter) })
            .sheet(item: $sheet) { asked in
                ManageDemoView(opening: asked.opening, work: .inChat(store, threadId: DemoChatFixtures.osakaThreadId) { sheet = nil }, actions: actions, day: day) { sheet = nil }
                    .modifier(DemoApprovalCards(actions: actions))
                    .environment(\.chatStopRun, { [store] _, run in store.demoStop(run.runId) })
                    .environment(\.chatStopBackground, { [store] threadId, matter in store.demoStopBackground(threadId, matter: matter) })
            }
            .environment(\.chatTryAgain, { [store] _, runId in await store.demoTryAgain(runId) })
    }

    private var waiting: Set<String> {
        let ended = Set((store.details[DemoChatFixtures.osakaThreadId]?.runs ?? []).filter(\.hasEnded).map(\.runId))
        return Set(actions.pending.map(\.intent.runId)).subtracting(ended)
    }
}

struct DemoWordsChat: View {
    @State private var store: ChatStore

    init(_ scene: DemoChatFixtures.Words) {
        _store = State(initialValue: .demo(DemoChatFixtures.words(scene)))
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatPlaceWords, { [store] _, messageId, jobRunId in await store.demoPlaceWords(messageId, changing: jobRunId) })
    }
}

struct DemoTwoQuestionsChat: View {
    private static let firstAnswerAfter = Duration.seconds(2)
    let scene: DemoChatFixtures.TwoQuestions
    @State private var store: ChatStore

    init(_ scene: DemoChatFixtures.TwoQuestions) {
        self.scene = scene
        _store = State(initialValue: .demo(DemoChatFixtures.twoQuestions(scene)))
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .task {
                guard scene != .secondAnsweredFirst else { return }
                try? await Task.sleep(for: Self.firstAnswerAfter)
                if !Task.isCancelled { DemoChatFixtures.finishTheFirstAnswer(store) }
            }
    }
}

struct DemoPaymentChat: View {
    @State private var chat: ChatStore
    @State private var actions: DeviceActionsModel

    init(changed: Bool) {
        let page = DemoLivePage()
        let chat = ChatStore.demo(DemoChatFixtures.payment())
        chat.demoBrowserLive = { _, _ in DemoLiveChannel(page: page) }
        _chat = State(initialValue: chat)
        _actions = State(initialValue: .demoPayment(runId: DemoChatFixtures.paymentRunId, changed: changed))
    }

    var body: some View {
        ChatView(store: chat, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, Set(actions.pending.map(\.intent.runId)))
    }
}

struct DemoMacChromeChat: View {
    let away: Bool
    @State private var actions: DeviceActionsModel

    init(away: Bool) {
        self.away = away
        _actions = State(initialValue: .demoMacChrome(away: away))
    }

    var body: some View {
        ChatView(store: .demo(DemoChatFixtures.macChrome(away: away)), threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, Set(actions.pending.map(\.intent.runId)))
    }
}

struct DemoAccessChat: View {
    @State private var actions = DeviceActionsModel.demoAccess(runIds: DemoChatFixtures.accessRunIds)

    var body: some View {
        ChatView(store: .demo(DemoChatFixtures.accessCards()), threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, actions.runsToShow)
    }
}

struct DemoPhoneAppChat: View {
    @State private var actions = DeviceActionsModel.demoPhoneApp()

    var body: some View {
        ChatView(store: .demo(DemoChatFixtures.phoneApp()), threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatApprovalCard, { [actions] runId, openList, _ in
                AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
            })
            .environment(\.chatApprovalRuns, Set(actions.pending.map(\.intent.runId)))
    }
}

struct DemoLiveChat: View {
    @State private var store: ChatStore

    init(turns: Int = 12, firstWords: Duration = .milliseconds(600), answer: String = DemoChatFixtures.liveAnswer, characters: Int? = nil, interval: Duration = DemoChatFixtures.liveInterval, finishesLikeTheServer: Bool = false, layoutTakes: Duration = .zero) {
        AnswerLayoutBench.streamingLayoutTakes = layoutTakes
        let store = ChatStore.demo(DemoChatFixtures.scrollLoad(.realistic, turns: turns))
        store.demoSend = { [weak store] said in
            guard let store else { return }
            await DemoChatFixtures.liveTurn(store, said: said, firstWords: firstWords, answer: answer, characters: characters, interval: interval, finishesLikeTheServer: finishesLikeTheServer)
        }
        _store = State(initialValue: store)
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
    }
}

struct DemoPasswordChat: View {
    @State private var store: ChatStore

    init(written: String = "") {
        let store = ChatStore.demo(DemoChatFixtures.answered())
        store.demoSend = { [weak store] said in
            guard let store else { return }
            await DemoChatFixtures.liveTurn(store, said: said, firstWords: .milliseconds(200), answer: "收到。", characters: nil, interval: DemoChatFixtures.liveInterval, finishesLikeTheServer: false)
        }
        _ = store.drafts.draft(in: DemoChatFixtures.osakaThreadId).holdBack(written)
        _store = State(initialValue: store)
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatKeepsSecret) { AnyView(Self.card(password: $0, kept: $1, close: $2)) }
    }

    static func card(password: String, kept: @escaping @MainActor (PasswordSaid) -> Void, close: @escaping @MainActor () -> Void) -> some View {
        PasswordCard(use: .vault, password: password, close: close) { _ in
            kept(PasswordSaid(outcome: .saved, inChat: false))
            return nil
        }
    }
}

struct DemoRoundsChat: View {
    @State private var store = ChatStore.demo(DemoChatFixtures.scrollLoad(.realistic, turns: 60))

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .task { await DemoChatFixtures.rounds(store) }
    }
}

struct DemoArrivingChat: View {
    @State private var store = ChatStore.demo(DemoChatFixtures.scrollLoad(.realistic, turns: 60))

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .task { await DemoChatFixtures.arriveEvery(store) }
    }
}

struct DemoHerSensesHost: View {
    private let screen: ManageDemoScreen
    @State private var senses: SensesModel

    init(screen: ManageDemoScreen, scene: DemoSensesScene) {
        self.screen = screen
        _senses = State(initialValue: DemoSensesService.scene(scene, now: DemoChatFixtures.now).model)
    }

    var body: some View {
        ManageDemoView(screen, senses: HerSenses(senses))
    }
}

struct DemoSensesHost: View {
    @State private var demo: (model: SensesModel, opening: SenseItem?, opensAutomatically: Bool)

    init(scene: DemoSensesScene) {
        _demo = State(initialValue: DemoSensesService.scene(scene, now: DemoChatFixtures.now))
    }

    var body: some View {
        ManageDemoView(senses: HerSenses(demo.model), opening: demo.opening)
        .environment(\.senseOpensAutomatically, demo.opensAutomatically)
        .task { await demo.model.refresh() }
    }
}

struct DemoHealthUsedHost: View {
    @State private var model: AppModel
    @State private var chat: ChatStore

    init() {
        let model = AppModel.demo(.active)
        let chat = ChatStore.demo(DemoChatFixtures.longConversation())
        model.useDemoSenses(DemoSensesService.scene(.health, now: DemoChatFixtures.now).model, chat: chat)
        _model = State(initialValue: model)
        _chat = State(initialValue: chat)
    }

    var body: some View {
        MainShell(model: model, chat: chat, actions: .demo(), threadId: DemoChatFixtures.osakaThreadId, herOpen: true)
    }
}

struct DemoPerceptionDeletionHost: View {
    @State private var model: PerceptionDeletionModel
    private let episode: String?

    init(segment: PerceptionDeletionSegment, episode: String?) {
        let model = PerceptionDeletionModel(senses: DemoSensesService.scene(.overview, now: DemoChatFixtures.now).model)
        model.segment = segment
        _model = State(initialValue: model)
        self.episode = episode
    }

    var body: some View {
        PerceptionDeletionView(model: model, opening: episode, close: {})
    }
}

struct ListenDemoScene: View {
    let scene: DemoScene

    static let clock = Date(timeIntervalSince1970: 1_794_468_600)
    static let listeningSince = clock.addingTimeInterval(-(45 * 60 + 12))

    private var listening: ListenLiveState {
        ListenLiveState(phase: .listening, startedAt: Self.listeningSince, source: .deviceMicrophone)
    }

    var body: some View {
        switch scene {
        case .listenIntro:
            ListenSheetChrome {
                ListenIntroView(onStart: {}, onLater: {})
            }
            .background(Color.hmBackground)
        case .listenIntroDenied:
            ListenSheetChrome {
                ListenIntroView(failure: .microphone, onStart: {}, onLater: {})
            }
            .background(Color.hmBackground)
        case .listenEnroll:
            ListenSheetChrome {
                VoiceprintEnrollView(
                    progress: EnrollmentProgress(index: 1, total: 3, prompt: ListenText.enrollmentPrompts()[1], levels: Array(VoiceLevels.resting.prefix(27))),
                    onClose: {},
                    onLater: {}
                )
            }
            .background(Color.hmBackground)
        case .listenLive:
            liveToday
        case .listenInterrupted:
            lockScreen(time: Self.clock) {
                let text = ListenNoticeText.of(.pausedTapToContinue, policy: .designed, now: Self.clock)
                LockNotificationCard(title: text.title, body: text.body, when: ListenText.nowLabel, actions: [ListenNoticeText.continueAction])
            }
        case .listenStopped:
            lockScreen(time: Self.clock) {
                VStack(spacing: 8) {
                    let limit = ListenNoticeText.of(.stopped(.dailyAudioLimit, resumesAt: Calendar.current.startOfDay(for: Self.clock.addingTimeInterval(86_400))), policy: .designed, now: Self.clock)
                    LockNotificationCard(title: limit.title, body: limit.body, when: ListenText.nowLabel, actions: [])
                    let battery = ListenNoticeText.of(.downgraded(.batteryLow), policy: .designed, now: Self.clock)
                    LockNotificationCard(title: battery.title, body: battery.body, when: Self.clock.addingTimeInterval(-25 * 60).formatted(date: .omitted, time: .shortened), actions: [])
                }
            }
        case .standbyLockScreen:
            lockScreen(time: Self.clock) {
                VStack(spacing: DesignTokens.Size.rowGap) {
                    standbyCard(StandbyLiveState(.waiting, call: nil, ears: true))
                    standbyCard(StandbyLiveState(.talking, call: .speaking, ears: true))
                    standbyCard(nil)
                }
            }
        default:
            EmptyView()
        }
    }

    private func standbyCard(_ state: StandbyLiveState?) -> some View {
        StandbyCard(state: state) { Button(StandbyText.resume) {} }
            .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
    }

    private var liveToday: some View {
        ZStack(alignment: .topLeading) {
            Color.hmBackground.ignoresSafeArea()
            RadialGradient(colors: [Color.hmGlow, .clear], center: UnitPoint(x: 0, y: 20 / 844), startRadius: 0, endRadius: 340)
                .ignoresSafeArea()
            ListenIslandCompact(state: listening, now: Self.clock)
                .padding(.horizontal, 12)
                .listenIslandPreviewSurface()
                .offset(x: 96, y: 11)
            ListenLockBanner(state: listening, now: Self.clock) { label in Button {} label: { label } } stop: { label in Button {} label: { label } }
                .listenBannerPreviewSurface()
                .offset(x: 12, y: 62)
        }
        .ignoresSafeArea()
    }

    private func lockScreen<Content: View>(time: Date, @ViewBuilder content: () -> Content) -> some View {
        LockScreenBackdrop(content: content)
    }
}

private struct DemoTasksPage: View {
    private let day: DemoDay
    @State private var store: ChatStore
    @State private var actions: DeviceActionsModel

    init(_ day: DemoDay) {
        self.init(state: DemoChatFixtures.day(day), day: day)
    }

    init(state: DemoChatState, day: DemoDay = .full) {
        self.day = day
        let store = ChatStore.demo(state)
        store.demoNow = DemoChatFixtures.now
        _store = State(initialValue: store)
        _actions = State(initialValue: day.actions)
    }

    var body: some View {
        ManageDemoView(opening: HerOpening(.tasks), work: .inChat(store, threadId: DemoChatFixtures.osakaThreadId) {}, actions: actions, day: day)
            .environment(\.chatStopBackground, { [store] threadId, matter in
                store.demoStopBackground(threadId, matter: matter)
            })
    }
}

private extension DemoChatFixtures {
    static func day(_ kind: DemoDay) -> DemoChatState {
        switch kind {
        case .full: backgroundWork()
        case .busy: day(jobs: 2, finished: true)
        case .waiting: day(jobs: 1, finished: true)
        case .many: day(jobs: 0, finished: true)
        case .quiet, .empty: day(jobs: 0, finished: false)
        }
    }
}

#endif

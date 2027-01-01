import type { AgentId, DeploymentId, OwnerId } from "@himawari-agent/domain";
import type { ApplePushConfiguration } from "./apple-push.js";
import type { DeviceConfiguration } from "./device-limits.js";
import type { JudgmentPlanLimit, JudgmentsConfiguration } from "./judgment.js";
import type { PerceptionConfiguration } from "./perception.js";
import type { WebProviderId } from "./web-providers.js";

export interface SecretReferenceDescriptor {
  readonly ref: string;
  readonly version: string;
  readonly purpose: string;
  readonly scope: string;
}

export interface ModelCostDescriptor {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export const MODEL_GATEWAYS = ["magpie", "opencode-go", "openai-compatible"] as const;
export type ModelGatewayKind = (typeof MODEL_GATEWAYS)[number];
export const DEFAULT_MODEL_GATEWAY: ModelGatewayKind = "magpie";

interface ConfiguredModelDescriptorBase {
  readonly ref: string;
  readonly provider: string;
  readonly model: string;
  readonly version: string;
  readonly disclosure: "local_only" | "trusted_remote" | "external_remote";
  readonly secretRef: string | null;
  readonly capabilities: readonly string[];
  readonly cost: ModelCostDescriptor;
}

interface ConfiguredGenerationModelDescriptorBase extends ConfiguredModelDescriptorBase {
  readonly role: "primary";
  readonly priority: number;
  readonly name: string;
}

export interface ConfiguredCompletionsGenerationModelDescriptor
  extends ConfiguredGenerationModelDescriptorBase {
  readonly api: "openai-completions";
  readonly nativeApi?: "anthropic-messages";
  readonly reasoning: boolean;
  readonly reasoningRequired?: boolean;
  readonly thinkingLevels?: readonly string[];
  readonly input: readonly ("text" | "image")[];
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly baseUrl?: string;
  readonly gateway?: ModelGatewayKind;
}

export interface ConfiguredEmbeddingModelDescriptor extends ConfiguredModelDescriptorBase {
  readonly role: "embedding";
  readonly dimensions: number;
  readonly artifactSha256?: string;
}

export type ConfiguredModelDescriptor =
  | ConfiguredCompletionsGenerationModelDescriptor
  | ConfiguredEmbeddingModelDescriptor;

export interface ConfiguredMemoryDescriptor {
  readonly version: string;
  readonly storagePath: string;
  readonly dimensions: number;
  readonly minimumSimilarity?: number;
  readonly toolResultShare?: number;
  readonly retrieval?: ConfiguredMemoryRetrieval;
  readonly write?: ConfiguredMemoryWrite;
  readonly dream?: ConfiguredMemoryDream;
  readonly cascade?: ConfiguredMemoryCascade;
  readonly background?: ConfiguredMemoryBackground;
}

export interface ConfiguredMemoryBackground {
  readonly checkEveryMs?: number;
  readonly firstRetryMs?: number;
  readonly longestRetryMs?: number;
  readonly lateAfterChecks?: number;
}

export interface ConfiguredMemoryCascade {
  readonly enabled?: boolean;
  readonly maximumDepth?: number;
  readonly maximumDerived?: number;
  readonly maximumRelated?: number;
  readonly requestsPerPass?: number;
  readonly maximumOutputTokens?: number;
  readonly requestTimeoutMs?: number;
}

export interface ConfiguredMemoryDream {
  readonly enabled?: boolean;
  readonly windowShare?: number;
  readonly extraDreamOwnerMessages?: number;
  readonly maximumOutputTokens?: number;
  readonly requestTimeoutMs?: number;
}

export interface ConfiguredMemoryWrite {
  readonly maximumCharacters?: number;
  readonly maximumWritesPerRun?: number;
}

export interface ConfiguredMemoryRetrieval {
  readonly keywordWeight?: number;
  readonly entityWeight?: number;
  readonly cutoffMargin?: number;
  readonly dedupeSameSource?: boolean;
}

export interface IsolatedFailureBudgetConfiguration {
  readonly maximum: number;
  readonly windowMs: number;
}

export interface ConcurrencyConfiguration {
  readonly totalRuns: number;
  readonly foregroundReserved: number;
  readonly perCategory: Readonly<Record<string, number>>;
  readonly isolatedFailures?: IsolatedFailureBudgetConfiguration;
}

export interface DeadlineConfiguration {
  readonly runMs: number;
  readonly workerRequestMs: number;
  readonly providerRequestMs: number;
  readonly commandWaitMs?: number;
  readonly backgroundCommandMs?: number;
  readonly approvalWaitMs?: number;
}

export const APPROVAL_WAIT_DEFAULT_MS = 7 * 24 * 60 * 60 * 1000;

export type HttpConfiguration = (
  | { readonly listenHost: string; readonly listenPort: number; readonly listenSocketPath?: never }
  | { readonly listenSocketPath: string; readonly listenHost?: never; readonly listenPort?: never }
) & {
  readonly maximumBodyBytes: number;
  readonly heartbeatMilliseconds: number;
};

export interface RecentAuthenticationConfiguration {
  readonly maximumAgeMilliseconds: number;
  readonly clockSkewMilliseconds: number;
}

export interface IdentityConfiguration {
  readonly kind: "built-in";
  readonly recentAuthentication: RecentAuthenticationConfiguration;
}

export interface ToolRouteConfiguration {
  readonly hostId: string;
  readonly grantId: string;
  readonly capabilityRef: string;
  readonly capabilityVersion: string;
  readonly maximumBytes: number;
}

export type PublicSearchRouteConfiguration = (
  | ToolRouteConfiguration
  | (Omit<ToolRouteConfiguration, "grantId"> & {
      readonly scopeSource: "private_temp";
    })
) &
  WebProviderRouteConfiguration;

export interface WebProviderRouteConfiguration {
  readonly providers?: readonly WebProviderId[];
  readonly providerSecrets?: Readonly<Partial<Record<WebProviderId, string>>>;
}

export type PublicFetchRouteConfiguration = Omit<ToolRouteConfiguration, "grantId"> & {
  readonly scopeSource: "private_temp";
} & WebProviderRouteConfiguration;

export interface CodingRouteConfiguration extends ToolRouteConfiguration {
  readonly enabledTools: readonly ("read" | "write" | "edit" | "bash" | "find" | "grep" | "ls")[];
  readonly approval?: "workspace_auto" | "ask";
}

export interface HomeFeedConfiguration {
  readonly awaitingLimit: number;
  readonly otherLimit: number;
  readonly sourceReadLimit: number;
  readonly deadlineLeadMinutes: number;
  readonly recentHours: number;
  readonly upcomingLimit: number;
  readonly upcomingDays: number;
}

export interface SearchAskConfiguration {
  readonly candidateLimit: number;
  readonly basisLimit: number;
  readonly askLimit: number;
  readonly answerCharacters: number;
  readonly minimumCoveragePercent: number;
  readonly indexTermLimit: number;
  readonly indexRebuildBatch: number;
}

export const DEFAULT_SEARCH_ASK: SearchAskConfiguration = Object.freeze({
  candidateLimit: 20,
  basisLimit: 1,
  askLimit: 0,
  answerCharacters: 2000,
  minimumCoveragePercent: 50,
  indexTermLimit: 2000,
  indexRebuildBatch: 200,
});

export interface AppConnectionConfiguration {
  readonly name: string;
  readonly title: string;
  readonly serverUrl: string;
  readonly clientId?: string;
  readonly clientSecretRef?: string;
  readonly trustsReadOnlyLabels: boolean;
}

export interface MailboxConfiguration {
  readonly name: string;
  readonly domain: string;
  readonly incomingTokenSha256: string;
  readonly sendingService?: "oracle";
}

export interface ProactiveGmailConfiguration {
  readonly clientId: string;
  readonly clientSecretRef: string;
}

export interface ProactiveConfiguration {
  readonly modelRef: string;
  readonly gmail: ProactiveGmailConfiguration;
  readonly intervalMs: number;
  readonly perCheckMs: number;
  readonly dailyCostMicros: number;
  readonly reviewBudgetSeconds: number;
  readonly reviewSecondsPerItem: number;
  readonly reviewMemoryUnusedDays: number;
}

export interface ImportDuplicateTuning {
  readonly existingPerRequest: number;
  readonly existingCharactersPerRequest: number;
  readonly candidatesPerRequest: number;
  readonly maximumExistingMemories: number;
  readonly maximumRequests: number;
  readonly dailyMaximumRequests: number;
}

export interface ImportDuplicateSettings extends ImportDuplicateTuning {
  readonly minConfidence: number;
}

export const IMPORT_DUPLICATE_DEFAULTS: ImportDuplicateSettings = Object.freeze({
  minConfidence: 700,
  existingPerRequest: 200,
  existingCharactersPerRequest: 30_000,
  candidatesPerRequest: 20,
  maximumExistingMemories: 1_000,
  maximumRequests: 150,
  dailyMaximumRequests: 1_500,
});

export const IMPORT_DUPLICATE_RANGES: Readonly<
  Record<keyof ImportDuplicateTuning, readonly [number, number]>
> = Object.freeze({
  existingPerRequest: [10, 500],
  existingCharactersPerRequest: [2_000, 100_000],
  candidatesPerRequest: [1, 50],
  maximumExistingMemories: [0, 5_000],
  maximumRequests: [1, 1_000],
  dailyMaximumRequests: [1, 100_000],
});

export const REAL_EVAL_MODES = ["off", "once", "weekly"] as const;
export type RealEvalMode = (typeof REAL_EVAL_MODES)[number];
export const REAL_EVAL_WEEKLY_CAP_MICROS_MAXIMUM = 500_000;

export interface RealEvalConfiguration {
  readonly mode: RealEvalMode;
  readonly modelRef: string;
  readonly weeklyCapMicros: number;
  readonly newMemoriesPerRun: number;
  readonly requestTimeoutMs: number;
}

export interface InboxConfiguration {
  readonly stalledAfterMinutes?: number;
  readonly maxAttempts?: number;
  readonly firstRetrySeconds?: number;
  readonly longestRetryMinutes?: number;
  readonly summaryCharacters?: number;
  readonly idleSeconds?: number;
  readonly runTimeoutMinutes?: number;
  readonly eventsPerRun?: number;
  readonly ownerWaitSeconds?: number;
  readonly reminderWaitSeconds?: number;
  readonly eventWaitSeconds?: number;
  readonly ownerHeardWithinSeconds?: number;
  readonly subthreadLayers?: number;
  readonly subthreadTreeBudgetDollars?: number;
}

export const INBOX_SETTING_UNITS = [
  "count",
  "times",
  "minutes",
  "characters",
  "seconds",
  "layers",
  "dollars",
] as const;

export const INBOX_SETTING_DEFINITIONS = Object.freeze([
  { key: "eventsPerRun", unit: "count", minimum: 1, maximum: 200, defaultValue: 20 },
  { key: "stalledAfterMinutes", unit: "minutes", minimum: 1, maximum: 1440, defaultValue: 30 },
  { key: "maxAttempts", unit: "times", minimum: 1, maximum: 20, defaultValue: 3 },
  { key: "firstRetrySeconds", unit: "seconds", minimum: 1, maximum: 3600, defaultValue: 60 },
  { key: "longestRetryMinutes", unit: "minutes", minimum: 1, maximum: 1440, defaultValue: 60 },
  {
    key: "summaryCharacters",
    unit: "characters",
    minimum: 100,
    maximum: 4000,
    defaultValue: 1000,
  },
  { key: "idleSeconds", unit: "seconds", minimum: 5, maximum: 86400, defaultValue: 60 },
  { key: "runTimeoutMinutes", unit: "minutes", minimum: 1, maximum: 120, defaultValue: 10 },
  { key: "ownerWaitSeconds", unit: "seconds", minimum: 1, maximum: 60, defaultValue: 3 },
  { key: "reminderWaitSeconds", unit: "seconds", minimum: 1, maximum: 60, defaultValue: 3 },
  { key: "eventWaitSeconds", unit: "seconds", minimum: 1, maximum: 3600, defaultValue: 60 },
  { key: "ownerHeardWithinSeconds", unit: "seconds", minimum: 0, maximum: 60, defaultValue: 5 },
  { key: "subthreadLayers", unit: "layers", minimum: 2, maximum: 10, defaultValue: 3 },
  {
    key: "subthreadTreeBudgetDollars",
    unit: "dollars",
    minimum: 1,
    maximum: 100,
    defaultValue: 1,
  },
] as const satisfies readonly {
  readonly key: string;
  readonly unit: (typeof INBOX_SETTING_UNITS)[number];
  readonly minimum: number;
  readonly maximum: number;
  readonly defaultValue: number;
}[]);

export type InboxSettingKey = (typeof INBOX_SETTING_DEFINITIONS)[number]["key"];

export function inboxSettingDefinition(key: InboxSettingKey) {
  const found = INBOX_SETTING_DEFINITIONS.find((definition) => definition.key === key);
  if (!found) throw new TypeError("INBOX_SETTING_UNKNOWN");
  return found;
}

export const INBOX_LOOP_DEFAULTS = Object.freeze({
  idleSeconds: inboxSettingDefinition("idleSeconds").defaultValue,
  runTimeoutMinutes: inboxSettingDefinition("runTimeoutMinutes").defaultValue,
  eventsPerRun: inboxSettingDefinition("eventsPerRun").defaultValue,
  firstRetrySeconds: inboxSettingDefinition("firstRetrySeconds").defaultValue,
  longestRetryMinutes: inboxSettingDefinition("longestRetryMinutes").defaultValue,
  ownerWaitSeconds: inboxSettingDefinition("ownerWaitSeconds").defaultValue,
  reminderWaitSeconds: inboxSettingDefinition("reminderWaitSeconds").defaultValue,
  eventWaitSeconds: inboxSettingDefinition("eventWaitSeconds").defaultValue,
  ownerHeardWithinSeconds: inboxSettingDefinition("ownerHeardWithinSeconds").defaultValue,
});

export interface ToolRefusalConfiguration {
  readonly consecutive: number;
  readonly total: number;
}

export const DEFAULT_TOOL_REFUSALS: ToolRefusalConfiguration = Object.freeze({
  consecutive: 3,
  total: 20,
});

export interface UserComputersConfiguration {
  readonly socketPath: string;
  readonly projectModelSocketPath?: string;
}

export interface BrowserConfiguration {
  readonly maxOutputBytes: number;
  readonly maxTextChars: number;
  readonly responseReserveMs: number;
  readonly stepImageQuality: number;
  readonly navigationTimeoutMs: number;
  readonly actionTimeoutMs: number;
  readonly settleMs: number;
  readonly publicKeepDays: number;
  readonly slowAfterMs: number;
  readonly reopenAfterMs: number;
  readonly giveUpAfterMs: number;
  readonly refusalKeepHours: number;
  readonly handOver: BrowserHandOverConfiguration;
}

export interface BrowserHandOverConfiguration {
  readonly controlSeconds: number;
  readonly warnSeconds: number;
}

export interface RunEndingsConfiguration {
  readonly goOn: boolean;
}

export interface ProjectsGithubConfiguration {
  readonly secretRef: string;
  readonly appId: string;
  readonly requestTimeoutSeconds: number;
}

export interface ProjectPaceConfiguration {
  readonly quietMinutes: number;
  readonly commandMinutes: number;
}

export interface RunPolicyConfiguration {
  readonly userComputers?: UserComputersConfiguration;
  readonly browser?: BrowserConfiguration;
  readonly inbox?: InboxConfiguration;
  readonly approvalBodyPreviewCharacters?: number;
  readonly toolRefusals?: ToolRefusalConfiguration;
  readonly judgments?: JudgmentsConfiguration;
  readonly runEndings?: RunEndingsConfiguration;
  readonly realEval?: RealEvalConfiguration;
  readonly importDuplicates?: ImportDuplicateTuning;
  readonly applePush?: ApplePushConfiguration;
  readonly projectsGithub?: ProjectsGithubConfiguration;
  readonly projectPace?: ProjectPaceConfiguration;
  readonly device?: DeviceConfiguration;
  readonly homeFeed?: HomeFeedConfiguration;
  readonly searchAsk?: SearchAskConfiguration;
  readonly perception?: PerceptionConfiguration;
  readonly proactive?: ProactiveConfiguration;
  readonly appConnections?: readonly AppConnectionConfiguration[];
  readonly mailbox?: MailboxConfiguration;
  readonly phone?: PhoneConfiguration;
  readonly coding?: CodingRouteConfiguration;
  readonly publicSearch?: PublicSearchRouteConfiguration;
  readonly publicFetch?: PublicFetchRouteConfiguration;
  readonly automaticReview?: AutomaticReviewConfiguration;
  readonly version: string;
  readonly freezeThreadPrompts?: boolean;
  readonly operator?: boolean;
  readonly cacheAlert?: CacheAlertConfiguration;
  readonly fileDiff?: FileDiffConfiguration;
  readonly skills?: SkillsConfiguration;
  readonly requestTextRetentionDays?: number;
  readonly machineSampleRetentionDays?: number;
  readonly dailySpendBudgetMicros?: number;
  readonly developerJudgement?: DeveloperJudgementConfiguration;
  readonly memoryLimit: number;
}

export interface SkillsConfiguration {
  readonly indexWindowShare: number;
  readonly maximumFiles: number;
  readonly maximumBytes: number;
  readonly trials?: SkillTrialsConfiguration;
  readonly import?: SkillImportConfiguration;
}

export interface SkillImportConfiguration {
  readonly maximumFiles: number;
  readonly maximumBytes: number;
}

export const SKILL_IMPORT_CONFIGURATION_DEFAULTS: SkillImportConfiguration = Object.freeze({
  maximumFiles: 400,
  maximumBytes: 8 * 1024 * 1024,
});

export interface SkillTrialsConfiguration {
  readonly attemptMicros: number;
  readonly dailyMicros: number;
  readonly askForDays: number;
}

export const SKILL_TRIALS_CONFIGURATION_DEFAULTS: SkillTrialsConfiguration = Object.freeze({
  attemptMicros: 1_000_000,
  dailyMicros: 5_000_000,
  askForDays: 7,
});

export const SKILLS_CONFIGURATION_DEFAULTS: SkillsConfiguration = Object.freeze({
  indexWindowShare: 0.02,
  maximumFiles: 40,
  maximumBytes: 256 * 1024,
});

export interface DeveloperJudgementConfiguration {
  readonly minimumRounds: number;
  readonly confidencePermille: number;
  readonly fastAnswerSeconds: number;
  readonly fastSharePermille: number;
  readonly silentReviews: number;
  readonly repeatedFailures: number;
  readonly repeatedFailureDays: number;
  readonly followUpMinutes: number;
  readonly waitedForOthersSeconds: number;
  readonly endingsToReview: number;
  readonly scrollSecondsToJudge: number;
}

export const DEVELOPER_JUDGEMENT_DEFAULTS: DeveloperJudgementConfiguration = Object.freeze({
  minimumRounds: 20,
  confidencePermille: 950,
  fastAnswerSeconds: 10,
  fastSharePermille: 900,
  silentReviews: 5,
  repeatedFailures: 2,
  repeatedFailureDays: 7,
  followUpMinutes: 60,
  waitedForOthersSeconds: 8,
  endingsToReview: 50,
  scrollSecondsToJudge: 20,
});

export const FILE_DIFF_CONFIGURATION_DEFAULTS: FileDiffConfiguration = Object.freeze({
  maximumBytes: 1024 * 1024,
  timeoutMilliseconds: 2000,
});

export interface FileDiffConfiguration {
  readonly maximumBytes: number;
  readonly timeoutMilliseconds: number;
}

export interface CacheAlertConfiguration {
  readonly floorPermille: number;
  readonly dropPermille: number;
}

export interface AutomaticReviewConfiguration {
  readonly delegationKey: string;
  readonly configurationVersion: string;
  readonly modelRef: string;
  readonly maximumWaitMs: number;
  readonly maxOutputBytes: number;
  readonly confidenceThreshold?: number;
}

export const SPEECH_ADAPTERS = ["dashscope-qwen-tts"] as const;
export type SpeechAdapter = (typeof SPEECH_ADAPTERS)[number];

export type SpeechConfiguration = SpeechVoice &
  ({ readonly magpieModelRef: string } | { readonly baseUrl: string; readonly secretRef: string });

export interface SpeechVoice {
  readonly adapter: SpeechAdapter;
  readonly provider: string;
  readonly model: string;
  readonly voice: string;
  readonly languageType: string;
  readonly firstAudioTimeoutMs: number;
  readonly nextAudioTimeoutMs: number;
  readonly maximumCharacters: number;
  readonly monthly: SpeechMonthlyLimit;
}

export interface SpeechMonthlyLimit {
  readonly mostUsdCents: number;
  readonly keptForOneCallUsdCents: number;
  readonly usdCentsPerTenThousandCharacters: number;
}

export interface PictureMakerConfiguration {
  readonly company: string;
  readonly baseUrl: string;
  readonly secretRef: string;
  readonly model: string;
  readonly size: string;
  readonly timeoutMs: number;
  readonly usdMicrosPerPicture: number;
  readonly mostUsdCentsAMonth: number;
}

export interface PhoneConfiguration {
  readonly number: string;
  readonly country: string;
  readonly timeZone: string;
  readonly rates: Readonly<
    Record<string, { readonly yenHundredths: number; readonly everySeconds: number }>
  >;
  readonly mostYenAMonth: number;
  readonly mostMinutesACall: number;
  readonly lateByMostMinutes: number;
  readonly talkModelRef: string;
  readonly translateModelRef: string;
  readonly line: {
    readonly url: string;
    readonly user: string;
    readonly secretRef: string;
    readonly endpoint: string;
    readonly ringSeconds: number;
    readonly incomingApp: string;
  };
  readonly front: {
    readonly app: string;
    readonly className: string;
    readonly method: string;
    readonly secretRef: string;
    readonly monthlyCreditMicros: number;
    readonly waitSeconds: number;
    readonly machines: readonly {
      readonly gpu: string;
      readonly cpu: number;
      readonly memoryMiB: number;
      readonly regionMultiplier: number;
      readonly idleSeconds: number;
    }[];
  };
}

export interface VoiceCallViewConfiguration {
  readonly keepSeconds: number;
  readonly keepPictures: number;
}

export interface VoiceCallConfiguration {
  readonly view?: VoiceCallViewConfiguration;
  readonly quietSeconds: number;
  readonly fastWhilePlanLasts?: JudgmentPlanLimit & { readonly windows: readonly string[] };
}

export interface ProductConfiguration {
  readonly schemaVersion: string;
  readonly deploymentId: DeploymentId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly stateRoot: string;
  readonly runtimeDirectory: string;
  readonly cacheDirectory: string;
  readonly publicOrigin: string;
  readonly publicMode: boolean;
  readonly runPolicy?: RunPolicyConfiguration;
  readonly http?: HttpConfiguration;
  readonly identity?: IdentityConfiguration;
  readonly speech?: SpeechConfiguration;
  readonly pictureMaker?: PictureMakerConfiguration;
  readonly voiceCall?: VoiceCallConfiguration;

  readonly modelDescriptors: readonly ConfiguredModelDescriptor[];
  readonly memory: ConfiguredMemoryDescriptor;
  readonly repositoryAllowlistRefs: readonly string[];
  readonly secretReferences: readonly SecretReferenceDescriptor[];
  readonly concurrency: ConcurrencyConfiguration;
  readonly deadlines: DeadlineConfiguration;
  readonly loadedAt: string;
}

export interface ConfigurationPort {
  load(): Promise<ProductConfiguration>;
}

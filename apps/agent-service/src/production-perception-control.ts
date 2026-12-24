import {
  ApplicationPortError,
  type ClockPort,
  type HealthOverview,
  PERCEPTION_CONFIGURATION_RANGES,
  PERCEPTION_RECORD_TYPES,
  PERCEPTION_RETENTION_CONFIGURATION,
  PERCEPTION_RETENTION_KEYS,
  PERCEPTION_SENSES,
  type PerceptionConfiguration,
  type PerceptionDeletion,
  type PerceptionEpisode,
  type PerceptionEpisodeOverview,
  type PerceptionRecord,
  type PerceptionScope,
  type PerceptionUse,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import {
  PairedDeviceError,
  type PerceptionService,
  type PerceptionSettingsChange,
} from "@himawari-agent/platform-node";

export const PRODUCTION_PERCEPTION_OPERATIONS = Object.freeze([
  "perception.status.read",
  "perception.day.read",
  "perception.episode.read",
  "perception.usage.read",
  "perception.health.read",
  "perception.places.read",
  "perception.place_days.read",
  "perception.place.name",
  "perception.settings.change",
  "perception.deletion.plan",
  "perception.deletion.read",
  "perception.records.delete",
] as const);

export const PERCEPTION_DELETION_KEPT_ELSEWHERE = Object.freeze([
  "conversation_summaries",
  "exports",
  "backups",
  "model_provider_logs",
  "offline_devices",
]);

export interface ProductionPerceptionControlOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly perception: PerceptionService;
  readonly perceptionConfiguration: () => PerceptionConfiguration;
  readonly readText: (contentRef: string) => Promise<string | undefined>;
  readonly clock: ClockPort;
}

type HealthDay = HealthOverview["days"][number];

function wholeFigure(day: HealthDay, kind: string, unit: string, minimum: number, maximum: number) {
  const figure = day.figures[kind];
  if (!figure || !("value" in figure) || figure.unit !== unit) return null;
  const whole = Math.round(figure.value);
  return whole >= minimum && whole <= maximum ? whole : null;
}

function daySummariesForInstalledApps(overview: HealthOverview) {
  const days = overview.days
    .map((day) => ({
      day: day.day,
      recordIds: [],
      asleepMinutes: wholeFigure(day, "sleepAnalysis", "min", 0, 1440),
      bedAt: null,
      wakeAt: null,
      steps: wholeFigure(day, "stepCount", "count", 0, Number.MAX_SAFE_INTEGER),
      restingHeartRate: wholeFigure(day, "restingHeartRate", "count/min", 1, 300),
      workouts: [],
    }))
    .filter(
      ({ asleepMinutes, steps, restingHeartRate }) =>
        asleepMinutes !== null || steps !== null || restingHeartRate !== null,
    );
  return {
    days,
    shownDays: overview.fallback.keptDays,
    latestDay: days[0]?.day ?? null,
    sleepMissingDays: null,
  };
}

type PerceptionCommand = Extract<GatewayV2Command, { type: "perception.settings.change" }>;

function pairs(values: Readonly<Record<string, string | number | boolean>>) {
  return Object.entries(values).map(([name, value]) => ({ name, value: String(value) }));
}

function settingsChange(payload: PerceptionCommand["payload"]): PerceptionSettingsChange {
  const refuse = (): never => {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "PERCEPTION_SETTINGS_CHANGE_INVALID",
    );
  };
  switch (payload.kind) {
    case "sense": {
      const sense = PERCEPTION_SENSES.find((candidate) => candidate === payload.sense);
      if (sense === undefined || payload.enabled === null) return refuse();
      return { kind: "sense", sense, enabled: payload.enabled };
    }
    case "pause":
      return payload.until === null ? refuse() : { kind: "pause", until: payload.until };
    case "resume":
      return { kind: "resume" };
    case "retention": {
      const key = PERCEPTION_RETENTION_KEYS.find((candidate) => candidate === payload.key);
      return key === undefined ? refuse() : { kind: "retention", key, days: payload.value };
    }
    case "limit":
      return payload.key === null
        ? refuse()
        : { kind: "limit", key: payload.key, value: payload.value };
  }
}

export class ProductionPerceptionControl {
  readonly #options: ProductionPerceptionControlOptions;

  constructor(options: ProductionPerceptionControlOptions) {
    this.#options = options;
  }

  #scope(): PerceptionScope {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async #recordView(record: PerceptionRecord, clip: boolean) {
    const full =
      record.contentRef === null ? undefined : await this.#options.readText(record.contentRef);
    const limit = this.#options.perceptionConfiguration().previewCharacters;
    const characters = full === undefined ? [] : [...full];
    const truncated = clip && characters.length > limit;
    return {
      id: record.id,
      type: record.type,
      sense: PERCEPTION_RECORD_TYPES[record.type].sense,
      origin: record.origin,
      captureSource: record.captureSource,
      occurredAt: new Date(record.occurredAtMs).toISOString(),
      deviceId: record.deviceId,
      speakerKind: record.speakerKind,
      text: full === undefined ? null : truncated ? characters.slice(0, limit).join("") : full,
      textTruncated: truncated,
      evidence: pairs(record.evidence),
    };
  }

  async #useView(use: PerceptionUse) {
    const full = use.contentRef === null ? undefined : await this.#options.readText(use.contentRef);
    const limit = this.#options.perceptionConfiguration().previewCharacters;
    return {
      runId: use.runId,
      threadId: use.threadId,
      messageId: use.messageId,
      words: full === undefined ? null : [...full].slice(0, limit).join(""),
      usedAt: new Date(use.usedAtMs).toISOString(),
    };
  }

  async #episodeView(episode: PerceptionEpisode, overview: PerceptionEpisodeOverview) {
    const lead = overview.lead === null ? null : await this.#recordView(overview.lead, true);
    const senses = new Set(overview.types.map((type) => PERCEPTION_RECORD_TYPES[type].sense));
    return {
      id: episode.id,
      startedAt: new Date(episode.startedAtMs).toISOString(),
      endedAt: new Date(episode.endedAtMs).toISOString(),
      recordCount: episode.recordCount,
      senses: PERCEPTION_SENSES.filter((sense) => senses.has(sense)),
      types: overview.types,
      deviceIds: overview.deviceIds,
      preview: lead?.text ?? null,
      previewTruncated: lead?.textTruncated ?? false,
      summary: null,
      summarySource: "none" as const,
    };
  }

  async #deletionSnapshot(
    head: Record<string, unknown>,
    deletion: PerceptionDeletion | undefined,
    generatedAt: string,
  ) {
    const feed = await this.#options.perception.deletionFeed(
      this.#scope(),
      Number.MAX_SAFE_INTEGER,
    );
    return {
      ...head,
      type: "perception.deletion.snapshot",
      payload: {
        planId: deletion?.id ?? null,
        status: deletion?.status ?? null,
        plan: deletion?.plan ?? null,
        deleted: deletion?.receipt ?? null,
        expiresAt: deletion?.expiresAt ?? null,
        pendingPayloads: deletion?.pendingPayloads ?? 0,
        deletionRevision: feed.revision,
        keptElsewhere: PERCEPTION_DELETION_KEPT_ELSEWHERE,
        generatedAt,
      },
    } as unknown as GatewayV2Snapshot;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    const scope = this.#scope();
    const service = this.#options.perception;
    const head = {
      ...query,
      kind: "snapshot" as const,
      actor: { actorType: "system" as const, actorId: "agent-service" },
    };
    const generatedAt = this.#options.clock.now();
    switch (query.type) {
      case "perception.status.read": {
        const [status, settings] = await Promise.all([
          service.status(scope),
          service.settings(scope),
        ]);
        const configuration = this.#options.perceptionConfiguration();
        const days = service.retentionDays(settings);
        return {
          ...head,
          type: "perception.status.snapshot",
          payload: {
            state: status.state,
            pausedUntil: status.pausedUntil,
            senses: status.senses,
            day: status.day,
            todayCount: status.todayCount,
            availableSenses: PERCEPTION_SENSES,
            retention: PERCEPTION_RETENTION_KEYS.map((key) => {
              const configurationKey = PERCEPTION_RETENTION_CONFIGURATION[key];
              const [minDays, maxDays] = PERCEPTION_CONFIGURATION_RANGES[configurationKey];
              return {
                key,
                days: days[key],
                defaultDays: configuration[configurationKey],
                minDays,
                maxDays,
              };
            }),
            pauseMaximumSeconds: configuration.pauseMaximumSeconds,
            revision: settings.revision,
            generatedAt,
          },
        };
      }
      case "perception.day.read": {
        const page = await service.listDay({ scope, ...query.payload });
        return {
          ...head,
          type: "perception.day.snapshot",
          payload: {
            day: page.day,
            total: page.total,
            senseCounts: await service.countDayBySense(scope, page.day),
            rows: await Promise.all(
              page.rows.map(async (row) => ({
                kind: row.kind,
                at: new Date(row.atMs).toISOString(),
                episode:
                  row.kind === "episode"
                    ? await this.#episodeView(row.episode, row.overview)
                    : null,
                record: row.kind === "record" ? await this.#recordView(row.record, true) : null,
              })),
            ),
            nextCursor: page.nextCursor,
            generatedAt,
          },
        };
      }
      case "perception.episode.read": {
        const found = await service.readEpisode({ scope, ...query.payload });
        return {
          ...head,
          type: "perception.episode.snapshot",
          payload: {
            episode: found ? await this.#episodeView(found.episode, found.overview) : null,
            records: found
              ? await Promise.all(found.records.map((record) => this.#recordView(record, false)))
              : [],
            nextCursor: found?.nextCursor ?? null,
            generatedAt,
          },
        };
      }
      case "perception.health.read": {
        const overview = await service.healthOverview(scope);
        const { switchedOn, asOfMs, keptDays } = overview.fallback;
        return {
          ...head,
          type: "perception.health.snapshot",
          payload: {
            fallback: {
              switchedOn,
              asOf: asOfMs === null ? null : new Date(asOfMs).toISOString(),
              keptDays,
            },
            ...daySummariesForInstalledApps(overview),
            uses: await Promise.all(overview.uses.map((use) => this.#useView(use))),
            generatedAt,
          },
        };
      }
      case "perception.places.read": {
        const found = await service.dayPlaces(scope, query.payload.day);
        const at = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
        return {
          ...head,
          type: "perception.places.snapshot",
          payload: {
            day: found.day,
            places: found.places.map(({ arrivedAtMs, departedAtMs, ...place }) => ({
              ...place,
              arrivedAt: at(arrivedAtMs),
              departedAt: at(departedAtMs),
            })),
            route: found.route,
            generatedAt,
          },
        };
      }
      case "perception.place_days.read":
        return {
          ...head,
          type: "perception.place_days.snapshot",
          payload: { ...(await service.placeDays(scope, query.payload.before)), generatedAt },
        };
      case "perception.usage.read": {
        const [usage, settings] = await Promise.all([
          service.usage(scope),
          service.settings(scope),
        ]);
        return {
          ...head,
          type: "perception.usage.snapshot",
          payload: { ...usage, revision: settings.revision, generatedAt },
        };
      }
      case "perception.deletion.plan": {
        const planned = await service.planDeletion(scope, query.payload);
        return this.#deletionSnapshot(head, planned, generatedAt);
      }
      case "perception.deletion.read":
        return this.#deletionSnapshot(
          head,
          await service.readDeletion(scope, query.payload.planId),
          generatedAt,
        );
      default:
        throw new Error("PERCEPTION_OPERATION_NOT_INSTALLED");
    }
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const scope = this.#scope();
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== scope.ownerId ||
      command.scope.agentId !== scope.agentId
    )
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "PERCEPTION_OWNER_REQUIRED",
      );
    switch (command.type) {
      case "perception.settings.change": {
        const settings = await this.#options.perception
          .changeSettings(scope, command.payload.expectedRevision, settingsChange(command.payload))
          .catch((error: unknown) => {
            if (error instanceof PairedDeviceError)
              throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, error.code);
            throw error;
          });
        return { resultRef: `perception-settings:${settings.revision}`, replayed: false };
      }
      case "perception.place.name":
        await this.#options.perception
          .namePlace(scope, command.payload.recordIds, command.payload.name)
          .catch((error: unknown) => {
            if (error instanceof PairedDeviceError)
              throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, error.code);
            throw error;
          });
        return { resultRef: `perception-place:${command.messageId}`, replayed: false };
      case "perception.records.delete": {
        const deletion = await this.#options.perception.deleteRecords(
          scope,
          command.payload.planId,
        );
        return { resultRef: `perception-deletion:${deletion.id}`, replayed: false };
      }
      default:
        throw new Error("PERCEPTION_OPERATION_NOT_INSTALLED");
    }
  }
}

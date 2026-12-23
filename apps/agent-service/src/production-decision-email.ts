import {
  type DecisionLedgerPort,
  type DecisionLedgerScope,
  parseRuleRef,
} from "@himawari-agent/application";
import {
  type GatewayV2Query,
  type GatewayV2Snapshot,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";
import { displayRuleId } from "./production-decision-chain.js";

export const PRODUCTION_DECISION_EMAIL_OPERATIONS = Object.freeze(["decision.email.read"] as const);

export interface ProductionDecisionEmailOptions {
  readonly scope: DecisionLedgerScope;
  readonly ledger: Pick<DecisionLedgerPort, "readMailTrace" | "read">;
}

export class ProductionDecisionEmail {
  readonly #options: ProductionDecisionEmailOptions;

  constructor(options: ProductionDecisionEmailOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "decision.email.read")
      throw new Error("DECISION_EMAIL_OPERATION_NOT_INSTALLED");
    const { ledger, scope } = this.#options;
    const { messageId } = query.payload;
    const trace = await ledger.readMailTrace({ ...scope, messageId });
    const processed = trace.processed;
    const found = processed
      ? await ledger.read({ ...scope, decisionId: processed.decisionId })
      : undefined;
    const fields: ReadonlySet<string> = new Set(found?.inputFields ?? []);
    const inputs = found?.entry.inputs;
    const mailValues = (map: Readonly<Record<string, readonly string[]>> | undefined) =>
      map && Object.hasOwn(map, messageId) && Array.isArray(map[messageId]) ? map[messageId] : [];
    const tidy = (values: readonly string[]) =>
      [...new Set(values.map(displayRuleId).filter((id) => id.trim().length > 0))].sort();
    const forMail = (field: "floorHits" | "memoryByMail" | "relatedByMail") =>
      inputs && fields.has(field) ? tidy(mailValues(inputs[field])) : null;
    const rulesForMail =
      inputs && (fields.has("floorHits") || fields.has("ruleHits"))
        ? tidy([
            ...mailValues(inputs.floorHits),
            ...mailValues(inputs.ruleHits).map((ref) => parseRuleRef(ref).ruleId),
          ])
        : null;
    const related = forMail("relatedByMail");
    const snapshot = {
      ...query,
      kind: "snapshot",
      type: "decision.email.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: {
        messageId,
        mail: processed
          ? {
              decisionId: processed.decisionId,
              threadId: processed.threadId,
              outcome: processed.outcome,
              skipReason: processed.skipReason,
              processedAt: processed.processedAt,
              rating: processed.ownerRating,
              decidedAt: found?.entry.decidedAt ?? null,
              ruleIds: rulesForMail,
              memoryIds: forMail("memoryByMail"),
              relatedMessages: related === null ? null : related.length,
            }
          : null,
      },
    } as GatewayV2Snapshot;
    gatewayV2MessageSchema.parse(snapshot);
    return snapshot;
  }
}

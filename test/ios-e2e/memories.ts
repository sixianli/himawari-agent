import {
  type ClockPort,
  DurableMemoryService,
  fixedTimeZone,
  type PayloadProtectorPort,
} from "@himawari-agent/application";
import { MEMORY_CATEGORY_NAMES } from "@himawari-agent/gateway-contracts";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { ProductionMemoryControl } from "../../apps/agent-service/src/production-memory-control.ts";
import { agentId, ownerId } from "../fixtures/device-api-harness.ts";

type Category = (typeof MEMORY_CATEGORY_NAMES)[number];

const LINES: Readonly<
  Record<Category, readonly { readonly text: string; readonly group?: string }[]>
> = {
  identity: [{ text: "在出版社做图书编辑，主要负责园艺和料理类的书" }, { text: "家里养了两只猫" }],
  preference: [
    {
      text: "坐长途车喜欢靠窗、前排，路上会听播客，不希望被连续的消息打断，到站前十分钟提醒一次就够",
      group: "出行",
    },
    { text: "不吃香菜", group: "饮食" },
    { text: "咖啡只在上午喝，下午换成麦茶", group: "饮食" },
  ],
  relationship: [{ text: "小满是大学同学，每个月会约一次爬山" }, { text: "妹妹住在札幌" }],
  goal: [{ text: "明年春天前把阳台改成能种番茄的样子" }, { text: "每周读完一本书" }],
  project: [{ text: "四月要交香草图鉴的第二轮校样，封面还在等插画师的定稿" }],
  rule: [{ text: "写给作者的邮件先给我看，再发出去" }, { text: "回答先说结论" }],
  health: [{ text: "春天花粉过敏，出门要戴口罩" }, { text: "膝盖受过伤，爬山只走缓坡" }],
  finance: [{ text: "买书的预算每个月一万日元" }],
  event: [{ text: "三月二十日去京都看植物园的兰花展" }],
  other: [{ text: "阳台朝东，早上的阳光最好" }],
};

const ORDER = [...MEMORY_CATEGORY_NAMES].reverse();

export class E2eMemories {
  readonly control: ProductionMemoryControl;
  readonly #payloads: ReturnType<SqliteProductStateRepository["payloadStore"]>;
  readonly #protector: PayloadProtectorPort;
  readonly #clock: ClockPort;
  #written = 0;

  constructor(parts: {
    readonly repository: SqliteProductStateRepository;
    readonly protector: PayloadProtectorPort;
    readonly clock: ClockPort;
  }) {
    const { repository, protector, clock } = parts;
    const payloads = repository.payloadStore(ownerId, agentId);
    this.#payloads = payloads;
    this.#protector = protector;
    this.#clock = clock;
    this.control = new ProductionMemoryControl({
      configuration: { ownerId, agentId },
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      unitOfWork: repository.unitOfWork(),
      memory: new DurableMemoryService({
        state: repository.productMemoryState(),
        jobs: repository.memoryProjectionJobs(),
        provider: {
          upsert: async ({ memory }) => `e2e-${memory.id}`,
          delete: async () => {},
          search: async () => [],
          clearScope: async () => {},
        },
        content: {
          readText: async (ref) => {
            const payload = await payloads.get(ref);
            if (!payload) throw new Error("E2E_MEMORY_TEXT_MISSING");
            return new TextDecoder().decode(
              await protector.unprotect({ ownerId, agentId, payload }),
            );
          },
        },
        workerId: "ios-e2e-memory",
        now: () => clock.now(),
      }),
      book: repository.memoryBook(),
      changeBatches: { store: repository.memoryChangeBatches(), undo: async () => undefined },
      payloads,
      protector,
      clock,
      timeZone: fixedTimeZone("Asia/Tokyo"),
    });
  }

  async #active(): Promise<number> {
    const snapshot = await this.control.query({
      type: "memory.overview.read",
      scope: { ownerId, agentId },
      payload: {},
    } as never);
    const { memories } = snapshot.payload as unknown as {
      memories: readonly { readonly status: string }[];
    };
    return memories.filter(({ status }) => status === "active").length;
  }

  async upTo(count: number): Promise<number> {
    for (let missing = count - (await this.#active()); missing > 0; missing -= 1) {
      this.#written += 1;
      const category = ORDER[(this.#written - 1) % ORDER.length] as Category;
      const lines = LINES[category];
      const line = lines[Math.floor((this.#written - 1) / ORDER.length) % lines.length];
      const contentRef = `e2e-memory-text:${this.#written}`;
      await this.#payloads.put(
        await this.#protector.protect({
          ownerId,
          agentId,
          ref: contentRef,
          dataClassification: "private",
          contentType: "text/plain",
          plaintext: new TextEncoder().encode(`${line?.text}（第 ${this.#written} 条）`),
          createdAt: this.#clock.now(),
        }),
      );
      await this.control.execute({
        type: "memory.create",
        idempotencyKey: `e2e-memory-${this.#written}`,
        actor: { actorType: "owner" },
        scope: { ownerId, agentId },
        payload: { contentRef, category, subCategory: line?.group ?? null, pinned: false },
      } as never);
    }
    return this.#active();
  }
}

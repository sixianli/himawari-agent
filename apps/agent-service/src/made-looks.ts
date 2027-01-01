import { createHash, randomUUID } from "node:crypto";
import {
  type ClockPort,
  JudgmentFailure,
  type JudgmentPort,
  type MadeLook,
  type MadeLookPicture,
  type MadeLookStorePort,
  type PayloadProtectorPort,
  type PayloadRef,
  type PayloadStorePort,
  type PictureMakerConfiguration,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  cutDrawn,
  type Drawn,
  LOOK_PROBLEMS,
  type LookFrame,
  LookPictureError,
  type LookPlace,
  LookProblem,
  type LookRefusal,
  PICTURE_MAKER_ERROR_CODES,
  type PictureMaker,
  PictureMakerError,
  readyToDraw,
} from "@himawari-agent/platform-node";
import {
  LOOK_ALLOWED_QUESTION,
  LOOK_CHANGES_MOOD,
  LOOK_COMES_ALIVE,
  LOOK_MOODS,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

const CALM = "idle";
const TRIES = 2;
const DAY_MS = 86_400_000;
const MONTH_MS = 30 * DAY_MS;
const UNKEPT_FOR_MS = 3_600_000;
const TRY_AGAIN_AFTER_MS = 600_000;
const MICROS_PER_CENT = 10_000;
const PICTURE_TYPE = "image/webp";
const ALLOWED = "allowed";
const ANSWERS = [ALLOWED, "someone_elses_character", "real_person", "sexual", "gory"] as const;

const MOODS = Object.entries(LOOK_MOODS) as readonly [keyof typeof LOOK_MOODS, string][];

export interface MadeLooksOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly maker: PictureMaker;
  readonly drawing: Pick<
    PictureMakerConfiguration,
    "company" | "model" | "usdMicrosPerPicture" | "mostUsdCentsAMonth"
  >;
  readonly judge: Pick<JudgmentPort, "judge" | "settings">;
  readonly store: MadeLookStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly onPictures: () => void;
  readonly onFailure: (failure: { readonly step: string; readonly code: string }) => void;
}

export interface FreshLook {
  readonly look: MadeLook;
  readonly frame: LookFrame;
}

type Redrawn = Drawn & { readonly raw: Uint8Array };

const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const codeOf = (error: unknown) =>
  error instanceof PictureMakerError || error instanceof LookPictureError
    ? error.code
    : error instanceof LookProblem
      ? (error.refusal ?? error.code)
      : error instanceof JudgmentFailure
        ? error.message
        : error instanceof Error
          ? error.name
          : "UNKNOWN";

function badDrawing(error: unknown): boolean {
  return (
    error instanceof LookPictureError ||
    (error instanceof PictureMakerError && error.code === PICTURE_MAKER_ERROR_CODES.REFUSED) ||
    (error instanceof LookProblem && error.code === LOOK_PROBLEMS.NOT_ALLOWED)
  );
}

export class MadeLooks {
  readonly #options: MadeLooksOptions;
  readonly #filling = new Map<string, Promise<void>>();
  readonly #triedAt = new Map<string, number>();
  #making = false;

  constructor(options: MadeLooksOptions) {
    this.#options = options;
  }

  get company(): string {
    return this.#options.drawing.company;
  }

  async kept(): Promise<readonly MadeLook[]> {
    const looks = await this.#options.store.list(this.#scope());
    await this.#forgetUnkept(looks);
    const kept = looks.filter(({ keptAt }) => keptAt !== null);
    for (const look of kept) this.#fill(look);
    return kept;
  }

  async make(photo: Uint8Array, signal?: AbortSignal): Promise<FreshLook> {
    if (this.#making) throw new LookProblem(LOOK_PROBLEMS.BUSY);
    this.#making = true;
    let readable = false;
    try {
      if (!(await this.#canPayFor(1 + MOODS.length)))
        throw new LookProblem(LOOK_PROBLEMS.MONTH_USED_UP);
      const thing = await readyToDraw(photo);
      await this.#assertAllowed(thing.seen, signal);
      readable = true;
      const calm = await this.#redrawn(
        {
          picture: thing.bytes,
          mediaType: "image/png",
          prompt: renderPrompt(LOOK_COMES_ALIVE, { backdrop: thing.backdrop }),
          ...(signal ? { signal } : {}),
        },
        undefined,
      );
      return await this.#propose(calm);
    } catch (error) {
      if (error instanceof LookProblem) throw error;
      this.#options.onFailure({ step: "make", code: codeOf(error) });
      throw new LookProblem(
        error instanceof LookPictureError && !readable
          ? LOOK_PROBLEMS.UNREADABLE
          : LOOK_PROBLEMS.NOT_DRAWN,
      );
    } finally {
      this.#making = false;
    }
  }

  async keep(lookId: string): Promise<boolean> {
    return this.#options.store.keep({
      ...this.#scope(),
      lookId,
      now: this.#options.clock.now(),
    });
  }

  async remove(lookId: string): Promise<boolean> {
    return this.#options.store.remove({ ...this.#scope(), lookId });
  }

  async picture(digest: string): Promise<Uint8Array | undefined> {
    for (const { pictures } of await this.#options.store.list(this.#scope())) {
      const found = pictures.find((picture) => picture.digest === digest);
      if (found) return this.#open(found.contentRef);
    }
    return undefined;
  }

  async settled(): Promise<void> {
    await Promise.all(this.#filling.values());
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  #now(): number {
    return Date.parse(this.#options.clock.now());
  }

  async #forgetUnkept(looks: readonly MadeLook[]): Promise<void> {
    for (const { id, keptAt, madeAt } of looks)
      if (keptAt === null && this.#now() - Date.parse(madeAt) > UNKEPT_FOR_MS)
        await this.remove(id);
  }

  async #canPayFor(pictures: number): Promise<boolean> {
    const { usdMicrosPerPicture, mostUsdCentsAMonth } = this.#options.drawing;
    const spent = await this.#options.store.drawnSince({
      ...this.#scope(),
      since: new Date(this.#now() - MONTH_MS).toISOString(),
    });
    return spent + pictures * usdMicrosPerPicture <= mostUsdCentsAMonth * MICROS_PER_CENT;
  }

  async #assertAllowed(seen: Uint8Array, signal?: AbortSignal): Promise<void> {
    const { judge } = this.#options;
    const { choice, confidence, chances } = await judge.judge(
      {
        kind: "lookAllowed",
        instructions: LOOK_ALLOWED_QUESTION.text,
        choices: ANSWERS,
        data: {},
        pictures: [{ mimeType: "image/jpeg", data: Buffer.from(seen).toString("base64") }],
      },
      signal,
    );
    if (choice === ALLOWED && confidence >= (judge.settings("lookAllowed")?.minConfidence ?? 0))
      return;
    const refusals = ANSWERS.filter((answer): answer is LookRefusal => answer !== ALLOWED);
    throw new LookProblem(
      LOOK_PROBLEMS.NOT_ALLOWED,
      refusals.reduce((most, one) => (chances[one] > chances[most] ? one : most)),
    );
  }

  async #drawOnce(asked: Parameters<PictureMaker["redraw"]>[0]): Promise<Uint8Array> {
    const { drawing, maker, store } = this.#options;
    const paid = (confirmed: boolean) =>
      store.recordDrawing({
        ...this.#scope(),
        drawing: {
          id: randomUUID(),
          drawnAt: this.#options.clock.now(),
          model: drawing.model,
          costMicros: drawing.usdMicrosPerPicture,
          confirmed,
        },
      });
    try {
      const drawn = await maker.redraw(asked);
      await paid(true);
      return drawn;
    } catch (error) {
      if (
        asked.signal?.aborted ||
        (error instanceof PictureMakerError &&
          (error.code === PICTURE_MAKER_ERROR_CODES.TIMEOUT ||
            error.code === PICTURE_MAKER_ERROR_CODES.UNRECOGNIZED))
      )
        await paid(false);
      throw error;
    }
  }

  async #redrawn(
    asked: Parameters<PictureMaker["redraw"]>[0],
    calm: LookPlace | undefined,
  ): Promise<Redrawn> {
    for (let attempt = 1; ; attempt += 1)
      try {
        const raw = await this.#drawOnce(asked);
        const drawn = await cutDrawn(raw, calm);
        await this.#assertAllowed(drawn.seen, asked.signal);
        return { ...drawn, raw };
      } catch (error) {
        if (!badDrawing(error) || attempt === TRIES) throw error;
        this.#options.onFailure({ step: "redraw", code: codeOf(error) });
      }
  }

  async #propose({ raw, bytes, place }: Redrawn): Promise<FreshLook> {
    const id = `made-${randomUUID()}`;
    const drawnRef = await this.#seal(raw);
    const contentRef = await this.#seal(bytes).catch(async (error: unknown) => {
      await this.#options.payloads.delete(drawnRef);
      throw error;
    });
    const look = { id, drawnRef, place: JSON.stringify(place), madeAt: this.#options.clock.now() };
    const picture = { picture: CALM, digest: digestOf(bytes), contentRef };
    try {
      await this.#options.store.propose({
        ...this.#scope(),
        look,
        picture,
      });
    } catch (error) {
      for (const ref of [drawnRef, contentRef]) await this.#options.payloads.delete(ref);
      throw error;
    }
    return { look: { ...look, keptAt: null, pictures: [picture] }, frame: place.frame };
  }

  #fill(look: MadeLook): void {
    const have = new Set(look.pictures.map(({ picture }) => picture));
    const missing = MOODS.filter(([mood]) => !have.has(mood));
    const tried = this.#triedAt.get(look.id);
    if (
      missing.length === 0 ||
      this.#filling.has(look.id) ||
      (tried !== undefined && this.#now() - tried < TRY_AGAIN_AFTER_MS)
    )
      return;
    this.#triedAt.set(look.id, this.#now());
    const filling = this.#drawMoods(look, missing)
      .catch((error: unknown) => this.#options.onFailure({ step: "moods", code: codeOf(error) }))
      .finally(() => this.#filling.delete(look.id));
    this.#filling.set(look.id, filling);
  }

  async #drawMoods(look: MadeLook, missing: typeof MOODS): Promise<void> {
    if (!(await this.#canPayFor(missing.length)))
      throw new LookProblem(LOOK_PROBLEMS.MONTH_USED_UP);
    const calm = look.pictures.find(({ picture }) => picture === CALM);
    const picture = await this.#open(look.drawnRef);
    if (!calm || !picture) throw new LookProblem(LOOK_PROBLEMS.GONE);
    const place = JSON.parse(look.place) as LookPlace;
    const added = await Promise.all(
      missing.map(async ([mood, change]) => {
        try {
          return await this.#drawMood(look.id, mood, change, picture, place, calm);
        } catch (error) {
          this.#options.onFailure({ step: mood, code: codeOf(error) });
          return false;
        }
      }),
    );
    if (added.includes(true)) this.#options.onPictures();
  }

  async #drawMood(
    lookId: string,
    mood: string,
    change: string,
    picture: Uint8Array,
    place: LookPlace,
    calm: MadeLookPicture,
  ): Promise<boolean> {
    const add = (shown: Omit<MadeLookPicture, "picture">) =>
      this.#options.store.addPicture({
        ...this.#scope(),
        lookId,
        picture: { ...shown, picture: mood },
      });
    let drawn: Redrawn;
    try {
      drawn = await this.#redrawn(
        { picture, mediaType: PICTURE_TYPE, prompt: renderPrompt(LOOK_CHANGES_MOOD, { change }) },
        place,
      );
    } catch (error) {
      if (!badDrawing(error)) throw error;
      this.#options.onFailure({ step: mood, code: codeOf(error) });
      await add(calm);
      return false;
    }
    const contentRef = await this.#seal(drawn.bytes);
    const added = await add({ digest: digestOf(drawn.bytes), contentRef }).catch(() => false);
    if (!added) await this.#options.payloads.delete(contentRef);
    return added;
  }

  async #seal(plaintext: Uint8Array): Promise<PayloadRef> {
    const { payloads, protector, clock } = this.#options;
    const ref = `look-picture-${randomUUID()}` as PayloadRef;
    await payloads.put(
      await protector.protect({
        ...this.#scope(),
        ref,
        dataClassification: "private",
        contentType: PICTURE_TYPE,
        plaintext,
        createdAt: clock.now(),
      }),
    );
    return ref;
  }

  async #open(ref: PayloadRef): Promise<Uint8Array | undefined> {
    const payload = await this.#options.payloads.get(ref);
    return payload && this.#options.protector.unprotect({ ...this.#scope(), payload });
  }
}

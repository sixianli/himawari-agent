import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ClockPort,
  MadeLook,
  MadeLookStorePort,
  OwnerLookStorePort,
  ProductConfiguration,
} from "@himawari-agent/application";
import {
  type DeviceFreshLook,
  type DeviceLook,
  type DeviceLooks,
  type DeviceLooksPort,
  LOOK_PICTURES,
  LOOK_PROBLEMS,
  type LookPicture,
  LookProblem,
} from "@himawari-agent/platform-node";
import { LOOK_MADE_BY_OWNER } from "@himawari-agent/prompt-catalog";
import type { MadeLooks } from "./made-looks.js";

export const LOOKS_DIRECTORY = fileURLToPath(new URL("./looks/", import.meta.url));
export const DEFAULT_LOOK = "sunflower";

const LANGUAGES = ["zh", "en", "ja"] as const;

export interface LookShelf {
  readonly looks: readonly DeviceLook[];
  readonly pictures: ReadonlyMap<string, string>;
  readonly looksLike: ReadonlyMap<string, string>;
}

function readLook(directory: string, id: string) {
  const files = new Set(readdirSync(path.join(directory, id)));
  const about = JSON.parse(readFileSync(path.join(directory, id, "look.json"), "utf8"));
  if (
    LANGUAGES.some((language) => typeof about.name?.[language] !== "string") ||
    typeof about.looksLike !== "string" ||
    !Number.isSafeInteger(about.place)
  )
    throw new Error(`LOOK_INVALID ${id}`);
  const present = LOOK_PICTURES.filter((picture) => files.has(`${picture}.webp`));
  if (present.length !== 0 && present.length !== LOOK_PICTURES.length)
    throw new Error(`LOOK_PICTURES_MISSING ${id}`);
  const shelved = present.map((picture) => {
    const file = path.join(directory, id, `${picture}.webp`);
    return { picture, file, digest: createHash("sha256").update(readFileSync(file)).digest("hex") };
  });
  return {
    place: about.place as number,
    looksLike: about.looksLike as string,
    shelved,
    look: {
      id,
      name: about.name,
      pictures:
        shelved.length === 0
          ? null
          : (Object.fromEntries(shelved.map(({ picture, digest }) => [picture, digest])) as Record<
              LookPicture,
              string
            >),
    } satisfies DeviceLook,
  };
}

export function loadLookShelf(directory = LOOKS_DIRECTORY): LookShelf {
  const read = readdirSync(directory)
    .map((id) => readLook(directory, id))
    .sort((left, right) => left.place - right.place);
  if (!read.some(({ look }) => look.id === DEFAULT_LOOK)) throw new Error("LOOK_DEFAULT_MISSING");
  return {
    looks: read.map(({ look }) => look),
    pictures: new Map(
      read.flatMap(({ shelved }) => shelved.map(({ digest, file }) => [digest, file] as const)),
    ),
    looksLike: new Map(read.map(({ look, looksLike }) => [look.id, looksLike])),
  };
}

const MADE_NAME = { zh: "我做的", en: "My own", ja: "自分で作ったもの" };

function madeLook({ id, madeAt, pictures }: MadeLook): DeviceLook {
  const digests = new Map(pictures.map(({ picture, digest }) => [picture, digest]));
  const calm = digests.get("idle") ?? "";
  return {
    id,
    name: MADE_NAME,
    madeAt,
    pictures: Object.fromEntries(
      LOOK_PICTURES.map((picture) => [picture, digests.get(picture) ?? calm]),
    ) as Record<LookPicture, string>,
  };
}

export function looksLikeReader(options: {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly worn: Pick<OwnerLookStorePort, "read">;
  readonly made: Pick<MadeLookStorePort, "list">;
  readonly shelf?: Pick<LookShelf, "looksLike">;
}): () => Promise<string | undefined> {
  const { looksLike } = options.shelf ?? loadLookShelf();
  const { ownerId, agentId } = options.configuration;
  return async () => {
    const { lookId } = await options.worn.read({ ownerId, agentId });
    const ready = looksLike.get(lookId ?? DEFAULT_LOOK);
    if (ready !== undefined) return ready;
    const made = await options.made.list({ ownerId, agentId });
    return made.some(({ id }) => id === lookId)
      ? LOOK_MADE_BY_OWNER.text
      : looksLike.get(DEFAULT_LOOK);
  };
}

export interface ProductionLooksOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly store: OwnerLookStorePort;
  readonly clock: ClockPort;
  readonly onChanged: () => void;
  readonly shelf?: LookShelf;
  readonly made?: MadeLooks;
}

export class ProductionLooks implements DeviceLooksPort {
  readonly #options: ProductionLooksOptions;
  readonly #shelf: LookShelf;

  constructor(options: ProductionLooksOptions) {
    this.#options = options;
    this.#shelf = options.shelf ?? loadLookShelf();
  }

  async list(): Promise<DeviceLooks> {
    return this.#shown(await this.#options.store.read(this.#scope()), await this.#made());
  }

  async choose(lookId: string): Promise<DeviceLooks | undefined> {
    if (!this.#has(lookId) && !(await this.#options.made?.keep(lookId))) return undefined;
    const chosen = await this.#options.store.choose({
      ...this.#scope(),
      lookId,
      now: this.#options.clock.now(),
    });
    this.#options.onChanged();
    return this.#shown(chosen, await this.#made());
  }

  async make(photo: Uint8Array, signal: AbortSignal): Promise<DeviceFreshLook> {
    const { made } = this.#options;
    if (!made) throw new LookProblem(LOOK_PROBLEMS.UNAVAILABLE);
    const { look, frame } = await made.make(photo, signal);
    return { look: madeLook(look), frame };
  }

  async remove(lookId: string): Promise<DeviceLooks | undefined> {
    if (!(await this.#options.made?.remove(lookId))) return undefined;
    const { lookId: worn } = await this.#options.store.read(this.#scope());
    if (worn === lookId) return this.choose(DEFAULT_LOOK);
    this.#options.onChanged();
    return this.list();
  }

  async picture(digest: string): Promise<Uint8Array | undefined> {
    const file = this.#shelf.pictures.get(digest);
    return file === undefined ? this.#options.made?.picture(digest) : readFileSync(file);
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async #made(): Promise<readonly DeviceLook[]> {
    return ((await this.#options.made?.kept()) ?? []).map(madeLook);
  }

  #has(lookId: string): boolean {
    return this.#shelf.looks.some(({ id }) => id === lookId);
  }

  #shown(
    { lookId, ownerHasSpoken }: Awaited<ReturnType<OwnerLookStorePort["read"]>>,
    made: readonly DeviceLook[],
  ): DeviceLooks {
    const looks = [...this.#shelf.looks, ...made];
    return {
      current: looks.find(({ id }) => id === lookId)?.id ?? DEFAULT_LOOK,
      firstMeeting: lookId === null && !ownerHasSpoken,
      looks,
      making: this.#options.made ? { company: this.#options.made.company } : null,
    };
  }
}

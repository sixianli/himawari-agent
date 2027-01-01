import type { PayloadRef } from "./common.js";
import type { OwnerLookScope } from "./owner-looks.js";

export interface MadeLookPicture {
  readonly picture: string;
  readonly digest: string;
  readonly contentRef: PayloadRef;
}

export interface MadeLook {
  readonly id: string;
  readonly drawnRef: PayloadRef;
  readonly place: string;
  readonly madeAt: string;
  readonly keptAt: string | null;
  readonly pictures: readonly MadeLookPicture[];
}

export interface PictureDrawing {
  readonly id: string;
  readonly drawnAt: string;
  readonly model: string;
  readonly costMicros: number;
  readonly confirmed: boolean;
}

export interface MadeLookStorePort {
  list(input: OwnerLookScope): Promise<readonly MadeLook[]>;
  propose(
    input: OwnerLookScope & {
      readonly look: Omit<MadeLook, "keptAt" | "pictures">;
      readonly picture: MadeLookPicture;
    },
  ): Promise<void>;
  keep(input: OwnerLookScope & { readonly lookId: string; readonly now: string }): Promise<boolean>;
  addPicture(
    input: OwnerLookScope & { readonly lookId: string; readonly picture: MadeLookPicture },
  ): Promise<boolean>;
  remove(input: OwnerLookScope & { readonly lookId: string }): Promise<boolean>;
  recordDrawing(input: OwnerLookScope & { readonly drawing: PictureDrawing }): Promise<void>;
  drawnSince(input: OwnerLookScope & { readonly since: string }): Promise<number>;
}

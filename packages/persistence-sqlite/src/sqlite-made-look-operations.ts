import type {
  MadeLook,
  MadeLookPicture,
  MadeLookStorePort,
  OwnerLookScope,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";

type Input<TName extends keyof MadeLookStorePort> = Parameters<MadeLookStorePort[TName]>[0];

export class SqliteMadeLookOperations {
  private readonly database: Database.Database;
  private readonly assertDiskHeadroom: () => void;

  constructor(database: Database.Database, assertDiskHeadroom: () => void) {
    this.database = database;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  readonly operations = {
    "madeLooks.list": (payload: OwnerLookScope) => this.list(payload),
    "madeLooks.propose": (payload: Input<"propose">) => this.propose(payload),
    "madeLooks.keep": (payload: Input<"keep">) => this.keep(payload),
    "madeLooks.addPicture": (payload: Input<"addPicture">) => this.addPicture(payload),
    "madeLooks.remove": (payload: Input<"remove">) => this.remove(payload),
    "madeLooks.recordDrawing": (payload: Input<"recordDrawing">) => this.recordDrawing(payload),
    "madeLooks.drawnSince": (payload: Input<"drawnSince">) => this.drawnSince(payload),
  };

  private list({ ownerId, agentId }: OwnerLookScope): readonly MadeLook[] {
    const looks = this.database
      .prepare(
        `SELECT id, drawn_ref AS drawnRef, place_json AS place, made_at AS madeAt, kept_at AS keptAt
           FROM made_looks WHERE owner_id = ? AND agent_id = ? ORDER BY made_at, id`,
      )
      .all(ownerId, agentId) as Omit<MadeLook, "pictures">[];
    const pictures = this.database.prepare(
      `SELECT picture, digest, content_ref AS contentRef FROM made_look_pictures
        WHERE look_id = ? ORDER BY picture`,
    );
    return looks.map((look) => ({
      ...look,
      pictures: pictures.all(look.id) as MadeLookPicture[],
    }));
  }

  private propose({ ownerId, agentId, look, picture }: Input<"propose">): void {
    this.assertDiskHeadroom();
    this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO made_looks (id, owner_id, agent_id, drawn_ref, place_json, made_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(look.id, ownerId, agentId, look.drawnRef, look.place, look.madeAt);
      this.insertPicture(look.id, picture);
    })();
  }

  private keep({ ownerId, agentId, lookId, now }: Input<"keep">): boolean {
    this.assertDiskHeadroom();
    return (
      this.database
        .prepare(
          `UPDATE made_looks SET kept_at = coalesce(kept_at, ?)
            WHERE id = ? AND owner_id = ? AND agent_id = ?`,
        )
        .run(now, lookId, ownerId, agentId).changes === 1
    );
  }

  private addPicture({ ownerId, agentId, lookId, picture }: Input<"addPicture">): boolean {
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      if (!this.owned(ownerId, agentId, lookId)) return false;
      this.insertPicture(lookId, picture);
      return true;
    })();
  }

  private remove({ ownerId, agentId, lookId }: Input<"remove">): boolean {
    return this.database.transaction(() => {
      if (!this.owned(ownerId, agentId, lookId)) return false;
      const refs = this.database
        .prepare(
          `SELECT drawn_ref FROM made_looks WHERE id = @lookId
            UNION SELECT content_ref FROM made_look_pictures WHERE look_id = @lookId`,
        )
        .pluck()
        .all({ lookId }) as string[];
      this.database.prepare("DELETE FROM made_looks WHERE id = ?").run(lookId);
      const forget = this.database.prepare("DELETE FROM payloads WHERE ref = ?");
      for (const ref of refs) forget.run(ref);
      return true;
    })();
  }

  private recordDrawing({ ownerId, agentId, drawing }: Input<"recordDrawing">): void {
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO picture_drawings (id, owner_id, agent_id, drawn_at, model, cost_micros, confirmed)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        drawing.id,
        ownerId,
        agentId,
        drawing.drawnAt,
        drawing.model,
        drawing.costMicros,
        drawing.confirmed ? 1 : 0,
      );
  }

  private drawnSince({ ownerId, agentId, since }: Input<"drawnSince">): number {
    return this.database
      .prepare(
        `SELECT coalesce(sum(cost_micros), 0) FROM picture_drawings
          WHERE owner_id = ? AND agent_id = ? AND drawn_at >= ?`,
      )
      .pluck()
      .get(ownerId, agentId, since) as number;
  }

  private owned(ownerId: string, agentId: string, lookId: string): boolean {
    return (
      this.database
        .prepare("SELECT 1 FROM made_looks WHERE id = ? AND owner_id = ? AND agent_id = ?")
        .get(lookId, ownerId, agentId) !== undefined
    );
  }

  private insertPicture(lookId: string, { picture, digest, contentRef }: MadeLookPicture): void {
    this.database
      .prepare(
        `INSERT INTO made_look_pictures (look_id, picture, digest, content_ref) VALUES (?, ?, ?, ?)`,
      )
      .run(lookId, picture, digest, contentRef);
  }
}

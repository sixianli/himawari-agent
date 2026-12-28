export interface PlannedPiece {
  readonly title: string;
  readonly threadId: string;
  readonly waitsFor: readonly string[];
  readonly covers: readonly string[];
  readonly touches: readonly string[];
  readonly keeps: readonly string[];
}

export function piecesInACircle(pieces: readonly PlannedPiece[]): readonly string[] {
  let left = pieces;
  for (;;) {
    const waiting = left.filter(({ waitsFor }) =>
      waitsFor.some((threadId) => left.some((other) => other.threadId === threadId)),
    );
    if (waiting.length === left.length) return left.map(({ title }) => title);
    left = waiting;
  }
}

export function oneWalksFirst<
  Piece extends Pick<PlannedPiece, "threadId" | "waitsFor"> & { readonly readOnly: boolean },
>(pieces: readonly Piece[]): readonly Piece[] {
  const [first, ...others] = pieces.filter(
    (piece, _index, all) =>
      !piece.readOnly &&
      piece.waitsFor.length > 0 &&
      all.filter((other) => !other.readOnly && sameWaits(piece, other)).length > 2,
  );
  if (!first) return pieces;
  const behind = new Set(
    others.filter((piece) => sameWaits(piece, first)).map(({ threadId }) => threadId),
  );
  return pieces.map((piece) =>
    behind.has(piece.threadId)
      ? { ...piece, waitsFor: [...piece.waitsFor, first.threadId] }
      : piece,
  );
}

type Waits = Pick<PlannedPiece, "waitsFor">;

const sameWaits = (one: Waits, other: Waits) =>
  one.waitsFor.length === other.waitsFor.length &&
  one.waitsFor.every((threadId) => other.waitsFor.includes(threadId));

function ordered(pieces: readonly PlannedPiece[], from: PlannedPiece, to: PlannedPiece): boolean {
  const seen = new Set<string>();
  const next = [...from.waitsFor];
  for (let threadId = next.pop(); threadId !== undefined; threadId = next.pop()) {
    if (threadId === to.threadId) return true;
    if (seen.has(threadId)) continue;
    seen.add(threadId);
    next.push(...(pieces.find((one) => one.threadId === threadId)?.waitsFor ?? []));
  }
  return false;
}

export function touchedBy<Piece extends PlannedPiece>(
  pieces: readonly Piece[],
  requirementId: string,
): readonly { readonly piece: Piece; readonly waits: boolean }[] {
  const found = new Map(
    pieces
      .filter(({ covers }) => covers.includes(requirementId))
      .map((piece) => [piece.threadId, { piece, waits: false }]),
  );
  for (const { piece } of found.values())
    for (const other of pieces)
      if (other.waitsFor.includes(piece.threadId) && !found.has(other.threadId))
        found.set(other.threadId, { piece: other, waits: true });
  return [...found.values()];
}

const place = (path: string) => path.replace(/^[./]+/u, "").replace(/[/*]+$/u, "");

export function samePlace(one: string, other: string): string | undefined {
  const [short, long] = [place(one), place(other)].sort((a, b) => a.length - b.length) as [
    string,
    string,
  ];
  return short === "" || long === short || long.startsWith(`${short}/`) ? long : undefined;
}

export function overlappingPieces(
  underway: readonly PlannedPiece[],
  fresh: readonly PlannedPiece[],
): readonly string[] {
  const all = [...underway, ...fresh];
  return fresh.flatMap((piece, index) =>
    [...underway, ...fresh.slice(0, index)].flatMap((other) => {
      if (ordered(all, piece, other) || ordered(all, other, piece)) return [];
      const shared = piece.touches.flatMap((path) =>
        other.touches.flatMap((theirs) => samePlace(path, theirs) ?? []),
      );
      return shared.length === 0
        ? []
        : [`${other.title}、${piece.title}：${[...new Set(shared)].join("、")}`];
    }),
  );
}

export function keptTwice(
  underway: readonly PlannedPiece[],
  fresh: readonly PlannedPiece[],
): readonly string[] {
  const all = [...underway, ...fresh];
  return fresh.flatMap((piece, index) =>
    [...underway, ...fresh.slice(0, index)].flatMap((other) => {
      if (ordered(all, piece, other) || ordered(all, other, piece)) return [];
      const both = piece.keeps.filter((path) =>
        other.keeps.some((theirs) => place(theirs) === place(path)),
      );
      return both.length === 0 ? [] : [`${other.title}、${piece.title}：${both.join("、")}`];
    }),
  );
}

export function alreadyCovered(
  underway: readonly PlannedPiece[],
  fresh: readonly PlannedPiece[],
): readonly string[] {
  return fresh.flatMap((piece) =>
    underway
      .filter(({ covers }) => covers.some((id) => piece.covers.includes(id)))
      .map((other) => `${other.title}、${piece.title}`),
  );
}

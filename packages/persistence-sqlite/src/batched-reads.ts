interface WaitingRead<Key, Value> {
  readonly key: Key;
  readonly resolve: (value: Value | PromiseLike<Value>) => void;
}

export function batchedReads<Key, Value>(input: {
  readonly maximum: number;
  readonly readOne: (key: Key) => Promise<Value>;
  readonly readMany: (keys: readonly Key[]) => Promise<readonly Value[]>;
}): (key: Key) => Promise<Value> {
  let waiting: WaitingRead<Key, Value>[] = [];

  const readAlone = ({ key, resolve }: WaitingRead<Key, Value>) => resolve(input.readOne(key));

  const readTogether = async (group: readonly WaitingRead<Key, Value>[]) => {
    try {
      const values = await input.readMany(group.map(({ key }) => key));
      group.forEach(({ resolve }, index) => {
        resolve(values[index] as Value);
      });
    } catch {
      group.forEach(readAlone);
    }
  };

  const send = () => {
    const all = waiting;
    waiting = [];
    for (let start = 0; start < all.length; start += input.maximum) {
      const group = all.slice(start, start + input.maximum);
      if (group.length === 1) group.forEach(readAlone);
      else void readTogether(group);
    }
  };

  return (key) =>
    new Promise<Value>((resolve) => {
      waiting.push({ key, resolve });
      if (waiting.length === 1) queueMicrotask(send);
    });
}

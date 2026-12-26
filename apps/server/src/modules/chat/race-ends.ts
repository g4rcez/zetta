/**
 * For a loop that waits for its next piece or for the end of the run: `race(next)` settles like `Promise.race([next, ...ends])`.
 * `Promise.race` itself would not do. It leaves a reaction on every end each time it is called, and each reaction keeps the piece of its
 * turn in memory until that end settles, so a run would hold all it ever printed. Here each end is listened to once.
 */
export function raceEnds<E>(...ends: Promise<E>[]) {
  let ended: Promise<E> | undefined;
  let wake: ((end: Promise<E>) => void) | undefined;
  for (const end of ends) {
    const settled = () => {
      ended ??= end;
      wake?.(end);
    };
    end.then(settled, settled);
  }
  return <T extends Promise<unknown>[]>(...next: T): Promise<Awaited<T[number]> | E> => {
    const pieces = next as Promise<Awaited<T[number]>>[];
    if (ended) return Promise.race([...pieces, ended]);
    return new Promise((resolve, reject) => {
      wake = resolve;
      for (const piece of pieces) piece.then(resolve, reject);
    });
  };
}

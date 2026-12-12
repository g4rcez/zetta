import { useEffect, useState } from "react";

/** The time now in milliseconds, read again every `everyMs` while the component is mounted. The timer stops when it unmounts. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

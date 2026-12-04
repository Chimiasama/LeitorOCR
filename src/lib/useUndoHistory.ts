import { useCallback, useRef, useState } from 'react';

export function useUndoHistory<T>() {
  const entries = useRef<T[]>([]);
  const group = useRef<string | undefined>(undefined);
  const [count, setCount] = useState(0);

  const endGroup = useCallback(() => { group.current = undefined; }, []);
  const record = useCallback((entry: T, editGroup?: string) => {
    if (editGroup && group.current === editGroup) return;
    group.current = editGroup;
    entries.current.push(entry);
    if (entries.current.length > 5) entries.current.shift();
    setCount(entries.current.length);
  }, []);
  const take = useCallback(() => {
    const entry = entries.current.pop();
    endGroup();
    setCount(entries.current.length);
    return entry;
  }, [endGroup]);
  const clear = useCallback(() => {
    entries.current = [];
    endGroup();
    setCount(0);
  }, [endGroup]);

  return { count, record, take, clear, endGroup };
}

import { useSyncExternalStore } from 'react';

export interface Store<T> {
  get(): T;
  set(patch: Partial<T>): void;
  subscribe(fn: () => void): () => void;
}

/** A small observable that survives reloads. Falls back to memory where storage is blocked. */
export function createStore<T extends object>(key: string, initial: T): Store<T> {
  let state = initial;
  try {
    state = { ...initial, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<T>) };
  } catch {
    /* private mode, sandboxed frame or corrupt data: start fresh */
  }
  const subs = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      try {
        localStorage.setItem(key, JSON.stringify(state));
      } catch {
        /* not persisted, still applied */
      }
      subs.forEach((f) => f());
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}

export const useStore = <T,>(s: Store<T>) => useSyncExternalStore(s.subscribe, s.get);

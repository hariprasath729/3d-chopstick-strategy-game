import { createContext, useContext, useSyncExternalStore } from 'react';
import { match } from '../game/Match';
import type { Table } from '../game/Table';

/** The match on the table: the local one, or the one the server referees. */
export const TableContext = createContext<Table>(match);
export const useTable = () => useContext(TableContext);
export function useSnapshot() {
  const table = useTable();
  return useSyncExternalStore(table.subscribe, table.snapshot);
}

// API facade. Today it serves the in-memory mock db; later each function
// becomes a fetch() to the FastAPI backend with the same signature.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { db, newId, type Row } from '@/mocks/db';

const delay = <T,>(v: T, ms = 120) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), ms));

export const api = {
  list: (collection: string) => delay(db[collection] ?? []),
  get: (collection: string, id: string) => delay((db[collection] ?? []).find((r) => r.id === id) ?? null),
  create: (collection: string, data: Partial<Row>) => {
    const row = { id: newId(collection), active: true, ...data } as Row;
    (db[collection] ??= []).unshift(row);
    return delay(row);
  },
  update: (collection: string, id: string, patch: Partial<Row>) => {
    const row = (db[collection] ?? []).find((r) => r.id === id);
    if (row) Object.assign(row, patch);
    return delay(row ?? null);
  },
  bulkUpdate: (collection: string, ids: string[], patch: Partial<Row>) => {
    (db[collection] ?? []).forEach((r) => ids.includes(r.id) && Object.assign(r, patch));
    return delay(ids.length);
  },
  remove: (collection: string, ids: string[]) => {
    db[collection] = (db[collection] ?? []).filter((r) => !ids.includes(r.id));
    return delay(ids.length);
  },
};

export function useList(collection: string) {
  return useQuery({ queryKey: [collection], queryFn: () => api.list(collection) });
}
export function useItem(collection: string, id?: string) {
  return useQuery({ queryKey: [collection, id], queryFn: () => api.get(collection, id!), enabled: !!id });
}
export function useMutate(collection: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: [collection] });
  return {
    create: useMutation({ mutationFn: (d: Partial<Row>) => api.create(collection, d), onSuccess: done }),
    update: useMutation({ mutationFn: (a: { id: string; patch: Partial<Row> }) => api.update(collection, a.id, a.patch), onSuccess: done }),
    bulk: useMutation({ mutationFn: (a: { ids: string[]; patch: Partial<Row> }) => api.bulkUpdate(collection, a.ids, a.patch), onSuccess: done }),
    remove: useMutation({ mutationFn: (ids: string[]) => api.remove(collection, ids), onSuccess: done }),
  };
}
/** Synchronous read for option lists (dictionaries are small and already loaded). */
export const options = (collection: string, field = 'name') => (db[collection] ?? []).map((r) => String(r[field]));

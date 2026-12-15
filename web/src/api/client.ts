// Фасад API: коллекции из REMOTE идут на сервер (когда он запущен),
// остальные пока работают на mock-данных с той же сигнатурой.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { db, newId, type Row } from "@/mocks/db";
import { isServerMode } from "./auth";
import { REMOTE } from "./remote";
import { ApiError } from "./http";

const remote = (collection: string) =>
  isServerMode() ? REMOTE[collection] : undefined;

/** Серверный режим: раздел без серверного API не должен «сохранять» в память браузера — данные пропали бы при перезагрузке. */
function guardLocalWrite(collection: string) {
  if (isServerMode()) throw new ApiError(501, "not_connected", `Раздел пока не подключён к серверу — сохранение недоступно (${collection})`);
}

const delay = <T>(v: T, ms = 120) =>
  new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), ms));

export const api = {
  list: async (collection: string): Promise<Row[]> => {
    const r = remote(collection);
    if (!r) return delay(db[collection] ?? []);
    const rows = await r.list();
    db[collection] = rows; // кэш для синхронных списков выбора (options)
    return structuredClone(rows);
  },
  get: async (collection: string, id: string): Promise<Row | null> => {
    const r = remote(collection);
    if (r) return (await r.list()).find((x) => x.id === id) ?? null;
    return delay((db[collection] ?? []).find((r) => r.id === id) ?? null);
  },
  create: async (collection: string, data: Partial<Row>): Promise<Row> => {
    const r = remote(collection);
    if (r) return r.create(data);
    guardLocalWrite(collection);
    const row = { id: newId(collection), active: true, ...data } as Row;
    (db[collection] ??= []).unshift(row);
    return delay(row);
  },
  update: async (
    collection: string,
    id: string,
    patch: Partial<Row>,
  ): Promise<Row | null> => {
    const r = remote(collection);
    if (r) return r.update(id, patch);
    guardLocalWrite(collection);
    const row = (db[collection] ?? []).find((r) => r.id === id);
    if (row) Object.assign(row, patch);
    return delay(row ?? null);
  },
  bulkUpdate: async (
    collection: string,
    ids: string[],
    patch: Partial<Row>,
  ): Promise<number> => {
    const r = remote(collection);
    if (r?.bulk) return r.bulk(ids, patch);
    if (r) {
      for (const id of ids) await r.update(id, patch);
      return ids.length;
    }
    guardLocalWrite(collection);
    (db[collection] ?? []).forEach(
      (r) => ids.includes(r.id) && Object.assign(r, patch),
    );
    return delay(ids.length);
  },
  remove: async (collection: string, ids: string[]): Promise<number> => {
    const r = remote(collection);
    if (r?.remove) return r.remove(ids);
    guardLocalWrite(collection);
    db[collection] = (db[collection] ?? []).filter((r) => !ids.includes(r.id));
    return delay(ids.length);
  },
};

export function useList(collection: string) {
  return useQuery({
    queryKey: [collection],
    queryFn: () => api.list(collection),
  });
}
export function useItem(collection: string, id?: string) {
  return useQuery({
    queryKey: [collection, id],
    queryFn: () => api.get(collection, id!),
    enabled: !!id,
  });
}
export function useMutate(collection: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: [collection] });
  return {
    create: useMutation({
      mutationFn: (d: Partial<Row>) => api.create(collection, d),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: (a: { id: string; patch: Partial<Row> }) =>
        api.update(collection, a.id, a.patch),
      onSuccess: done,
    }),
    bulk: useMutation({
      mutationFn: (a: { ids: string[]; patch: Partial<Row> }) =>
        api.bulkUpdate(collection, a.ids, a.patch),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: (ids: string[]) => api.remove(collection, ids),
      onSuccess: done,
    }),
  };
}
/** Synchronous read for option lists (dictionaries are small and already loaded). */
export const options = (collection: string, field = "name") =>
  (db[collection] ?? []).map((r) => String(r[field]));

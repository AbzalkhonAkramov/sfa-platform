// Коллекции, которые уже живут на сервере. Остальные пока берутся из mock-данных.
import type { Row } from "@/mocks/db";
import { ApiError, http } from "./http";
import { REF_ADAPTERS, type Adapter } from "./remoteRef";
import { STOCK_ADAPTERS } from "./stockDocs";
import { ORDER_ADAPTERS } from "./orders";
import { FIN_ADAPTERS } from "./finance";

export const ROLE_CODES: Record<string, string> = {
  Администратор: "admin",
  Менеджер: "manager",
  Супервайзер: "supervisor",
  Оператор: "operator",
  Кассир: "cashier",
  Складчик: "storekeeper",
  Агент: "agent",
  Экспедитор: "expeditor",
  Мерчендайзер: "merchandiser",
  Партнёр: "partner",
};
export const ROLE_NAMES = Object.fromEntries(
  Object.entries(ROLE_CODES).map(([n, c]) => [c, n]),
);

const userIn = (u: any): Row => ({
  id: u.id,
  login: u.login,
  name: u.full_name,
  role: ROLE_NAMES[u.role_code] ?? u.role_code,
  roleCode: u.role_code,
  phone: u.phone ?? "",
  email: u.email ?? "",
  active: u.is_active,
  mustChange: u.must_change_password,
  lastLogin: u.last_login_at,
  createdAt: u.created_at,
});

const userOut = (d: Partial<Row>) => {
  const o: Record<string, unknown> = {};
  if ("name" in d) o.full_name = d.name;
  if ("login" in d) o.login = d.login;
  if ("role" in d) o.role_code = ROLE_CODES[d.role as string] ?? d.role;
  if ("phone" in d) o.phone = d.phone || null;
  if ("email" in d) o.email = d.email || null;
  if ("active" in d) o.is_active = !!d.active;
  if (d.password) o.password = d.password;
  return o;
};

export const REMOTE: Record<string, Adapter> = {
  ...REF_ADAPTERS,
  ...STOCK_ADAPTERS,
  ...ORDER_ADAPTERS,
  ...FIN_ADAPTERS,
  users: {
    list: async () =>
      (await http<{ items: any[] }>("/users?limit=500")).items.map(userIn),
    create: async (d) => {
      const body = userOut(d);
      delete body.is_active;
      const r = await http<{ user: any; temp_password: string | null }>(
        "/users",
        { method: "POST", json: body },
      );
      if (d.active === false)
        await http(`/users/${r.user.id}`, {
          method: "PATCH",
          json: { is_active: false },
        });
      return { ...userIn(r.user), tempPassword: r.temp_password };
    },
    update: async (id, patch) => {
      const body = userOut(patch);
      delete body.login; // логин не меняется
      delete body.password;
      return userIn(
        await http(`/users/${id}`, { method: "PATCH", json: body }),
      );
    },
    remove: async () => {
      throw new ApiError(
        409,
        "no_delete",
        "Учётные записи не удаляются — деактивируйте их",
      );
    },
  },
};

export const resetUserPassword = async (id: string) =>
  (
    await http<{ temp_password: string }>(`/users/${id}/reset-password`, {
      method: "POST",
    })
  ).temp_password;

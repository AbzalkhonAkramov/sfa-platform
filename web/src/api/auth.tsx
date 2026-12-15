import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  http,
  refreshSession,
  setAccessToken,
  setSessionLostHandler,
} from "./http";
import { REMOTE } from "./remote";
import { preloadServerData, type Adapter } from "./remoteRef";
import { STOCK_ADAPTERS } from "./stockDocs";
import { db } from "@/mocks/db";

// после справочников: пользователи, склад, рейсы; затем заказы (их строки ссылаются на рейсы)
const FIN_PRELOAD = ['payments', 'supplierPayments', 'expenses', 'cashIncomes', 'cashTransfers', 'clientOpenings', 'supplierOpenings', 'employeeBalances'];
/** Серверный режим: демо-данные коллекций без серверного адаптера не показываем — страница будет пустой, а не выдуманной. */
let mockCleared = false;
function clearMockData() {
  if (mockCleared) return;
  const keep = new Set([...Object.keys(REMOTE), "company"]);
  for (const k of Object.keys(db)) if (!keep.has(k)) db[k] = [];
  mockCleared = true;
}

const PRELOAD = (): Record<string, Adapter>[] => [
  { users: REMOTE.users, ...STOCK_ADAPTERS, trips: REMOTE.trips, cashboxes: REMOTE.cashboxes },
  { orders: REMOTE.orders },
  Object.fromEntries(FIN_PRELOAD.map((c) => [c, REMOTE[c]])),
];

export type Me = {
  id: string;
  login: string;
  full_name: string;
  role_code: string;
  role_name: string;
  permissions: string[];
  must_change_password: boolean;
};

/** demo — сервер не найден, работаем на вымышленных данных (только в режиме разработки). */
export type Mode = "loading" | "demo" | "server";

type Auth = {
  mode: Mode;
  me: Me | null;
  login: (login: string, password: string) => Promise<Me>;
  logout: () => Promise<void>;
  reloadMe: () => Promise<Me | null>;
  can: (perm: string) => boolean;
};

const Ctx = createContext<Auth | null>(null);
let currentMode: Mode = "loading";
export const isServerMode = () => currentMode === "server";

async function detectServer(): Promise<boolean> {
  if (import.meta.env.PROD) return true;
  if (import.meta.env.VITE_DEMO === "1") return false;
  try {
    const r = await fetch("/api/health", { signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode>("loading");
  const [me, setMe] = useState<Me | null>(null);

  const reloadMe = useCallback(async () => {
    try {
      const m = await http<Me>("/auth/me");
      clearMockData();
      if (!m.must_change_password) await preloadServerData(PRELOAD());
      setMe(m);
      return m;
    } catch {
      setMe(null);
      return null;
    }
  }, []);

  useEffect(() => {
    setSessionLostHandler(() => setMe(null));
    (async () => {
      const server = await detectServer();
      currentMode = server ? "server" : "demo";
      if (server) clearMockData();
      if (server && (await refreshSession())) await reloadMe();
      setMode(currentMode);
    })();
  }, [reloadMe]);

  const value = useMemo<Auth>(
    () => ({
      mode,
      me,
      reloadMe,
      login: async (login, password) => {
        const t = await http<{ access_token: string }>("/auth/login", {
          method: "POST",
          json: { login, password },
        });
        setAccessToken(t.access_token);
        const m = await http<Me>("/auth/me");
        clearMockData();
      if (!m.must_change_password) await preloadServerData(PRELOAD());
        setMe(m);
        return m;
      },
      logout: async () => {
        try {
          await http("/auth/logout", { method: "POST" });
        } finally {
          setAccessToken(null);
          setMe(null);
        }
      },
      can: (perm) => mode === "demo" || !!me?.permissions.includes(perm),
    }),
    [mode, me, reloadMe],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): Auth {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth вне AuthProvider");
  return v;
}

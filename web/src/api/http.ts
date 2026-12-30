// HTTP-клиент к серверу Agentify. Access-токен хранится только в памяти,
// refresh-токен — в httpOnly cookie (JS его не видит).
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSessionLost: (() => void) | null = null;

export const setAccessToken = (t: string | null) => (accessToken = t);
export const setSessionLostHandler = (fn: () => void) => (onSessionLost = fn);

async function parse(res: Response): Promise<any> {
  if (res.status === 204) return null;
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const d = body?.detail;
    if (d && typeof d === "object" && !Array.isArray(d))
      throw new ApiError(
        res.status,
        d.code ?? "error",
        d.message ?? "Ошибка сервера",
      );
    if (Array.isArray(d))
      throw new ApiError(
        res.status,
        "validation",
        d
          .map((x: any) => `${(x.loc ?? []).slice(-1)[0] ?? ""}: ${x.msg}`)
          .join("; "),
      );
    throw new ApiError(
      res.status,
      "error",
      res.status >= 500
        ? "Сервер недоступен или ошибка на сервере"
        : `Ошибка ${res.status}`,
    );
  }
  return body;
}

const doRefresh = () =>
  fetch("/api/auth/refresh", {
    method: "POST",
    credentials: "same-origin",
  }).then(parse);

export async function refreshSession(): Promise<boolean> {
  refreshing ??= doRefresh()
    // другая вкладка только что обновила сессию: cookie уже новая — повторяем один раз
    .catch((e) =>
      e instanceof ApiError && e.code === "refresh_race"
        ? new Promise((r) => setTimeout(r, 300)).then(doRefresh)
        : Promise.reject(e),
    )
    .then((b) => {
      setAccessToken(b.access_token);
      return true;
    })
    .catch(() => {
      setAccessToken(null);
      return false;
    })
    .finally(() => (refreshing = null));
  return refreshing;
}

export async function http<T = any>(
  path: string,
  init: RequestInit & { json?: unknown } = {},
  retry = true,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set("Content-Type", "application/json");
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  const res = await fetch(`/api${path}`, {
    ...init,
    headers,
    credentials: "same-origin",
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  if (res.status === 401 && retry && !path.startsWith("/auth/")) {
    if (await refreshSession()) return http<T>(path, init, false);
    onSessionLost?.();
  }
  return parse(res);
}

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Неизвестная ошибка";

/** Скачивание файла с сервера (xlsx и т.п.) с тем же входом, что у http(). */
export async function downloadFile(path: string, json: unknown, fallbackName: string, retry = true): Promise<void> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  const res = await fetch(`/api${path}`, { method: "POST", headers, credentials: "same-origin", body: JSON.stringify(json) });
  if (res.status === 401 && retry) {
    if (await refreshSession()) return downloadFile(path, json, fallbackName, false);
    onSessionLost?.();
  }
  if (!res.ok) await parse(res);
  const cd = res.headers.get("Content-Disposition") ?? "";
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const name = m ? decodeURIComponent(m[1]) : fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

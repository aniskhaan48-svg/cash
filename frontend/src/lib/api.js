const API_PROXY_BASE = "/api/backend";
const pendingWrites = new Map();

function sendRequest(path, options, headers) {
  const method = (options.method || "GET").toUpperCase();
  const protectedWrite = ["POST", "PUT", "DELETE"].includes(method) &&
    /^\/api\/(transactions|opening-balances|inventory|treasury)(\/|$)/.test(path);
  if (!protectedWrite) return fetch(apiUrl(path), { ...options, headers, cache: "no-store" });

  // Keep the same key after a lost response so retrying the unchanged form
  // returns the original result. Concurrent clicks share one network request.
  const signature = JSON.stringify([headers.get("Authorization"), method, path, options.body, headers.get("Idempotency-Key")]);
  let pending = pendingWrites.get(signature);
  if (!pending) {
    pending = { key: headers.get("Idempotency-Key") || crypto.randomUUID(), request: null };
    pendingWrites.set(signature, pending);
  }
  headers.set("Idempotency-Key", pending.key);
  if (!pending.request) {
    pending.request = fetch(apiUrl(path), { ...options, headers, cache: "no-store" }).then((response) => {
      if (response.status < 500) pendingWrites.delete(signature);
      return response;
    }).finally(() => { pending.request = null; });
  }
  return pending.request.then((response) => response.clone());
}

export function apiUrl(path) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_PROXY_BASE}${normalizedPath}`;
}

export async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});

  if (typeof window !== "undefined") {
    const token = localStorage.getItem("token");
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  const response = await sendRequest(path, options, headers);

  if (
    response.status === 401 &&
    typeof window !== "undefined" &&
    !path.startsWith("/api/auth")
  ) {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    window.location.href = "/login";
  }

  return response;
}

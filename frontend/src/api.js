// Single place for HTTP. Never substitutes fake data: failures are thrown.
export async function request(path, { method = "GET", body, signal } = {}) {
  let res;
  try {
    res = await fetch("/api" + path, {
      method,
      signal,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("Backend unreachable. Start it with: python -m uvicorn backend.main:app --port 8000");
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch (_) { /* keep statusText */ }
    throw new Error(`${res.status}: ${detail}`);
  }
  return res.json();
}

export const get = (p, signal) => request(p, { signal });
export const post = (p, body, signal) => request(p, { method: "POST", body: body ?? {}, signal });
export const put = (p, body, signal) => request(p, { method: "PUT", body, signal });

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason || new DOMException("Aborted", "AbortError"));
  const onAbort = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    reject(signal.reason || new DOMException("Aborted", "AbortError"));
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  signal?.addEventListener("abort", onAbort, { once: true });
});
export async function fetchWithRetry(input, init = {}, { retries = 2, baseDelayMs = 250 } = {}) {
  const method = String(init.method || "GET").toUpperCase();
  const canRetry = method === "GET" || method === "HEAD" || Boolean(new Headers(init.headers).get("Idempotency-Key"));
  let attempt = 0;
  while (true) {
    try {
      const response = await fetch(input, init);
      if (!canRetry || !RETRYABLE_STATUS.has(response.status) || attempt >= retries) return response;
      const retryAfter = Number(response.headers.get("Retry-After"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(5000, retryAfter * 1000)
        : Math.min(4000, baseDelayMs * (2 ** attempt));
      await wait(delay, init.signal);
    } catch (error) {
      if (error?.name === "AbortError" || !canRetry || attempt >= retries) throw error;
      await wait(Math.min(4000, baseDelayMs * (2 ** attempt)), init.signal);
    }
    attempt++;
  }
}
export function withButtonBusy(button, label, task) {
  if (!button || button.dataset.busy === "true") return Promise.resolve(false);
  const original = button.textContent;
  button.dataset.busy = "true";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  if (label) button.textContent = label;
  return Promise.resolve().then(task).finally(() => {
    delete button.dataset.busy;
    button.disabled = false;
    button.removeAttribute("aria-busy");
    if (label) button.textContent = original;
  });
}
export function validateFormFields(fields) {
  const invalid = fields.find(({ element, validate }) => {
    if (!element) return false;
    const value = String(element.value ?? "").trim();
    const message = validate(value);
    element.setCustomValidity(message || "");
    return Boolean(message);
  });
  if (invalid) {
    invalid.element.reportValidity?.();
    invalid.element.focus?.();
    return false;
  }
  return true;
}
export function installGlobalErrorHandlers(notify = () => {}) {
  let lastMessage = "";
  let lastAt = 0;
  const report = message => {
    const now = Date.now();
    if (message === lastMessage && now - lastAt < 5000) return;
    lastMessage = message; lastAt = now;
    notify(message);
  };
  window.addEventListener("error", event => {
    if (event.target && event.target !== window) {
      console.error("DrMCQ resource load failed:", event.target?.src || event.target?.href || event.target);
      report("Some content could not be loaded. Check your connection and retry.");
      return;
    }
    console.error("DrMCQ runtime error:", event.error || event.message, {
      filename: event.filename, line: event.lineno, column: event.colno
    });
    const detail = event.error?.message || event.message || "";
    report(detail ? "DrMCQ error: " + detail : "DrMCQ encountered an error. Check the browser console for details.");
  });
  window.addEventListener("unhandledrejection", event => {
    console.error("Unhandled DrMCQ promise rejection:", event.reason);
    const reason = event.reason;
    const detail = reason instanceof Error ? reason.message : (typeof reason === "string" ? reason : "");
    report(detail ? "Request failed: " + detail : "A request could not be completed. Check your connection and try again.");
  });
  window.addEventListener("offline", () => {
    document.documentElement.dataset.connection = "offline";
    report("You are offline. DrMCQ will reconnect when your internet returns.");
  });
  window.addEventListener("online", () => {
    delete document.documentElement.dataset.connection;
    report("Connection restored. Retry any action that did not finish.");
  });
}

export const screenLifecycle = (() => {
  let screen = "";
  let controller = new AbortController();
  const timers = new Map();
  function clear(name) {
    const entry = timers.get(name);
    if (!entry) return;
    if (entry.kind === "interval") clearInterval(entry.id);
    else clearTimeout(entry.id);
    timers.delete(name);
  }
  function clearAll() { for (const name of [...timers.keys()]) clear(name); }
  return {
    enter(nextScreen) {
      if (screen === nextScreen) return;
      controller.abort();
      controller = new AbortController();
      clearAll();
      screen = nextScreen;
    },
    timeout(name, callback, delay) {
      clear(name);
      const id = setTimeout(() => { timers.delete(name); callback(); }, delay);
      timers.set(name, { id, kind: "timeout" });
      return id;
    },
    interval(name, callback, delay) {
      clear(name);
      const id = setInterval(callback, delay);
      timers.set(name, { id, kind: "interval" });
      return id;
    },
    clear,
    listen(target, type, listener, options = {}) {
      target.addEventListener(type, listener, { ...options, signal: controller.signal });
    },
    get activeScreen() { return screen; }
  };
})();

export function startINPMonitoring() {
  if (typeof PerformanceObserver === "undefined" ||
      !PerformanceObserver.supportedEntryTypes?.includes("event")) return;
  const interactions = new Map();
  let previousValue = 0;
  let observer;
  try {
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const interactionId = Number(entry.interactionId) || 0;
        if (!interactionId || !Number.isFinite(entry.duration)) continue;
        interactions.set(interactionId, Math.max(interactions.get(interactionId) || 0, entry.duration));
      }
      if (!interactions.size) return;
      const values = [...interactions.values()].sort((a, b) => b - a);
      // Approximate the 98th-percentile interaction latency from observed interactions.
      const index = Math.min(values.length - 1, Math.floor(values.length * 0.02));
      const value = Math.max(0, Math.round(values[index]));
      const report = {
        value,
        rating: value <= 200 ? "good" : value <= 500 ? "needs-improvement" : "poor",
        id: "drmcq-native-inp",
        delta: Math.max(0, value - previousValue)
      };
      previousValue = value;
      window.drmcqWebVitals = { ...(window.drmcqWebVitals || {}), INP: report };
      document.documentElement.dataset.inpMs = String(report.value);
      if (report.value > 200) console.warn("DrMCQ interaction latency exceeds the 200 ms target:", report);
    });
    observer.observe({ type: "event", buffered: true, durationThreshold: 16 });
    window.addEventListener("pagehide", () => observer.disconnect(), { once: true });
  } catch {
    observer?.disconnect();
  }
}

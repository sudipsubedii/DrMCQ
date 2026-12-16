(() => {
  let loading = null;
  let resolveReady;
  let rejectReady;
  window.drmcqPaymentsReady = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  // Fail closed until the verified payment module has loaded.
  const adminAccessReady = () => document.documentElement.dataset.drmcqAdmin === "true";
  window.drmcqPayments = {
    hasAccess: () => adminAccessReady(),
    isAdmin: adminAccessReady,
    getSubscriptions: () => [],
    refresh: () => loadPayments().then(api => api.refresh()),
    openSubscription: (...args) => loadPayments().then(api => api.openSubscription(...args))
  };

  const loadPayments = () => {
    if (!loading) {
      loading = import("./payments.js")
        .then(() => {
          const api = window.drmcqPayments;
          if (!api || typeof api.hasAccess !== "function") {
            throw new Error("DrMCQ payment module did not initialize.");
          }
          resolveReady(api);
          window.dispatchEvent(new Event("drmcq-payments-ready"));
          return api;
        })
        .catch(error => {
          rejectReady(error);
          console.error("DrMCQ payment features could not be loaded:", error);
          throw error;
        });
    }
    return loading;
  };

  window.addEventListener("drmcq-device-access-ready", () => {
    loadPayments().catch(() => {});
  }, { once: true });
  window.addEventListener("drmcq-admin-status-changed", () => {
    if (adminAccessReady()) loadPayments().catch(() => {});
  });

  if (document.documentElement.dataset.drmcqDeviceAccess === "trusted") {
    loadPayments().catch(() => {});
  }
})();

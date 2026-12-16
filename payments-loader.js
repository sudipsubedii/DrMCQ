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
      loading = import("./payments.js?v=20261216-payment-history-5")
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

  // Load the lightweight payment/entitlement controller before auth bootstrap
  // finishes. It must be listening when the device-ready event is dispatched;
  // the controller itself waits for trusted auth before making protected calls.
  window.drmcqPaymentsReady.catch(() => {});
  loadPayments().catch(() => {});
})();

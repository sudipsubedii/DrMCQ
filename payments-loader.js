(() => {
  let loading = null;
  let resolveReady;
  let rejectReady;
  window.drmcqPaymentsReady = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const loadPayments = () => {
    if (!loading) {
      loading = import("./payments.js?v=premium-account-glyph-gold-20261105-1")
        .then(() => {
          const api = window.drmcqPayments;
          if (!api || typeof api.hasAccess !== "function") {
            throw new Error("DrMCQ payment module did not initialize.");
          }
          resolveReady(api);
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

  if (document.documentElement.dataset.drmcqDeviceAccess === "trusted") {
    loadPayments().catch(() => {});
  }
})();

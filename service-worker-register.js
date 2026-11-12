if ("serviceWorker" in navigator && location.protocol === "https:") {
  let hadController = Boolean(navigator.serviceWorker.controller);
  let reloadingForUpdate = false;

  const offerUpdate = registration => {
    if (!registration.waiting || !hadController || document.getElementById("drmcqUpdateNotice")) return;
    const notice = document.createElement("div");
    notice.id = "drmcqUpdateNotice";
    notice.setAttribute("role", "status");
    notice.style.cssText = "position:fixed;z-index:10001;left:16px;right:16px;bottom:16px;max-width:520px;margin:auto;padding:13px 15px;border:1px solid #d9e7dc;border-radius:14px;background:#fff;color:#18221c;box-shadow:0 8px 30px #0002;display:flex;align-items:center;justify-content:space-between;gap:12px;font:13px system-ui,sans-serif";
    const message = document.createElement("span");
    message.textContent = "A DrMCQ update is ready.";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Refresh";
    button.style.cssText = "border:0;border-radius:9px;padding:9px 13px;background:#20b65a;color:#fff;font:inherit;font-weight:700;cursor:pointer";
    button.addEventListener("click", () => registration.waiting?.postMessage({ type: "SKIP_WAITING" }));
    notice.append(message, button);
    document.body.append(notice);
  };

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloadingForUpdate) return;
    reloadingForUpdate = true;
    location.reload();
  });

  navigator.serviceWorker.register("./sw.js").then(registration => {
    offerUpdate(registration);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed") offerUpdate(registration);
      });
    });
  }).catch(error => console.warn("DrMCQ offline support could not be registered:", error));
  navigator.serviceWorker.ready.then(() => { hadController = Boolean(navigator.serviceWorker.controller); }).catch(() => {});
}

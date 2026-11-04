const $ = selector => document.querySelector(selector);
const QR_DATA = {
  esewa: ["00000000000","00000000000","00000000000","00000000000","01fdf6137f0","0104d031410","0174f9db5d0","017547525d0","017564425d0","01057928410","01fd55557f0","0001b2ec000","01177ee9f90","00412e1aa20","00d7f3130c0","004847be780","0184ddaed30","00e16be0870","004fc78e9c0","01704dcc930","019687e9620","01ca2216260","012c9bdb180","009b46cd180","00d4989fd30","01791cdb280","007417869e0","0020b9cec00","01e76de9f00","00018213160","01fd13cb580","01042ba9190","017524adf20","01744243540","01743e5e500","0104bfdf600","01fd67f9810","00000000000","00000000000","00000000000","00000000000"],
  khalti: ["00000000000","00000000000","00000000000","00000000000","01fd2f937f0","01049c21410","017435cc5d0","0175d3b85d0","0175a1475d0","010542b1410","01fd55557f0","0001b0ee000","011732e8f90","00a94693a60","01e6bf563c0","0108fb08920","009d291c550","006b0c56a60","0176f6974c0","01296f8fbb0","01a74cc97a0","01a9a217620","0144bf9af60","0183c2db420","0055267d600","010b0d0aa00","007dc1cfee0","0008b89bfa0","01dcd6e9f10","0001de95120","01fd5b475a0","0104e91d120","0175d13df30","0174a843540","01744693180","0104979b980","01fdacebc10","00000000000","00000000000","00000000000","00000000000"]
};
function qrDataUrl(rows) {
  const size = 41;
  let path = "";
  rows.forEach((hexRow, y) => {
    const bits = BigInt("0x" + hexRow).toString(2).padStart(44, "0").slice(-size);
    let x = 0;
    while (x < size) {
      if (bits[x] !== "1") { x += 1; continue; }
      const first = x;
      while (x < size && bits[x] === "1") x += 1;
      const width = x - first;
      path += "M" + first + " " + y + "h" + width + "v1h-" + width + "z";
    }
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 41 41" shape-rendering="crispEdges"><rect width="41" height="41" fill="#fff"/><path fill="#000" d="' + path + '"/></svg>';
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
const PAYMENT_METHODS = {
  esewa: {
    label: "eSewa",
    qr: qrDataUrl(QR_DATA.esewa),
    walletId: "9745997040",
    holder: "Sandeep Subedi"
  },
  khalti: {
    label: "Khalti",
    qr: qrDataUrl(QR_DATA.khalti),
    walletId: "9745997040",
    holder: "Sandeep Subedi"
  }
};
const ADMIN_WHATSAPP = ["9779740261041", "9779745997040"];
let selectedMethod = "esewa";
let planConfig = null;
let lastRequest = null;

function setMessage(node, message, error = false) {
  if (!node) return;
  node.textContent = message || "";
  node.classList.toggle("is-error", Boolean(error));
}
async function paymentApi(action, { method = "GET", body = null } = {}) {
  const auth = window.drmcqAuth;
  if (!auth?.getIdToken || !auth?.getDeviceCredential || !auth.isDeviceAuthorized?.()) {
    throw new Error("Sign in and verify one of your registered devices before using payments.");
  }
  const headers = {
    Authorization: "Bearer " + await auth.getIdToken(),
    "X-DrMCQ-Device-Credential": auth.getDeviceCredential()
  };
  if (body !== null) headers["Content-Type"] = "application/json";
  const url = "/api/payments" + (method === "GET" ? "?action=" + encodeURIComponent(action) : "");
  const response = await fetch(url, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin"
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || "The payment service could not complete the request.");
  return data;
}
function formatNPR(value) {
  return "NPR " + Number(value || 0).toLocaleString("en-IN");
}
function renderMethod() {
  const details = PAYMENT_METHODS[selectedMethod];
  $("#paymentQr").src = details.qr;
  $("#paymentQr").alt = details.label + " personal payment QR code";
  $("#paymentMethodName").textContent = details.label;
  $("#paymentWalletId").textContent = details.walletId;
  $("#paymentAccountHolder").textContent = details.holder;
  document.querySelectorAll("[data-payment-method]").forEach(button => {
    const active = button.dataset.paymentMethod === selectedMethod;
    button.classList.toggle("is-selected", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
}
function renderSubscription(result) {
  const node = $("#paymentSubscriptionStatus");
  if (!node) return;
  const sub = result?.subscription;
  if (result?.isActive && sub) {
    node.className = "payment-subscription-status is-active";
    node.textContent = "Premium is active until " + new Date(sub.expiresAt).toLocaleDateString() + ".";
  } else if (sub?.status === "active") {
    node.className = "payment-subscription-status is-inactive";
    node.textContent = "Your previous Premium access has expired. Submit a new payment request to renew.";
  } else {
    node.className = "payment-subscription-status is-inactive";
    node.textContent = "No active Premium subscription is linked to this account.";
  }
}
function renderHistory(requests = []) {
  const list = $("#paymentHistoryList");
  if (!list) return;
  list.replaceChildren();
  if (!requests.length) {
    const empty = document.createElement("p");
    empty.className = "payment-empty";
    empty.textContent = "No payment requests yet.";
    list.append(empty);
    return;
  }
  requests.forEach(request => {
    const row = document.createElement("div");
    row.className = "payment-history-row";
    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = request.planName + " · " + formatNPR(request.amountNPR);
    const meta = document.createElement("small");
    meta.textContent = request.method.toUpperCase() + " · Reference " + request.transactionReference + " · " + new Date(request.createdAt).toLocaleString();
    info.append(title, meta);
    const badge = document.createElement("span");
    badge.className = "payment-status-badge status-" + request.status;
    badge.textContent = request.status;
    row.append(info, badge);
    list.append(row);
  });
}
function renderPlan() {
  const configured = Boolean(planConfig?.configured);
  $("#paymentPlanName").textContent = planConfig?.planName || "DrMCQ Premium";
  $("#paymentPlanPrice").textContent = configured ? formatNPR(planConfig.amountNPR) : "Price not configured";
  $("#paymentPlanDuration").textContent = configured ? planConfig.durationDays + " days of access" : "Access duration: 30 days (default)";
  const warning = $("#paymentPlanNotice");
  warning.textContent = configured
    ? "Pay the exact amount shown. DrMCQ access is activated only after an administrator verifies the payment and approves your request."
    : "Payment requests are temporarily disabled. The administrator must set DRMCQ_PREMIUM_PRICE_NPR in Cloudflare Pages before accepting payments.";
  $("#paymentSubmitBtn").disabled = !configured;
}
function createWhatsAppLinks(request) {
  const authUser = window.drmcqAuth?.getCurrentUser?.();
  const message = [
    "DrMCQ payment request",
    "Student: " + (request.payerName || authUser?.displayName || "Student"),
    "Email: " + (authUser?.email || ""),
    "Plan: " + request.planName,
    "Amount: " + formatNPR(request.amountNPR),
    "Method: " + request.method.toUpperCase(),
    "Transaction reference: " + request.transactionReference,
    "Request ID: " + request.id,
    "Status: Pending admin verification"
  ].join("\n");
  const container = $("#paymentWhatsAppLinks");
  container.replaceChildren();
  ADMIN_WHATSAPP.forEach((number, index) => {
    const link = document.createElement("a");
    link.href = "https://wa.me/" + number + "?text=" + encodeURIComponent(message);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "button button-outline payment-whatsapp-link";
    link.textContent = "Notify admin WhatsApp " + (index + 1);
    container.append(link);
  });
  $("#paymentWhatsAppNote").textContent = "WhatsApp opens with a prepared message. You must tap Send in WhatsApp; the request is already saved in DrMCQ.";
}
async function refreshPaymentData() {
  const auth = window.drmcqAuth;
  if (!auth?.isDeviceAuthorized?.()) return;
  const [config, mine] = await Promise.all([
    paymentApi("config"),
    paymentApi("mine")
  ]);
  planConfig = config;
  renderPlan();
  renderSubscription(mine);
  renderHistory(mine.requests || []);
}
async function openPaymentDialog() {
  if (!window.drmcqAuth?.getCurrentUser?.()) {
    $("#authDialog")?.showModal();
    setMessage($("#paymentFormMessage"), "Sign in before submitting a payment request.", true);
    return;
  }
  $("#paymentDialog").showModal();
  setMessage($("#paymentFormMessage"), "Loading payment details…");
  try {
    await refreshPaymentData();
    setMessage($("#paymentFormMessage"), "");
  } catch (error) {
    setMessage($("#paymentFormMessage"), error.message, true);
  }
  renderMethod();
}
async function refreshAdminQueue() {
  const data = await paymentApi("admin-list");
  const list = $("#paymentAdminList");
  list.replaceChildren();
  const pending = data.requests.filter(request => request.status === "pending");
  const others = data.requests.filter(request => request.status !== "pending");
  const requests = pending.concat(others);
  if (!requests.length) {
    const empty = document.createElement("p");
    empty.className = "payment-empty";
    empty.textContent = "There are no payment requests yet.";
    list.append(empty);
    return;
  }
  requests.forEach(request => {
    const card = document.createElement("article");
    card.className = "payment-admin-card";
    const header = document.createElement("div");
    header.className = "payment-admin-card-header";
    const title = document.createElement("strong");
    title.textContent = request.payerName + " · " + formatNPR(request.amountNPR);
    const badge = document.createElement("span");
    badge.className = "payment-status-badge status-" + request.status;
    badge.textContent = request.status;
    header.append(title, badge);
    const detail = document.createElement("p");
    detail.textContent = [
      request.userEmail,
      request.method.toUpperCase() + " · " + request.planName + " · " + request.durationDays + " days",
      "Reference: " + request.transactionReference,
      request.payerPhone ? "Payer phone: " + request.payerPhone : "",
      "Submitted: " + new Date(request.createdAt).toLocaleString(),
      "UID: " + request.userUid
    ].filter(Boolean).join("\n");
    card.append(header, detail);
    if (request.status === "pending") {
      const actions = document.createElement("div");
      actions.className = "payment-admin-actions";
      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "button button-primary";
      approve.textContent = "Approve and activate";
      approve.addEventListener("click", () => reviewRequest(request.id, "approved", approve));
      const reject = document.createElement("button");
      reject.type = "button";
      reject.className = "button button-outline";
      reject.textContent = "Reject";
      reject.addEventListener("click", () => reviewRequest(request.id, "rejected", reject));
      actions.append(approve, reject);
      card.append(actions);
    }
    list.append(card);
  });
}
async function reviewRequest(id, decision, button) {
  if (!confirm((decision === "approved" ? "Approve payment and activate Premium for this student?" : "Reject this payment request?"))) return;
  button.disabled = true;
  try {
    await paymentApi("", { method: "POST", body: { action: "review", requestId: id, decision } });
    await refreshAdminQueue();
    await refreshPaymentData();
  } catch (error) {
    alert(error.message);
    button.disabled = false;
  }
}
async function initializePayments() {
  const payButton = $("#paymentOpenBtn");
  if (!payButton) return;
  payButton.addEventListener("click", openPaymentDialog);
  $("#paymentAdminBtn")?.addEventListener("click", async () => {
    $("#paymentAdminDialog").showModal();
    setMessage($("#paymentAdminMessage"), "Loading payment requests…");
    try {
      await refreshAdminQueue();
      setMessage($("#paymentAdminMessage"), "");
    } catch (error) {
      setMessage($("#paymentAdminMessage"), error.message, true);
    }
  });
  $("#paymentMethodButtons").addEventListener("click", event => {
    const button = event.target.closest("[data-payment-method]");
    if (!button) return;
    selectedMethod = button.dataset.paymentMethod;
    renderMethod();
  });
  $("#paymentSubmitBtn").addEventListener("click", async () => {
    const payerName = $("#paymentPayerName").value.trim();
    const payerPhone = $("#paymentPayerPhone").value.trim();
    const transactionReference = $("#paymentReference").value.trim();
    const button = $("#paymentSubmitBtn");
    button.disabled = true;
    setMessage($("#paymentFormMessage"), "Submitting your payment request…");
    try {
      const request = await paymentApi("", {
        method: "POST",
        body: { action: "create-request", method: selectedMethod, payerName, payerPhone, transactionReference }
      });
      lastRequest = request;
      $("#paymentReference").value = "";
      $("#paymentResult").classList.remove("hidden");
      $("#paymentResultId").textContent = "Request ID: " + request.id;
      createWhatsAppLinks(request);
      setMessage($("#paymentFormMessage"), "Request submitted. Your Premium access remains locked until admin approval.");
      await refreshPaymentData();
    } catch (error) {
      setMessage($("#paymentFormMessage"), error.message, true);
    } finally {
      button.disabled = !planConfig?.configured;
    }
  });
  window.addEventListener("drmcq-device-access-ready", async () => {
    try {
      await refreshPaymentData();
      const status = await paymentApi("admin-status");
      $("#paymentAdminBtn").classList.toggle("hidden", status.isAdmin !== true);
      $("#paymentAdminBtn").setAttribute("aria-hidden", status.isAdmin === true ? "false" : "true");
      if (status.isAdmin) document.documentElement.dataset.drmcqPaymentsAdmin = "true";
    } catch (error) {
      console.warn("DrMCQ payments are not ready:", error.message);
    }
  });
  if (document.documentElement.dataset.drmcqDeviceAccess === "trusted") {
    try {
      await refreshPaymentData();
      const status = await paymentApi("admin-status");
      $("#paymentAdminBtn").classList.toggle("hidden", status.isAdmin !== true);
      $("#paymentAdminBtn").setAttribute("aria-hidden", status.isAdmin === true ? "false" : "true");
    } catch {}
  }
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initializePayments);
else initializePayments();

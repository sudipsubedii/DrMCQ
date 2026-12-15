function subscriptionKey(item) {
  if (item.paymentRequestId) return "request:" + String(item.paymentRequestId);
  return [item.program, item.year, item.status, item.expiresAt, item.planId].map(value => String(value ?? "")).join("|");
}

export function subscriptionRecords(userFields = {}) {
  const records = [
    ...(Array.isArray(userFields.subscriptions) ? userFields.subscriptions : []),
    ...(userFields.subscription ? [userFields.subscription] : [])
  ].filter(item => item && typeof item === "object" && !Array.isArray(item));
  const unique = new Map();
  for (const record of records) {
    const key = subscriptionKey(record);
    if (!unique.has(key)) unique.set(key, record);
  }
  return [...unique.values()];
}

export function activeEntitlements(userFields, now = Date.now()) {
  return subscriptionRecords(userFields).filter(item =>
    item.status === "active" && Number.isFinite(Date.parse(item.expiresAt || "")) && Date.parse(item.expiresAt) > now
  );
}

export function addCalendarMonths(isoDate, months) {
  const date = new Date(isoDate);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}

export function createSubscriptionEntitlement(existing, requestRecord, requestId, now) {
  const records = Array.isArray(existing) ? existing : [];
  const priorRequest = records.find(item => item.paymentRequestId === requestId);
  if (priorRequest) return { entitlement: priorRequest, subscriptions: records };

  const program = String(requestRecord.program || "");
  const year = String(requestRecord.year || "");
  const requestedMonths = Number(requestRecord.durationMonths);
  const months = Number.isInteger(requestedMonths) ? Math.max(1, Math.min(12, requestedMonths)) : 1;
  const previous = records
    .filter(item => String(item.program || "") === program && String(item.year || "") === year &&
      item.status === "active" && Date.parse(item.expiresAt || "") > Date.parse(now))
    .sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0];
  const expiresAt = addCalendarMonths(previous?.expiresAt || now, months);
  const amount = Number(requestRecord.payableAmountNPR ?? requestRecord.amountNPR);
  const entitlement = {
    status: "active",
    program,
    year: Number(year),
    planId: String(requestRecord.planId || "premium"),
    planCode: String(requestRecord.planCode || "1m"),
    planName: String(requestRecord.planName || "DrMCQ Premium"),
    amountNPR: Number.isFinite(amount) ? amount : 0,
    durationMonths: months,
    paymentMethod: String(requestRecord.method || ""),
    transactionReference: String(requestRecord.transactionReference || ""),
    couponCode: String(requestRecord.couponCode || ""),
    paymentRequestId: requestId,
    startedAt: now,
    expiresAt
  };
  const subscriptions = records.filter(item =>
    String(item.program || "") !== program || String(item.year || "") !== year
  );
  subscriptions.push(entitlement);
  return { entitlement, subscriptions };
}

export function premiumRequiredForScope(settings, program, year) {
  if (settings?.premiumRequired === false) return false;
  const override = settings?.premiumScopes?.[String(program || "") + ":" + String(year || "")];
  return typeof override === "boolean" ? override : true;
}

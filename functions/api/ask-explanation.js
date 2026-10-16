import { jsonResponse } from "../_lib/firestore-admin.js";
export async function onRequestPost() {
  return jsonResponse({ error: "This endpoint is retired. The current DrMCQ deployment uses /api/explain." }, 410);
}

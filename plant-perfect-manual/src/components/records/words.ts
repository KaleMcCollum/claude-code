import type { RecordsKind } from "@/lib/record-fields";

/**
 * The words on the link that starts a new record of each list: on the
 * list's own page, and on its home section's page. (A list of a later
 * slice gets its words here when it is built.)
 */
export const ADD_LABELS: Partial<Record<RecordsKind, string>> = {
  vendors: "Add vendor",
  orders: "Add order deadline",
};

import type { Rule } from "./security.js";

// Who may call what (ADR 0007). One line per route. Permissions come from the identity module
// (docs/adr/0005-access-control.md); a test checks that every permission named here exists and
// that every route a module registers has a rule here, and the other way round.
//
// Reading master data and stock needs the `.read` permission, changing it the `.manage`, `.adjust`
// or `.transfer` one. Routes that name a warehouse also need access to that warehouse.

const get = (path: string, permission: string, warehouse?: string): Rule => ({
  method: "GET",
  path,
  access: { permission, ...(warehouse ? { warehouse } : {}) },
});
const write = (
  method: Rule["method"],
  path: string,
  permission: string,
  warehouse?: string,
): Rule => ({ method, path, access: { permission, ...(warehouse ? { warehouse } : {}) } });

const W = "warehouseId";

export const inventoryRules: Rule[] = [
  write("POST", "/inventory/warehouses/:warehouseId/adjustments", "inventory.adjust", W),
  write("POST", "/inventory/warehouses/:warehouseId/transfers", "inventory.transfer", W),
  get("/inventory/warehouses/:warehouseId/cycle-counts", "inventory.read", W),
  get("/inventory/warehouses/:warehouseId/cycle-counts/:countId", "inventory.read", W),
  write("POST", "/inventory/warehouses/:warehouseId/cycle-counts", "inventory.adjust", W),
  write(
    "POST",
    "/inventory/warehouses/:warehouseId/cycle-counts/:countId/submit",
    "inventory.adjust",
    W,
  ),
  write(
    "POST",
    "/inventory/warehouses/:warehouseId/cycle-counts/:countId/approve",
    "inventory.adjust",
    W,
  ),
  write(
    "POST",
    "/inventory/warehouses/:warehouseId/cycle-counts/:countId/reject",
    "inventory.adjust",
    W,
  ),
  get("/inventory/warehouses/:warehouseId/replenishment-rules", "inventory.read", W),
  write("POST", "/inventory/warehouses/:warehouseId/replenishment-rules", "inventory.adjust", W),
  write(
    "PATCH",
    "/inventory/warehouses/:warehouseId/replenishment-rules/:ruleId",
    "inventory.adjust",
    W,
  ),
  write(
    "POST",
    "/inventory/warehouses/:warehouseId/replenishment-rules/evaluate",
    "inventory.adjust",
    W,
  ),
  get("/inventory/warehouses/:warehouseId/replenishment-tasks", "inventory.read", W),
  get("/inventory/warehouses/:warehouseId/replenishment-tasks/:taskId", "inventory.read", W),
  write(
    "POST",
    "/inventory/warehouses/:warehouseId/replenishment-tasks/:taskId/complete",
    "inventory.adjust",
    W,
  ),
  write(
    "POST",
    "/inventory/warehouses/:warehouseId/replenishment-tasks/:taskId/cancel",
    "inventory.adjust",
    W,
  ),
  get(
    "/inventory/warehouses/:warehouseId/skus/:sku/locations/:locationId/balance",
    "inventory.read",
    W,
  ),
];

export const locationsRules: Rule[] = [
  // Warehouses themselves. Creating one cannot be scoped to a warehouse that does not exist yet.
  // The list shows every warehouse to anyone who can read locations.
  write("POST", "/locations/warehouses", "locations.manage"),
  get("/locations/warehouses", "locations.read"),
  get("/locations/warehouses/:warehouseId", "locations.read", W),
  write("PATCH", "/locations/warehouses/:warehouseId", "locations.manage", W),
  write("POST", "/locations/warehouses/:warehouseId/zones", "locations.manage", W),
  get("/locations/warehouses/:warehouseId/zones", "locations.read", W),
  write("PATCH", "/locations/warehouses/:warehouseId/zones/:zoneId", "locations.manage", W),
  write("POST", "/locations/warehouses/:warehouseId/locations", "locations.manage", W),
  get("/locations/warehouses/:warehouseId/locations", "locations.read", W),
  get("/locations/warehouses/:warehouseId/locations/:code", "locations.read", W),
  write("PATCH", "/locations/warehouses/:warehouseId/locations/:code", "locations.manage", W),
  // Reference data shared by every warehouse.
  get("/locations/location-types", "locations.read"),
  write("POST", "/locations/location-types", "locations.manage"),
  get("/locations/storage-classes", "locations.read"),
  write("POST", "/locations/storage-classes", "locations.manage"),
];

export const catalogRules: Rule[] = [
  get("/catalog/uoms", "catalog.read"),
  write("POST", "/catalog/uoms", "catalog.manage"),
  get("/catalog/categories", "catalog.read"),
  write("POST", "/catalog/categories", "catalog.manage"),
  write("PATCH", "/catalog/categories/:code", "catalog.manage"),
  write("POST", "/catalog/items", "catalog.manage"),
  get("/catalog/items", "catalog.read"),
  get("/catalog/items/:sku", "catalog.read"),
  write("PATCH", "/catalog/items/:sku", "catalog.manage"),
  get("/catalog/items/:sku/units", "catalog.read"),
  write("POST", "/catalog/items/:sku/units", "catalog.manage"),
  write("PATCH", "/catalog/items/:sku/units/:uom", "catalog.manage"),
  write("POST", "/catalog/suppliers", "catalog.manage"),
  get("/catalog/suppliers", "catalog.read"),
  get("/catalog/suppliers/:code", "catalog.read"),
  write("PATCH", "/catalog/suppliers/:code", "catalog.manage"),
  get("/catalog/items/:sku/suppliers", "catalog.read"),
  write("PUT", "/catalog/items/:sku/suppliers/:supplierCode", "catalog.manage"),
  write("DELETE", "/catalog/items/:sku/suppliers/:supplierCode", "catalog.manage"),
  write("POST", "/catalog/customers", "catalog.manage"),
  get("/catalog/customers", "catalog.read"),
  get("/catalog/customers/:code", "catalog.read"),
  write("PATCH", "/catalog/customers/:code", "catalog.manage"),
  get("/catalog/customers/:code/addresses", "catalog.read"),
  write("POST", "/catalog/customers/:code/addresses", "catalog.manage"),
  write("PATCH", "/catalog/customers/:code/addresses/:addressId", "catalog.manage"),
  write("DELETE", "/catalog/customers/:code/addresses/:addressId", "catalog.manage"),
  write("POST", "/catalog/items/:sku/barcodes", "catalog.manage"),
  get("/catalog/items/:sku/barcodes", "catalog.read"),
  write("DELETE", "/catalog/items/:sku/barcodes/:barcode", "catalog.manage"),
  get("/catalog/barcodes/:barcode", "catalog.read"),
];

const I = "warehouseId";

export const inboundRules: Rule[] = [
  write("POST", "/inbound/warehouses/:warehouseId/orders", "inbound.manage", I),
  get("/inbound/warehouses/:warehouseId/orders", "inbound.read", I),
  get("/inbound/warehouses/:warehouseId/orders/:number", "inbound.read", I),
  write("PATCH", "/inbound/warehouses/:warehouseId/orders/:number", "inbound.manage", I),
  write("POST", "/inbound/warehouses/:warehouseId/orders/:number/cancel", "inbound.manage", I),
  write("POST", "/inbound/warehouses/:warehouseId/orders/:number/lines", "inbound.manage", I),
  write(
    "PATCH",
    "/inbound/warehouses/:warehouseId/orders/:number/lines/:lineNo",
    "inbound.manage",
    I,
  ),
  write(
    "DELETE",
    "/inbound/warehouses/:warehouseId/orders/:number/lines/:lineNo",
    "inbound.manage",
    I,
  ),
  write("POST", "/inbound/warehouses/:warehouseId/orders/:number/asns", "inbound.manage", I),
  get("/inbound/warehouses/:warehouseId/asns", "inbound.read", I),
  get("/inbound/warehouses/:warehouseId/asns/:asnNumber", "inbound.read", I),
  write("PATCH", "/inbound/warehouses/:warehouseId/asns/:asnNumber", "inbound.manage", I),
  write("POST", "/inbound/warehouses/:warehouseId/asns/:asnNumber/cancel", "inbound.manage", I),
];

export const outboundRules: Rule[] = [
  get("/outbound/carton-types", "outbound.read"),
  write("POST", "/outbound/carton-types", "outbound.manage"),
  write("PATCH", "/outbound/carton-types/:code", "outbound.manage"),
  write("POST", "/outbound/warehouses/:warehouseId/orders", "outbound.manage", I),
  get("/outbound/warehouses/:warehouseId/orders", "outbound.read", I),
  get("/outbound/warehouses/:warehouseId/orders/:number", "outbound.read", I),
  write("POST", "/outbound/warehouses/:warehouseId/orders/:number/holds", "outbound.manage", I),
  write(
    "DELETE",
    "/outbound/warehouses/:warehouseId/orders/:number/holds/:holdId",
    "outbound.manage",
    I,
  ),
  write("POST", "/outbound/warehouses/:warehouseId/orders/:number/cancel", "outbound.manage", I),
  write(
    "POST",
    "/outbound/warehouses/:warehouseId/orders/:number/packing-sessions",
    "outbound.pack",
    I,
  ),
  write(
    "POST",
    "/outbound/warehouses/:warehouseId/orders/:number/packing-sessions/:sessionId/cartons",
    "outbound.pack",
    I,
  ),
  write(
    "DELETE",
    "/outbound/warehouses/:warehouseId/orders/:number/packing-sessions/:sessionId/cartons/:cartonId",
    "outbound.pack",
    I,
  ),
  write(
    "POST",
    "/outbound/warehouses/:warehouseId/orders/:number/packing-sessions/:sessionId/close",
    "outbound.pack",
    I,
  ),
  write("POST", "/outbound/warehouses/:warehouseId/orders/:number/ship", "outbound.ship", I),
  write("POST", "/outbound/warehouses/:warehouseId/orders/:number/allocate", "outbound.manage", I),
  write("POST", "/outbound/warehouses/:warehouseId/waves", "outbound.manage", I),
  get("/outbound/warehouses/:warehouseId/waves", "outbound.read", I),
  get("/outbound/warehouses/:warehouseId/waves/:waveNumber", "outbound.read", I),
  write(
    "POST",
    "/outbound/warehouses/:warehouseId/waves/:waveNumber/tasks/:taskId/confirm",
    "outbound.pick",
    I,
  ),
];

export const identityRules: Rule[] = [
  { method: "POST", path: "/identity/login", access: "public" },
  // The caller's own session, profile and password: any signed-in user.
  { method: "POST", path: "/identity/logout", access: "signed-in" },
  { method: "GET", path: "/identity/me", access: "signed-in" },
  { method: "PUT", path: "/identity/me/password", access: "signed-in" },
  // Looking at users, roles and access.
  get("/identity/permissions", "identity.users.read"),
  get("/identity/roles", "identity.users.read"),
  get("/identity/users", "identity.users.read"),
  get("/identity/users/:id", "identity.users.read"),
  get("/identity/users/:id/roles", "identity.users.read"),
  get("/identity/users/:id/warehouses", "identity.users.read"),
  get("/identity/users/:id/access", "identity.users.read"),
  // Managing accounts.
  write("POST", "/identity/users", "identity.users.manage"),
  write("PATCH", "/identity/users/:id", "identity.users.manage"),
  write("PUT", "/identity/users/:id/password", "identity.users.manage"),
  // Managing what an account may do and where, and ending its sessions.
  write("PUT", "/identity/users/:id/roles/:role", "identity.access.manage"),
  write("DELETE", "/identity/users/:id/roles/:role", "identity.access.manage"),
  write("PUT", "/identity/users/:id/warehouses/:warehouseId", "identity.access.manage"),
  write("DELETE", "/identity/users/:id/warehouses/:warehouseId", "identity.access.manage"),
  write("DELETE", "/identity/users/:id/sessions", "identity.access.manage"),
];

export const auditRules: Rule[] = [get("/audit/entries", "audit.read")];

/** Health probes are mounted before this layer and need no rule. */
export const accessRules: Rule[] = [
  ...inventoryRules,
  ...locationsRules,
  ...catalogRules,
  ...inboundRules,
  ...outboundRules,
  ...identityRules,
  ...auditRules,
];

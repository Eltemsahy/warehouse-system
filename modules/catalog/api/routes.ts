import { Router, type Response } from "express";
import { z } from "zod";
import type { Result } from "../../../shared/kernel/index.js";
import type {
  BarcodeService,
  BarcodeView,
  ScannedBarcode,
} from "../application/barcode-service.js";
import type { CategoryService, CategoryView } from "../application/category-service.js";
import type { ItemDetail, ItemService, ItemView } from "../application/item-service.js";
import type { CustomerService } from "../application/customer-service.js";
import type { SupplierService } from "../application/supplier-service.js";
import type { UomService } from "../application/uom-service.js";
import { ConflictError, NotFoundError, type CatalogError } from "../domain/errors.js";
import {
  BARCODE_MESSAGE,
  BARCODE_PATTERN,
  BARCODE_TYPES,
  CODE_MESSAGE,
  CODE_PATTERN,
  ITEM_STATUSES,
  ADDRESS_TYPES,
  CUSTOMER_STATUSES,
  SUPPLIER_STATUSES,
  type Customer,
  type CustomerAddress,
  type ItemSupplierLink,
  type ItemUom,
  type Supplier,
  type Uom,
} from "../domain/model.js";

const code = z.string().regex(CODE_PATTERN, CODE_MESSAGE);
const version = z.number().int().min(1);
const measure = z.number().min(0).nullable().optional();
const hasChanges = (body: Record<string, unknown>) =>
  Object.keys(body).some((k) => k !== "version");

const itemParams = z.object({ sku: code });
const unitParams = z.object({ sku: code, uom: code });
const categoryParams = z.object({ code });
const barcode = z.string().regex(BARCODE_PATTERN, BARCODE_MESSAGE);
const barcodeParams = z.object({ barcode });
const itemBarcodeParams = z.object({ sku: code, barcode });
const addBarcode = z
  .object({ barcode, uom: code, type: z.enum(BARCODE_TYPES).optional() })
  .strict();

const unitInput = z
  .object({
    uom: code,
    qtyInBase: z.number().int().min(1).optional(),
    length: measure,
    width: measure,
    height: measure,
    weight: measure,
  })
  .strict();
const addUnit = unitInput.extend({ qtyInBase: z.number().int().min(1) });
const updateUnit = z
  .object({
    version,
    qtyInBase: z.number().int().min(1).optional(),
    length: measure,
    width: measure,
    height: measure,
    weight: measure,
  })
  .strict()
  .refine(hasChanges, "nothing to update");

const createItem = z
  .object({
    sku: code,
    description: z.string().min(1).max(500),
    baseUom: code,
    category: code.nullable().optional(),
    isLotTracked: z.boolean().optional(),
    isSerialTracked: z.boolean().optional(),
    hasExpiry: z.boolean().optional(),
    shelfLifeDays: z.number().int().min(1).nullable().optional(),
    units: z.array(unitInput).max(20).optional(),
  })
  .strict();
// The tracking flags are deliberately absent: they are fixed when the item is created.
const updateItem = z
  .object({
    version,
    description: z.string().min(1).max(500).optional(),
    category: code.nullable().optional(),
    status: z.enum(ITEM_STATUSES).optional(),
    shelfLifeDays: z.number().int().min(1).nullable().optional(),
  })
  .strict()
  .refine(hasChanges, "nothing to update");

const listItemsQuery = z
  .object({
    status: z.enum(ITEM_STATUSES).optional(),
    category: code.optional(),
    after: code.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const supplierParams = z.object({ code });
const itemSupplierParams = z.object({ sku: code, supplierCode: code });
const leadTime = z.number().int().min(0).max(365).nullable().optional();
const createSupplier = z
  .object({ code, name: z.string().min(1).max(120), leadTimeDays: leadTime })
  .strict();
const updateSupplier = z
  .object({
    version,
    name: z.string().min(1).max(120).optional(),
    status: z.enum(SUPPLIER_STATUSES).optional(),
    leadTimeDays: leadTime,
  })
  .strict()
  .refine(hasChanges, "nothing to update");
const listSuppliersQuery = z
  .object({
    status: z.enum(SUPPLIER_STATUSES).optional(),
    after: code.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const linkSupplier = z
  .object({
    supplierSku: z.string().min(1).max(100).nullable().optional(),
    isPrimary: z.boolean().optional(),
  })
  .strict();

const customerParams = z.object({ code });
const addressParams = z.object({ code, addressId: z.string().uuid() });
const addressLine = z.string().min(1).max(100);
const addressFields = {
  lines: z.array(addressLine).min(1).max(4),
  city: z.string().min(1).max(100),
  region: z.string().min(1).max(100).nullable().optional(),
  postal: z.string().min(1).max(20).nullable().optional(),
  country: z.string().length(2),
};
const carrierService = code.nullable().optional();
const createCustomer = z
  .object({ code, name: z.string().min(1).max(120), defaultCarrierService: carrierService })
  .strict();
const updateCustomer = z
  .object({
    version,
    name: z.string().min(1).max(120).optional(),
    status: z.enum(CUSTOMER_STATUSES).optional(),
    defaultCarrierService: carrierService,
  })
  .strict()
  .refine(hasChanges, "nothing to update");
const listCustomersQuery = z
  .object({
    status: z.enum(CUSTOMER_STATUSES).optional(),
    after: code.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const addAddress = z
  .object({ type: z.enum(ADDRESS_TYPES), ...addressFields, isDefault: z.boolean().optional() })
  .strict();
const updateAddress = z
  .object({
    version,
    lines: addressFields.lines.optional(),
    city: addressFields.city.optional(),
    region: addressFields.region,
    postal: addressFields.postal,
    country: addressFields.country.optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .refine(hasChanges, "nothing to update");
const listAddressesQuery = z.object({ type: z.enum(ADDRESS_TYPES).optional() }).strict();

const createCategory = z
  .object({ code, name: z.string().min(1).max(120), parent: code.nullable().optional() })
  .strict();
const renameCategory = z.object({ version, name: z.string().min(1).max(120) }).strict();
const createUom = z.object({ code, name: z.string().min(1).max(120) }).strict();

const presentUnit = (u: ItemUom) => ({
  uom: u.uom.code,
  qtyInBase: u.qtyInBase,
  length: u.length,
  width: u.width,
  height: u.height,
  weight: u.weight,
  updatedAt: u.updatedAt,
  version: u.version,
});

const presentItem = (i: ItemView) => ({
  id: i.id,
  sku: i.sku,
  description: i.description,
  category: i.categoryCode,
  baseUom: i.baseUom.code,
  status: i.status,
  isLotTracked: i.isLotTracked,
  isSerialTracked: i.isSerialTracked,
  hasExpiry: i.hasExpiry,
  shelfLifeDays: i.shelfLifeDays,
  createdAt: i.createdAt,
  updatedAt: i.updatedAt,
  version: i.version,
});

const presentDetail = (d: ItemDetail) => ({
  ...presentItem(d.item),
  units: d.units.map(presentUnit),
});
const presentCategory = (c: CategoryView) => ({
  code: c.code,
  name: c.name,
  parent: c.parentCode,
  updatedAt: c.updatedAt,
  version: c.version,
});
const presentUom = (u: Uom) => ({ code: u.code, name: u.name });
const presentBarcode = (b: BarcodeView) => ({
  barcode: b.barcode,
  type: b.type,
  uom: b.uom,
  qtyInBase: b.qtyInBase,
});
const presentScan = (s: ScannedBarcode) => ({
  ...presentBarcode(s),
  item: {
    sku: s.item.sku,
    description: s.item.description,
    status: s.item.status,
    baseUom: s.item.baseUom.code,
  },
});

const presentSupplier = (s: Supplier) => ({
  code: s.code,
  name: s.name,
  status: s.status,
  leadTimeDays: s.leadTimeDays,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
  version: s.version,
});

const presentItemSupplier = (l: ItemSupplierLink) => ({
  supplier: { code: l.supplier.code, name: l.supplier.name, status: l.supplier.status },
  supplierSku: l.supplierSku,
  isPrimary: l.isPrimary,
  version: l.version,
});

const presentCustomer = (c: Customer) => ({
  code: c.code,
  name: c.name,
  status: c.status,
  defaultCarrierService: c.defaultCarrierService,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
  version: c.version,
});

const presentAddress = (a: CustomerAddress) => ({
  id: a.id,
  type: a.type,
  lines: a.lines,
  city: a.city,
  region: a.region,
  postal: a.postal,
  country: a.country,
  isDefault: a.isDefault,
  version: a.version,
});

function statusOf(error: CatalogError): number {
  if (error instanceof NotFoundError) return 404;
  if (error instanceof ConflictError) return 409;
  return 422;
}

function send<T>(
  res: Response,
  result: Result<T, CatalogError>,
  status: number,
  present: (v: T) => unknown,
): Response {
  if (result.ok) return res.status(status).json(present(result.value));
  return res.status(statusOf(result.error)).json({ error: result.error.message });
}

export interface CatalogRouteDeps {
  items: ItemService;
  categories: CategoryService;
  uoms: UomService;
  barcodes: BarcodeService;
  suppliers: SupplierService;
  customers: CustomerService;
}

/**
 * Mounted at /catalog. A body or query that does not validate answers 400; a missing resource
 * 404; a duplicate code or a stale version 409; a rule broken by valid input 422. PATCH must
 * send the `version` it last read. SKUs and codes can never be changed.
 */
export function catalogRoutes(deps: CatalogRouteDeps) {
  const r = Router();

  // ---- units of measure and categories (organisation-wide)

  r.get("/uoms", async (_req, res) =>
    res.json({ items: (await deps.uoms.list()).map(presentUom) }),
  );

  r.post("/uoms", async (req, res) => {
    const body = createUom.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.uoms.create(body.data), 201, presentUom);
  });

  r.get("/categories", async (_req, res) =>
    res.json({ items: (await deps.categories.list()).map(presentCategory) }),
  );

  r.post("/categories", async (req, res) => {
    const body = createCategory.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.categories.create(body.data), 201, presentCategory);
  });

  r.patch("/categories/:code", async (req, res) => {
    const params = categoryParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = renameCategory.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.categories.rename(params.data.code, body.data),
      200,
      presentCategory,
    );
  });

  // ---- items

  r.post("/items", async (req, res) => {
    const body = createItem.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.items.create(body.data), 201, presentDetail);
  });

  r.get("/items", async (req, res) => {
    const query = listItemsQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    return send(res, await deps.items.list(query.data), 200, (page) => ({
      items: page.items.map(presentItem),
      nextAfter: page.nextAfter,
    }));
  });

  r.get("/items/:sku", async (req, res) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(res, await deps.items.get(params.data.sku), 200, presentDetail);
  });

  r.patch("/items/:sku", async (req, res) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateItem.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.items.update(params.data.sku, body.data), 200, presentDetail);
  });

  // ---- item units

  r.get("/items/:sku/units", async (req, res) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(res, await deps.items.listUnits(params.data.sku), 200, (units) => ({
      items: units.map(presentUnit),
    }));
  });

  r.post("/items/:sku/units", async (req, res) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = addUnit.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.items.addUnit(params.data.sku, body.data), 201, presentUnit);
  });

  r.patch("/items/:sku/units/:uom", async (req, res) => {
    const params = unitParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateUnit.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.items.updateUnit(params.data.sku, params.data.uom, body.data),
      200,
      presentUnit,
    );
  });

  // ---- barcodes (percent-encode a `/` inside a barcode when you put it in a URL)

  r.post("/items/:sku/barcodes", async (req, res) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = addBarcode.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.barcodes.add(params.data.sku, body.data), 201, presentBarcode);
  });

  r.get("/items/:sku/barcodes", async (req, res) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(res, await deps.barcodes.list(params.data.sku), 200, (list) => ({
      items: list.map(presentBarcode),
    }));
  });

  r.delete("/items/:sku/barcodes/:barcode", async (req, res) => {
    const params = itemBarcodeParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const result = await deps.barcodes.remove(params.data.sku, params.data.barcode);
    if (result.ok) return res.status(204).end();
    return res.status(statusOf(result.error)).json({ error: result.error.message });
  });

  /** Scan: which item and unit does this barcode identify? */
  r.get("/barcodes/:barcode", async (req, res) => {
    const params = barcodeParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(res, await deps.barcodes.resolve(params.data.barcode), 200, presentScan);
  });

  // ---- suppliers (CAT-6)

  r.post("/suppliers", async (req, res) => {
    const body = createSupplier.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.suppliers.create(body.data), 201, presentSupplier);
  });

  r.get("/suppliers", async (req, res) => {
    const query = listSuppliersQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    const page = await deps.suppliers.list(query.data);
    return res.json({ items: page.items.map(presentSupplier), nextAfter: page.nextAfter });
  });

  r.get("/suppliers/:code", async (req, res) => {
    const params = supplierParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(res, await deps.suppliers.get(params.data.code), 200, presentSupplier);
  });

  r.patch("/suppliers/:code", async (req, res) => {
    const params = supplierParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateSupplier.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.suppliers.update(params.data.code, body.data),
      200,
      presentSupplier,
    );
  });

  r.get("/items/:sku/suppliers", async (req, res) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(res, await deps.suppliers.listForItem(params.data.sku), 200, (links) => ({
      items: links.map(presentItemSupplier),
    }));
  });

  /** Links the supplier to the item, or changes the link. Repeating it changes nothing. */
  r.put("/items/:sku/suppliers/:supplierCode", async (req, res) => {
    const params = itemSupplierParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = linkSupplier.safeParse(req.body ?? {});
    if (!body.success) return res.status(400).json(body.error.flatten());
    const result = await deps.suppliers.link(params.data.sku, params.data.supplierCode, body.data);
    return send(res, result, 200, presentItemSupplier);
  });

  r.delete("/items/:sku/suppliers/:supplierCode", async (req, res) => {
    const params = itemSupplierParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const result = await deps.suppliers.unlink(params.data.sku, params.data.supplierCode);
    if (result.ok) return res.status(204).end();
    return res.status(statusOf(result.error)).json({ error: result.error.message });
  });

  // ---- customers and their addresses (CAT-6)

  r.post("/customers", async (req, res) => {
    const body = createCustomer.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await deps.customers.create(body.data), 201, presentCustomer);
  });

  r.get("/customers", async (req, res) => {
    const query = listCustomersQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    const page = await deps.customers.list(query.data);
    return res.json({ items: page.items.map(presentCustomer), nextAfter: page.nextAfter });
  });

  r.get("/customers/:code", async (req, res) => {
    const params = customerParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(res, await deps.customers.get(params.data.code), 200, presentCustomer);
  });

  r.patch("/customers/:code", async (req, res) => {
    const params = customerParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateCustomer.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.customers.update(params.data.code, body.data),
      200,
      presentCustomer,
    );
  });

  r.get("/customers/:code/addresses", async (req, res) => {
    const params = customerParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const query = listAddressesQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    return send(
      res,
      await deps.customers.listAddresses(params.data.code, query.data.type),
      200,
      (list) => ({
        items: list.map(presentAddress),
      }),
    );
  });

  r.post("/customers/:code/addresses", async (req, res) => {
    const params = customerParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = addAddress.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.customers.addAddress(params.data.code, body.data),
      201,
      presentAddress,
    );
  });

  r.patch("/customers/:code/addresses/:addressId", async (req, res) => {
    const params = addressParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateAddress.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const result = await deps.customers.updateAddress(
      params.data.code,
      params.data.addressId,
      body.data,
    );
    return send(res, result, 200, presentAddress);
  });

  r.delete("/customers/:code/addresses/:addressId", async (req, res) => {
    const params = addressParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const result = await deps.customers.removeAddress(params.data.code, params.data.addressId);
    if (result.ok) return res.status(204).end();
    return res.status(statusOf(result.error)).json({ error: result.error.message });
  });

  return r;
}

import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import { NotFoundError, type CatalogError } from "../domain/errors.js";
import {
  MAX_LEAD_TIME_DAYS,
  SUPPLIER_STATUSES,
  type ItemSupplierLink,
  type Supplier,
  type SupplierStatus,
} from "../domain/model.js";
import type { CatalogRepository, SupplierFilter, SupplierPage } from "./ports.js";
import { attempt, codeProblem, newAudit, textProblem, violation } from "./support.js";

export interface CreateSupplierInput {
  code: string;
  name: string;
  leadTimeDays?: number | null;
}

export interface UpdateSupplierInput {
  /** The version the caller last read. */
  version: number;
  name?: string;
  status?: SupplierStatus;
  leadTimeDays?: number | null;
}

export interface LinkSupplierInput {
  /** How the supplier refers to the item. Leave out to keep it; null clears it. */
  supplierSku?: string | null;
  /**
   * Leave out to keep what the link has. A new link becomes the primary one only when the item
   * has no primary supplier yet. True makes this the primary supplier and demotes the old one.
   */
  isPrimary?: boolean;
}

const leadTimeProblem = (days: number | null | undefined) =>
  days === null ||
  days === undefined ||
  (Number.isInteger(days) && days >= 0 && days <= MAX_LEAD_TIME_DAYS)
    ? undefined
    : `lead time must be a whole number of days from 0 to ${MAX_LEAD_TIME_DAYS}`;

const supplierSkuProblem = (sku: string | null | undefined) =>
  sku === null || sku === undefined ? undefined : textProblem("supplier SKU", sku, 100);

/** Suppliers, and which of them supply which items (PRD CAT-6). */
export class SupplierService {
  constructor(private repo: CatalogRepository) {}

  async create(i: CreateSupplierInput): Promise<Result<Supplier, CatalogError>> {
    const problem =
      codeProblem("supplier code", i.code) ??
      textProblem("supplier name", i.name, 120) ??
      leadTimeProblem(i.leadTimeDays);
    if (problem) return violation(problem);
    return attempt(() =>
      this.repo.insertSupplier({
        id: newId(),
        code: i.code,
        name: i.name.trim(),
        status: "ACTIVE",
        leadTimeDays: i.leadTimeDays ?? null,
        ...newAudit(),
      }),
    );
  }

  async get(code: string): Promise<Result<Supplier, CatalogError>> {
    const supplier = await this.repo.getSupplierByCode(code);
    return supplier ? ok(supplier) : err(new NotFoundError("supplier"));
  }

  list(filter: SupplierFilter): Promise<SupplierPage> {
    return this.repo.listSuppliers(filter);
  }

  async update(code: string, i: UpdateSupplierInput): Promise<Result<Supplier, CatalogError>> {
    const current = await this.repo.getSupplierByCode(code);
    if (!current) return err(new NotFoundError("supplier"));

    const next: Supplier = { ...current };
    if (i.name !== undefined) next.name = i.name.trim();
    if (i.status !== undefined) next.status = i.status;
    if (i.leadTimeDays !== undefined) next.leadTimeDays = i.leadTimeDays;

    const problem =
      textProblem("supplier name", next.name, 120) ??
      leadTimeProblem(next.leadTimeDays) ??
      (SUPPLIER_STATUSES.includes(next.status) ? undefined : "status is not valid");
    if (problem) return violation(problem);

    return attempt(() =>
      this.repo.updateSupplier({ ...next, updatedBy: currentActor() }, i.version),
    );
  }

  /** The suppliers of an item, the primary one first. */
  async listForItem(sku: string): Promise<Result<ItemSupplierLink[], CatalogError>> {
    const item = await this.repo.getItemBySku(sku);
    if (!item) return err(new NotFoundError("item"));
    return ok(await this.repo.listItemSuppliers(item.id));
  }

  /**
   * Links a supplier to an item, or changes an existing link. Repeating the same call changes
   * nothing. An inactive supplier cannot gain new items, but a link it already has can still
   * be changed or removed.
   */
  async link(
    sku: string,
    supplierCode: string,
    i: LinkSupplierInput,
  ): Promise<Result<ItemSupplierLink, CatalogError>> {
    const item = await this.repo.getItemBySku(sku);
    if (!item) return err(new NotFoundError("item"));
    const supplier = await this.repo.getSupplierByCode(supplierCode);
    if (!supplier) return err(new NotFoundError("supplier"));

    const problem = supplierSkuProblem(i.supplierSku);
    if (problem) return violation(problem);

    const links = await this.repo.listItemSuppliers(item.id);
    const existing = links.find((l) => l.supplierId === supplier.id);
    if (!existing && supplier.status !== "ACTIVE") {
      return violation("an inactive supplier cannot be linked to more items");
    }

    const isPrimary =
      i.isPrimary ?? (existing ? existing.isPrimary : !links.some((l) => l.isPrimary));
    const supplierSku =
      i.supplierSku === undefined
        ? (existing?.supplierSku ?? null)
        : (i.supplierSku?.trim() ?? null);

    const saved = await attempt(() =>
      this.repo.upsertItemSupplier({
        id: existing?.id ?? newId(),
        itemId: item.id,
        supplierId: supplier.id,
        supplierSku,
        isPrimary,
        ...newAudit(),
        updatedBy: existing ? currentActor() : null,
      }),
    );
    if (!saved.ok) return saved;
    return ok({
      ...saved.value,
      supplier: {
        id: supplier.id,
        code: supplier.code,
        name: supplier.name,
        status: supplier.status,
      },
    });
  }

  async unlink(sku: string, supplierCode: string): Promise<Result<null, CatalogError>> {
    const item = await this.repo.getItemBySku(sku);
    if (!item) return err(new NotFoundError("item"));
    const supplier = await this.repo.getSupplierByCode(supplierCode);
    if (!supplier) return err(new NotFoundError("supplier"));
    const removed = await attempt(() => this.repo.removeItemSupplier(item.id, supplier.id));
    return removed.ok ? ok(null) : removed;
  }
}

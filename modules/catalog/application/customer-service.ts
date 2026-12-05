import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import { NotFoundError, type CatalogError } from "../domain/errors.js";
import {
  ADDRESS_TYPES,
  COUNTRY_PATTERN,
  CUSTOMER_STATUSES,
  MAX_ADDRESS_LINES,
  type AddressType,
  type Customer,
  type CustomerAddress,
  type CustomerStatus,
} from "../domain/model.js";
import type { CatalogRepository, CustomerFilter, CustomerPage } from "./ports.js";
import { attempt, codeProblem, newAudit, textProblem, violation } from "./support.js";

export interface CreateCustomerInput {
  code: string;
  name: string;
  defaultCarrierService?: string | null;
}

export interface UpdateCustomerInput {
  /** The version the caller last read. */
  version: number;
  name?: string;
  status?: CustomerStatus;
  defaultCarrierService?: string | null;
}

export interface AddressFields {
  lines: string[];
  city: string;
  region?: string | null;
  postal?: string | null;
  /** Two letters (ISO 3166-1 alpha-2). Any case is accepted and stored in upper case. */
  country: string;
}

export interface AddAddressInput extends AddressFields {
  type: AddressType;
  /** Leave out: the first address of a type becomes the default, later ones do not. */
  isDefault?: boolean;
}

export interface UpdateAddressInput {
  /** The version the caller last read. */
  version: number;
  lines?: string[];
  city?: string;
  region?: string | null;
  postal?: string | null;
  country?: string;
  isDefault?: boolean;
}

const carrierProblem = (code: string | null | undefined) =>
  code === null || code === undefined ? undefined : codeProblem("default carrier service", code);

/** The parts of an address a caller can set. Returns the problem, or undefined when it is fine. */
function addressProblem(a: {
  lines: string[];
  city: string;
  region: string | null;
  postal: string | null;
  country: string;
}) {
  if (a.lines.length < 1 || a.lines.length > MAX_ADDRESS_LINES) {
    return `an address needs 1 to ${MAX_ADDRESS_LINES} lines`;
  }
  for (const line of a.lines) {
    const problem = textProblem("address line", line, 100);
    if (problem) return problem;
  }
  return (
    textProblem("city", a.city, 100) ??
    (a.region === null ? undefined : textProblem("region", a.region, 100)) ??
    (a.postal === null ? undefined : textProblem("postal code", a.postal, 20)) ??
    (COUNTRY_PATTERN.test(a.country) ? undefined : "country must be two letters, such as EG or US")
  );
}

const clean = (v: string | null | undefined) => (v === null || v === undefined ? null : v.trim());

/** Customers and their addresses (PRD CAT-6). */
export class CustomerService {
  constructor(private repo: CatalogRepository) {}

  async create(i: CreateCustomerInput): Promise<Result<Customer, CatalogError>> {
    const problem =
      codeProblem("customer code", i.code) ??
      textProblem("customer name", i.name, 120) ??
      carrierProblem(i.defaultCarrierService);
    if (problem) return violation(problem);
    return attempt(() =>
      this.repo.insertCustomer({
        id: newId(),
        code: i.code,
        name: i.name.trim(),
        status: "ACTIVE",
        defaultCarrierService: i.defaultCarrierService ?? null,
        ...newAudit(),
      }),
    );
  }

  async get(code: string): Promise<Result<Customer, CatalogError>> {
    const customer = await this.repo.getCustomerByCode(code);
    return customer ? ok(customer) : err(new NotFoundError("customer"));
  }

  list(filter: CustomerFilter): Promise<CustomerPage> {
    return this.repo.listCustomers(filter);
  }

  async update(code: string, i: UpdateCustomerInput): Promise<Result<Customer, CatalogError>> {
    const current = await this.repo.getCustomerByCode(code);
    if (!current) return err(new NotFoundError("customer"));

    const next: Customer = { ...current };
    if (i.name !== undefined) next.name = i.name.trim();
    if (i.status !== undefined) next.status = i.status;
    if (i.defaultCarrierService !== undefined) next.defaultCarrierService = i.defaultCarrierService;

    const problem =
      textProblem("customer name", next.name, 120) ??
      carrierProblem(next.defaultCarrierService) ??
      (CUSTOMER_STATUSES.includes(next.status) ? undefined : "status is not valid");
    if (problem) return violation(problem);

    return attempt(() =>
      this.repo.updateCustomer({ ...next, updatedBy: currentActor() }, i.version),
    );
  }

  async listAddresses(
    code: string,
    type?: AddressType,
  ): Promise<Result<CustomerAddress[], CatalogError>> {
    const customer = await this.repo.getCustomerByCode(code);
    if (!customer) return err(new NotFoundError("customer"));
    return ok(await this.repo.listAddresses(customer.id, type));
  }

  async addAddress(
    code: string,
    i: AddAddressInput,
  ): Promise<Result<CustomerAddress, CatalogError>> {
    const customer = await this.repo.getCustomerByCode(code);
    if (!customer) return err(new NotFoundError("customer"));
    if (!ADDRESS_TYPES.includes(i.type)) return violation("type must be SHIP or BILL");

    const fields = {
      lines: i.lines.map((l) => l.trim()),
      city: i.city.trim(),
      region: clean(i.region),
      postal: clean(i.postal),
      country: i.country.trim().toUpperCase(),
    };
    const problem = addressProblem(fields);
    if (problem) return violation(problem);

    const sameType = await this.repo.listAddresses(customer.id, i.type);
    const isDefault = i.isDefault ?? !sameType.some((a) => a.isDefault);
    return attempt(() =>
      this.repo.insertAddress({
        id: newId(),
        customerId: customer.id,
        type: i.type,
        ...fields,
        isDefault,
        ...newAudit(),
      }),
    );
  }

  async updateAddress(
    code: string,
    addressId: string,
    i: UpdateAddressInput,
  ): Promise<Result<CustomerAddress, CatalogError>> {
    const found = await this.find(code, addressId);
    if (!found.ok) return found;
    const current = found.value;

    const next: CustomerAddress = { ...current };
    if (i.lines !== undefined) next.lines = i.lines.map((l) => l.trim());
    if (i.city !== undefined) next.city = i.city.trim();
    if (i.region !== undefined) next.region = clean(i.region);
    if (i.postal !== undefined) next.postal = clean(i.postal);
    if (i.country !== undefined) next.country = i.country.trim().toUpperCase();
    if (i.isDefault !== undefined) next.isDefault = i.isDefault;

    const problem = addressProblem(next);
    if (problem) return violation(problem);

    return attempt(() =>
      this.repo.updateAddress({ ...next, updatedBy: currentActor() }, i.version),
    );
  }

  /** Removing the default address leaves the customer with no default of that type until one is set. */
  async removeAddress(code: string, addressId: string): Promise<Result<null, CatalogError>> {
    const found = await this.find(code, addressId);
    if (!found.ok) return found;
    const removed = await attempt(() => this.repo.removeAddress(found.value.customerId, addressId));
    return removed.ok ? ok(null) : removed;
  }

  /** The address, provided it belongs to this customer. */
  private async find(
    code: string,
    addressId: string,
  ): Promise<Result<CustomerAddress, CatalogError>> {
    const customer = await this.repo.getCustomerByCode(code);
    if (!customer) return err(new NotFoundError("customer"));
    const address = await this.repo.getAddress(addressId);
    if (!address || address.customerId !== customer.id) return err(new NotFoundError("address"));
    return ok(address);
  }
}

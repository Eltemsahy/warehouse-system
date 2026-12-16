// PUBLIC INTERFACE of the inbound module. Other modules import ONLY from here.
// P2-1: inbound orders with their lines (ADR 0009) and advance ship notices (ADR 0010).
// Receiving and putaway follow.
import { inboundRoutes } from "./api/routes.js";
import { AsnService } from "./application/asn-service.js";
import { OrderService } from "./application/order-service.js";
import type { InboundRepository, MasterData } from "./application/ports.js";
import { InMemoryInboundRepository } from "./infrastructure/in-memory-inbound-repository.js";

export const MODULE_NAME = "inbound" as const;

export function createInboundModule(deps: {
  masterData: MasterData;
  repository?: InboundRepository;
}) {
  const repository = deps.repository ?? new InMemoryInboundRepository();
  const orders = new OrderService(repository, deps.masterData);
  const asns = new AsnService(repository);
  return {
    router: inboundRoutes({ orders, asns }),
    orders,
    asns,
  };
}

export type { InboundRepository, ItemUnit, MasterData } from "./application/ports.js";
export type { AsnLineInput, CreateAsnInput, UpdateAsnInput } from "./application/asn-service.js";
export type {
  CreateOrderInput,
  LineInput,
  UpdateLineInput,
  UpdateOrderInput,
} from "./application/order-service.js";
export { InMemoryInboundRepository } from "./infrastructure/in-memory-inbound-repository.js";
export { MasterDataDirectory } from "./infrastructure/master-data-directory.js";
export { PgInboundRepository } from "./infrastructure/pg-inbound-repository.js";

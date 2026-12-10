// PUBLIC INTERFACE of the inbound module. Other modules import ONLY from here.
// P2-1a: inbound orders and their lines. The ASN, receiving and putaway follow (ADR 0009).
import { inboundRoutes } from "./api/routes.js";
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
  return {
    router: inboundRoutes({ orders }),
    orders,
  };
}

export type { InboundRepository, ItemUnit, MasterData } from "./application/ports.js";
export type {
  CreateOrderInput,
  LineInput,
  UpdateLineInput,
  UpdateOrderInput,
} from "./application/order-service.js";
export { InMemoryInboundRepository } from "./infrastructure/in-memory-inbound-repository.js";
export { MasterDataDirectory } from "./infrastructure/master-data-directory.js";
export { PgInboundRepository } from "./infrastructure/pg-inbound-repository.js";

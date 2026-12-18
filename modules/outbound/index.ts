// PUBLIC INTERFACE of the outbound module. Export only what other modules may use.
import { outboundRoutes } from "./api/routes.js";
import { OrderService } from "./application/order-service.js";
import type { OutboundMasterData, OutboundRepository, OutboundStock } from "./application/ports.js";
import { InMemoryOutboundRepository } from "./infrastructure/in-memory-outbound-repository.js";

export const MODULE_NAME = "outbound" as const;

export function createOutboundModule(deps: {
  masterData: OutboundMasterData;
  repository?: OutboundRepository;
  stock?: OutboundStock;
}) {
  const repository = deps.repository ?? new InMemoryOutboundRepository();
  const orders = new OrderService(repository, deps.masterData, deps.stock);
  return { router: outboundRoutes(orders), orders };
}

export type { OutboundMasterData, OutboundRepository, OutboundStock } from "./application/ports.js";
export type { CreateOrderInput, OrderLineInput } from "./application/order-service.js";
export { InMemoryOutboundRepository } from "./infrastructure/in-memory-outbound-repository.js";
export { PgOutboundRepository } from "./infrastructure/pg-outbound-repository.js";

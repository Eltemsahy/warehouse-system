// PUBLIC INTERFACE of the outbound module. Export only what other modules may use.
import { outboundRoutes } from "./api/routes.js";
import { OrderService } from "./application/order-service.js";
import { PackingService } from "./application/packing-service.js";
import { PickWaveService } from "./application/pick-wave-service.js";
import type {
  CompleteOutboundIdempotency,
  OutboundMasterData,
  OutboundRepository,
  OutboundStock,
} from "./application/ports.js";
import { InMemoryUnitOfWork, type UnitOfWork } from "../../shared/database/index.js";
import { InMemoryOutboundRepository } from "./infrastructure/in-memory-outbound-repository.js";

export const MODULE_NAME = "outbound" as const;

export function createOutboundModule(deps: {
  masterData: OutboundMasterData;
  repository?: OutboundRepository;
  stock?: OutboundStock;
  unitOfWork?: UnitOfWork;
  completeIdempotency?: CompleteOutboundIdempotency;
}) {
  const repository = deps.repository ?? new InMemoryOutboundRepository();
  const orders = new OrderService(repository, deps.masterData, deps.stock);
  const unitOfWork = deps.unitOfWork ?? new InMemoryUnitOfWork();
  const packing = new PackingService(repository, deps.stock, unitOfWork);
  const waves = new PickWaveService(
    repository,
    orders,
    deps.stock,
    unitOfWork,
    deps.completeIdempotency,
  );
  return { router: outboundRoutes(orders, waves, packing), orders, waves, packing };
}

export type { OutboundMasterData, OutboundRepository, OutboundStock } from "./application/ports.js";
export type { CreateOrderInput, OrderLineInput } from "./application/order-service.js";
export { InMemoryOutboundRepository } from "./infrastructure/in-memory-outbound-repository.js";
export { PgOutboundRepository } from "./infrastructure/pg-outbound-repository.js";

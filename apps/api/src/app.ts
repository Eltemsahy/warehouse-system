import express from "express";
import {
  InMemoryEventBus,
  InMemoryOutbox,
  OutboxRelay,
  PgOutbox,
} from "../../../shared/events/index.js";
import {
  idempotency,
  InMemoryIdempotencyStore,
  PgIdempotencyStore,
} from "../../../shared/http/index.js";
import { InMemoryUnitOfWork, PgUnitOfWork } from "../../../shared/database/index.js";
import { InMemoryAuditTrail, PgAuditTrail } from "../../../shared/audit/index.js";
import { DailyJob } from "../../../shared/jobs/index.js";
import { logger } from "../../../shared/observability/index.js";
import {
  createInventoryModule,
  InMemoryLedger,
  InMemoryCycleCountRepository,
  InMemoryReplenishmentRepository,
  MasterDataReferences,
  PgCycleCountRepository,
  PgReplenishmentRepository,
  PgLedgerAuditor,
  PgStockLedger,
} from "../../../modules/inventory/index.js";
import {
  createCatalogModule,
  InMemoryCatalogRepository,
  PgCatalogRepository,
} from "../../../modules/catalog/index.js";
import {
  createInboundModule,
  InMemoryInboundRepository,
  MasterDataDirectory,
  PgInboundRepository,
} from "../../../modules/inbound/index.js";
import {
  createOutboundModule,
  InMemoryOutboundRepository,
  PgOutboundRepository,
} from "../../../modules/outbound/index.js";
import {
  ADMIN_ROLE,
  createIdentityModule,
  InMemoryIdentityRepository,
  InMemorySessionRepository,
  PgIdentityRepository,
  PgSessionRepository,
} from "../../../modules/identity/index.js";
import {
  createLocationsModule,
  InMemoryLocationsRepository,
  PgLocationsRepository,
} from "../../../modules/locations/index.js";
import { accessRules } from "./access-rules.js";
import { auditMutations } from "./audit.js";
import { auditRoutes } from "./audit-routes.js";
import { assignRequestId, enterContext } from "./request-context.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import {
  connectionCloseWhenShuttingDown,
  errorHandler,
  healthRouter,
  notFoundHandler,
  type ReadinessCheck,
} from "./http.js";
import { principalOf, protect } from "./security.js";

/** The ledger, the outbox, the idempotency records and the auditor share one store. */
function createPersistence() {
  if (config.LEDGER_DRIVER === "postgres") {
    const readiness: ReadinessCheck[] = [{ name: "database", check: () => pool.query("SELECT 1") }];
    return {
      ledger: new PgStockLedger(pool),
      auditor: new PgLedgerAuditor(pool),
      dispatcher: new PgOutbox(pool),
      idempotencyStore: new PgIdempotencyStore(pool),
      unitOfWork: new PgUnitOfWork(pool),
      locationsRepository: new PgLocationsRepository(pool),
      catalogRepository: new PgCatalogRepository(pool),
      identityRepository: new PgIdentityRepository(pool),
      sessionRepository: new PgSessionRepository(pool),
      auditTrail: new PgAuditTrail(pool),
      inboundRepository: new PgInboundRepository(pool),
      outboundRepository: new PgOutboundRepository(pool),
      cycleCountRepository: new PgCycleCountRepository(pool),
      replenishmentRepository: new PgReplenishmentRepository(pool),
      readiness,
    };
  }
  const outbox = new InMemoryOutbox();
  const readiness: ReadinessCheck[] = []; // nothing external to wait for
  return {
    ledger: new InMemoryLedger(outbox),
    auditor: undefined, // the in-memory ledger keeps no separate cache to audit
    dispatcher: outbox,
    idempotencyStore: new InMemoryIdempotencyStore(),
    unitOfWork: new InMemoryUnitOfWork(),
    locationsRepository: new InMemoryLocationsRepository(),
    catalogRepository: new InMemoryCatalogRepository(),
    identityRepository: new InMemoryIdentityRepository(),
    sessionRepository: new InMemorySessionRepository(),
    auditTrail: new InMemoryAuditTrail(),
    inboundRepository: new InMemoryInboundRepository(),
    outboundRepository: new InMemoryOutboundRepository(),
    cycleCountRepository: new InMemoryCycleCountRepository(),
    replenishmentRepository: new InMemoryReplenishmentRepository(),
    readiness,
  };
}

/** Composition root: the only place modules are wired together. */
export function buildApp() {
  const app = express();
  // Behind a reverse proxy every request comes from the proxy's address unless Express is told
  // how many proxies to trust, and the per-address login limit would then lock everyone out
  // together. Set TRUST_PROXY to the number of proxies in front of the app (0 or unset: none).
  const proxyHops = Number.parseInt(process.env.TRUST_PROXY ?? "0", 10);
  if (proxyHops > 0) app.set("trust proxy", proxyHops);

  const lifecycle = { shuttingDown: false };
  const isShuttingDown = () => lifecycle.shuttingDown;

  const {
    ledger,
    auditor,
    dispatcher,
    idempotencyStore,
    locationsRepository,
    catalogRepository,
    identityRepository,
    sessionRepository,
    auditTrail,
    inboundRepository,
    outboundRepository,
    cycleCountRepository,
    replenishmentRepository,
    unitOfWork,
    readiness,
  } = createPersistence();

  // Probes first: cheap, unauthenticated, and unaffected by the middleware below.
  app.use(connectionCloseWhenShuttingDown(isShuttingDown));
  app.use(healthRouter({ checks: readiness, isShuttingDown }));

  const locations = createLocationsModule({ repository: locationsRepository });
  const catalog = createCatalogModule({ repository: catalogRepository });
  const inventory = createInventoryModule({
    ledger,
    auditor,
    references: new MasterDataReferences(locations, catalog),
    cycleCountRepository,
    replenishmentRepository,
    replenishmentReferences: {
      getLocation: async (warehouseId, locationId) => {
        const location = await locations.getLocation(warehouseId, locationId);
        return location
          ? {
              isActive: location.isActive,
              status: location.status,
              isPickable: location.isPickable,
              isStorable: location.isStorable,
            }
          : null;
      },
      getItem: async (sku) => {
        const item = await catalog.getItem(sku);
        return item ? { isActive: item.isActive } : null;
      },
    },
    unitOfWork,
  });
  // Access grants name warehouses: identity asks locations whether they exist (soft reference).
  const identity = createIdentityModule({
    repository: identityRepository,
    sessions: sessionRepository,
    warehouses: { exists: async (id) => (await locations.getWarehouse(id)) !== null },
  });

  // Inbound checks warehouses, suppliers and items through the other modules' public queries.
  const inbound = createInboundModule({
    repository: inboundRepository,
    masterData: new MasterDataDirectory(locations, catalog, catalog),
  });
  const outbound = createOutboundModule({
    repository: outboundRepository,
    masterData: {
      warehouse: async (id) => {
        const warehouse = await locations.getWarehouse(id);
        return warehouse ? { isActive: warehouse.isActive } : null;
      },
      customer: async (code) => {
        const customer = await catalog.getCustomer(code);
        return customer ? { isActive: customer.isActive } : null;
      },
      item: async (sku) => {
        const [item, units] = await Promise.all([catalog.getItem(sku), catalog.getItemUnits(sku)]);
        return item && units ? { isActive: item.isActive, baseUom: item.baseUom, units } : null;
      },
    },
    stock: {
      availabilityForSku: async (warehouseId, sku) =>
        (await inventory.getAvailabilityForSku(warehouseId, sku)).map(
          ({ locationId, available }) => ({ locationId, available }),
        ),
      activeReservationsForOrderLine: (warehouseId, orderLineId) =>
        inventory.activeReservationsForReference(warehouseId, "OUTBOUND_ORDER_LINE", orderLineId),
      reserve: async (input) => {
        const reservation = await inventory.reserveIfAvailable({
          ...input,
          referenceType: "OUTBOUND_ORDER_LINE",
          referenceId: input.orderLineId,
          expiresAt: null,
        });
        return reservation
          ? {
              id: reservation.id,
              locationId: reservation.locationId,
              quantity: reservation.quantity,
              expiresAt: reservation.expiresAt,
            }
          : null;
      },
      release: async (reservationId, by) => {
        await inventory.releaseReservation(reservationId, by);
      },
      retainReservationForPick: async (input, transaction) =>
        (await inventory.retainReservationForPick(
          {
            id: input.reservationId,
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.locationId,
            allocatedQuantity: input.allocatedQuantity,
            pickedQuantity: input.pickedQuantity,
            orderLineId: input.orderLineId,
            createdBy: input.createdBy,
          },
          transaction,
        )) !== null,
      settleReservation: async (input, transaction) =>
        (await inventory.settleReservation(
          {
            id: input.reservationId,
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.locationId,
            quantity: input.quantity,
            orderLineId: input.orderLineId,
            consumedQuantity: input.consumedQuantity,
            pickTaskId: input.pickTaskId,
            createdBy: input.createdBy,
          },
          transaction,
        )) !== null,
    },
    unitOfWork,
    completeIdempotency: (key, userId, status, body, transaction) =>
      idempotencyStore.complete(key, userId, status, body, transaction),
  });

  // Nothing below this line is reachable without passing the rules in access-rules.ts: a valid
  // session, the permission each route needs and, where it names a warehouse, access to that
  // warehouse (ADR 0007). It comes before the body parser so unauthenticated bodies are never read.
  app.use(assignRequestId);
  app.use(protect({ rules: accessRules, authenticate: identity.authenticate }));

  app.use(express.json());

  // The caller and the request id, for everything below (created_by on rows and movements, the
  // audit trail). After the body parser on purpose: see enterContext.
  app.use(enterContext);
  app.use(auditMutations(auditTrail));

  const bus = new InMemoryEventBus();
  bus.subscribe("inventory.StockAdjusted", (e) => logger.info("event", { name: e.name }));

  // Replaying a request with the same Idempotency-Key returns the original response
  // and never runs a second write (TRD s5.5). Must come after express.json(). Keys are kept
  // per signed-in user. Identity is left out: its requests carry passwords and its responses
  // carry session tokens, which must never be stored. Its writes are safe to repeat anyway
  // (unique usernames, idempotent role grants, versioned updates).
  app.use(
    idempotency(idempotencyStore, {
      principal: (req) => principalOf(req)?.userId ?? "anonymous",
      skip: (req) => req.path.startsWith("/identity"),
    }),
  );

  // Inventory only takes stock for warehouses, locations and SKUs that exist in the master
  // data, and only adds stock to active ones (P1-5). The modules meet only here.
  app.use("/inventory", inventory.router);
  app.use("/locations", locations.router);
  app.use("/catalog", catalog.router);
  app.use("/inbound", inbound.router);
  app.use("/outbound", outbound.router);
  app.use("/identity", identity.router);
  app.use("/audit", auditRoutes(auditTrail));

  // Subscribers only ever see committed events, delivered at least once, and a failing
  // subscriber is retried by the relay instead of failing the HTTP request (TRD G2, G3).
  const relay = new OutboxRelay(dispatcher, (e) => bus.publish([e]));

  // Nightly ledger-vs-stock_levels reconciliation (P0-8). A mismatch is logged at error level.
  const jobs: DailyJob[] = [];
  const checkIntegrity = inventory.checkIntegrity;
  if (checkIntegrity) {
    jobs.push(
      new DailyJob("ledger-integrity", config.LEDGER_INTEGRITY_HOUR_UTC, () =>
        checkIntegrity.execute(),
      ),
    );
  }

  // Must stay last: unknown routes get a JSON 404, and errors thrown by any route get a
  // JSON 500 (Express 5 forwards async errors here).
  app.use(notFoundHandler);
  app.use(errorHandler);

  // Without a database there is nothing for `npm run create-admin` to write to, so in-memory
  // mode can create an administrator at startup instead. Development only.
  const bootstrap = async () => {
    if (config.LEDGER_DRIVER === "postgres") return;
    const password = process.env.DEV_ADMIN_PASSWORD;
    if (!password) {
      logger.warn(
        "in-memory mode: nobody can sign in. Set DEV_ADMIN_PASSWORD (and optionally DEV_ADMIN_USERNAME) to create an administrator at startup.",
      );
      return;
    }
    const username = process.env.DEV_ADMIN_USERNAME ?? "admin";
    const created = await identity.users.create({
      username,
      displayName: "Development administrator",
      password,
    });
    if (!created.ok) throw created.error;
    const granted = await identity.access.assignRole(created.value.id, ADMIN_ROLE);
    if (!granted.ok) throw granted.error;
    logger.info("created the development administrator", { username });
  };

  return {
    app,
    relay,
    jobs,
    /** Run once before listening: creates the development administrator in in-memory mode. */
    bootstrap,
    /** Flips /health/ready to 503 and asks clients to close their connections. */
    beginShutdown: () => {
      lifecycle.shuttingDown = true;
    },
  };
}

import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import type { DatabaseTransaction, UnitOfWork } from "../../../shared/database/index.js";
import {
  ConflictError,
  NotFoundError,
  RuleViolationError,
  OutboundError,
} from "../domain/errors.js";
import {
  CODE_PATTERN,
  MAX_BASE_QTY,
  MAX_CARTONS,
  MAX_LINES,
  type OutboundCartonType,
  type OutboundOrderDetails,
  type OutboundPackCarton,
} from "../domain/model.js";
import type { OutboundRepository, OutboundStock } from "./ports.js";

export interface PackCartonLineInput {
  lineNo: number;
  baseQuantity: number;
}

const textProblem = (name: string, value: string, max: number) =>
  value.trim().length > 0 && value.trim().length <= max
    ? undefined
    : `${name} must be 1 to ${max} characters`;

async function attempt<T>(work: () => Promise<T>): Promise<Result<T, OutboundError>> {
  try {
    return ok(await work());
  } catch (error) {
    if (error instanceof OutboundError) return err(error);
    throw error;
  }
}

const violation = (message: string): Result<never, OutboundError> =>
  err(new RuleViolationError(message));

export class PackingService {
  constructor(
    private readonly repository: OutboundRepository,
    private readonly stock: OutboundStock | undefined,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  listCartonTypes(): Promise<OutboundCartonType[]> {
    return this.repository.listCartonTypes();
  }

  async createCartonType(input: {
    code: string;
    name: string;
  }): Promise<Result<OutboundCartonType, OutboundError>> {
    const code = input.code.trim();
    const name = input.name.trim();
    if (!CODE_PATTERN.test(code))
      return violation("carton type code must be 1 to 64 valid code characters");
    if (textProblem("carton type name", name, 120))
      return violation("carton type name must be 1 to 120 characters");
    const now = new Date();
    const cartonType: OutboundCartonType = {
      code,
      name,
      isActive: true,
      createdAt: now,
      updatedAt: now,
      createdBy: currentActor(),
      updatedBy: null,
      version: 1,
    };
    return attempt(() => this.repository.createCartonType(cartonType));
  }

  async updateCartonType(
    code: string,
    version: number,
    input: { name?: string; isActive?: boolean },
  ): Promise<Result<OutboundCartonType, OutboundError>> {
    if (!CODE_PATTERN.test(code))
      return violation("carton type code must be 1 to 64 valid code characters");
    if (input.name !== undefined && textProblem("carton type name", input.name, 120))
      return violation("carton type name must be 1 to 120 characters");
    if (input.name === undefined && input.isActive === undefined)
      return violation("at least one carton type field must be provided");
    return attempt(() =>
      this.repository.updateCartonType(
        code,
        input.name?.trim(),
        input.isActive,
        version,
        currentActor(),
      ),
    );
  }

  async start(
    warehouseId: string,
    orderNumber: string,
    orderVersion: number,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.repository.getOrder(warehouseId, orderNumber);
    if (!found) return err(new NotFoundError("order"));
    if (found.status !== "PICKED") return violation("only fully picked orders can be packed");
    if (found.holds.some((hold) => hold.releasedAt === null))
      return violation("an order with active holds cannot be packed");
    return attempt(() =>
      this.repository.startPackingSession(found.id, orderVersion, newId(), currentActor()),
    );
  }

  async addCarton(
    warehouseId: string,
    orderNumber: string,
    sessionId: string,
    sessionVersion: number,
    cartonTypeCode: string,
    inputLines: PackCartonLineInput[],
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.repository.getOrder(warehouseId, orderNumber);
    if (!found) return err(new NotFoundError("order"));
    const session = found.packingSession;
    if (!session || session.id !== sessionId) return err(new NotFoundError("packing session"));
    if (session.status !== "OPEN") return violation("a closed packing session cannot be changed");
    if (found.status !== "PICKED") return violation("only fully picked orders can be packed");
    if (found.holds.some((hold) => hold.releasedAt === null))
      return violation("an order with active holds cannot be packed");
    if (!CODE_PATTERN.test(cartonTypeCode))
      return violation("carton type code must be 1 to 64 valid code characters");
    if (session.cartons.length >= MAX_CARTONS)
      return violation(`a packing session can have at most ${MAX_CARTONS} cartons`);
    if (inputLines.length < 1 || inputLines.length > MAX_LINES)
      return violation(`a carton must have 1 to ${MAX_LINES} lines`);
    const lineNumbers = new Set<number>();
    const cartonLines: OutboundPackCarton["lines"] = [];
    for (const line of inputLines) {
      if (!Number.isSafeInteger(line.lineNo) || line.lineNo < 1)
        return violation("carton line number must be a positive whole number");
      if (lineNumbers.has(line.lineNo)) return violation("a carton cannot repeat an order line");
      lineNumbers.add(line.lineNo);
      if (
        !Number.isSafeInteger(line.baseQuantity) ||
        line.baseQuantity < 1 ||
        line.baseQuantity > MAX_BASE_QTY
      )
        return violation("carton line quantity must be a positive whole number");
      const orderLine = found.lines.find((candidate) => candidate.lineNo === line.lineNo);
      if (!orderLine) return violation(`order line ${line.lineNo} does not exist`);
      cartonLines.push({
        orderLineId: orderLine.id,
        lineNo: orderLine.lineNo,
        sku: orderLine.sku,
        baseQuantity: line.baseQuantity,
      });
    }
    const carton: OutboundPackCarton = {
      id: newId(),
      sessionId,
      cartonTypeCode,
      cartonTypeName: "",
      createdAt: new Date(),
      createdBy: currentActor(),
      lines: cartonLines,
    };
    return attempt(() =>
      this.repository.addPackCarton(found.id, sessionId, sessionVersion, carton),
    );
  }

  async removeCarton(
    warehouseId: string,
    orderNumber: string,
    sessionId: string,
    cartonId: string,
    sessionVersion: number,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.repository.getOrder(warehouseId, orderNumber);
    if (!found) return err(new NotFoundError("order"));
    if (!found.packingSession || found.packingSession.id !== sessionId)
      return err(new NotFoundError("packing session"));
    if (found.packingSession.status !== "OPEN")
      return violation("a closed packing session cannot be changed");
    return attempt(() =>
      this.repository.removePackCarton(
        found.id,
        sessionId,
        cartonId,
        sessionVersion,
        currentActor(),
      ),
    );
  }

  async close(
    warehouseId: string,
    orderNumber: string,
    sessionId: string,
    sessionVersion: number,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    return attempt(() =>
      this.unitOfWork.execute(async (transaction) => {
        if (transaction) {
          return this.closeWithin(warehouseId, orderNumber, sessionId, sessionVersion, transaction);
        }
        const initial = await this.repository.getPackingContext(
          warehouseId,
          orderNumber,
          sessionId,
          null,
        );
        if (!initial) throw new NotFoundError("packing session");
        return this.repository.withAllocationLock(initial.order.id, () =>
          this.closeWithin(warehouseId, orderNumber, sessionId, sessionVersion, null),
        );
      }),
    );
  }

  private async closeWithin(
    warehouseId: string,
    orderNumber: string,
    sessionId: string,
    sessionVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<OutboundOrderDetails> {
    const context = await this.repository.getPackingContext(
      warehouseId,
      orderNumber,
      sessionId,
      transaction,
    );
    if (!context) throw new NotFoundError("packing session");
    const { order } = context;
    const session = order.packingSession;
    if (!session) throw new NotFoundError("packing session");
    if (session.version !== sessionVersion)
      throw new ConflictError(
        `the packing session was changed by someone else (expected version ${sessionVersion}, found ${session.version})`,
      );
    if (session.status !== "OPEN")
      throw new RuleViolationError("only an open packing session can be closed");
    if (order.status !== "PICKED")
      throw new RuleViolationError("only fully picked orders can be packed");
    if (order.holds.some((hold) => hold.releasedAt === null))
      throw new RuleViolationError("an order with active holds cannot be packed");
    if (session.cartons.length === 0)
      throw new RuleViolationError("a packing session needs at least one carton");

    const pickedByLine = new Map<string, number>();
    for (const task of context.tasks) {
      if (task.status !== "COMPLETE")
        throw new RuleViolationError("all pick tasks must be complete before packing");
      pickedByLine.set(
        task.orderLineId,
        (pickedByLine.get(task.orderLineId) ?? 0) + task.pickedQuantity,
      );
    }
    if (order.lines.some((line) => (pickedByLine.get(line.id) ?? 0) !== line.pickedBaseQty))
      throw new RuleViolationError("pick task quantities do not match the picked order quantities");

    const packed = new Map<string, number>();
    for (const carton of session.cartons) {
      if (carton.lines.length === 0)
        throw new RuleViolationError("every carton must contain at least one order line");
      for (const line of carton.lines)
        packed.set(line.orderLineId, (packed.get(line.orderLineId) ?? 0) + line.baseQuantity);
    }
    for (const line of order.lines) {
      if ((packed.get(line.id) ?? 0) !== line.pickedBaseQty)
        throw new RuleViolationError(
          `carton quantities must match the picked quantity for order line ${line.lineNo}`,
        );
    }
    if ([...packed.keys()].some((lineId) => !order.lines.some((line) => line.id === lineId)))
      throw new RuleViolationError("a carton contains an item that is not on the order");

    const stock = this.stock;
    if (!stock) throw new RuleViolationError("inventory reservations are not configured");
    for (const task of context.tasks) {
      if (task.pickedQuantity === 0 || task.issuePosted) continue;
      const settled = await stock.settleReservation(
        {
          reservationId: task.reservationId,
          warehouseId: order.warehouseId,
          sku: task.sku,
          locationId: task.locationId,
          quantity: task.pickedQuantity,
          orderLineId: task.orderLineId,
          consumedQuantity: task.pickedQuantity,
          pickTaskId: task.id,
          createdBy: currentActor(),
        },
        transaction,
      );
      if (!settled) throw new RuleViolationError("a picked stock reservation could not be issued");
    }
    return this.repository.closePackingSession(
      order.id,
      sessionId,
      sessionVersion,
      currentActor(),
      transaction,
    );
  }
}

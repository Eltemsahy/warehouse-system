import { describe, expect, it } from "vitest";
import {
  ORDER_STATUSES,
  canTransition,
  headerEditable,
  isIsoDate,
  linesEditable,
  type OrderStatus,
} from "../../modules/inbound/domain/model.js";

describe("order status moves", () => {
  const moves = (from: OrderStatus) => ORDER_STATUSES.filter((to) => canTransition(from, to));

  it("follows the App Flow, and can skip Arriving when no ASN announces the goods", () => {
    expect(moves("EXPECTED")).toEqual(["ARRIVING", "RECEIVING", "CANCELLED"]);
    expect(moves("ARRIVING")).toEqual(["RECEIVING", "CANCELLED"]);
    expect(moves("RECEIVING")).toEqual(["RECEIVED"]);
    expect(moves("RECEIVED")).toEqual(["PUTAWAY_COMPLETE"]);
  });

  it("ends at Putaway Complete or Cancelled", () => {
    expect(moves("PUTAWAY_COMPLETE")).toEqual([]);
    expect(moves("CANCELLED")).toEqual([]);
  });

  it("never goes backwards or stays where it is", () => {
    const order = ["EXPECTED", "ARRIVING", "RECEIVING", "RECEIVED", "PUTAWAY_COMPLETE"];
    for (const from of ORDER_STATUSES) {
      expect(canTransition(from, from), from).toBe(false);
      for (const to of ORDER_STATUSES) {
        if (order.includes(from) && order.includes(to) && order.indexOf(to) < order.indexOf(from)) {
          expect(canTransition(from, to), `${from} -> ${to}`).toBe(false);
        }
      }
    }
  });

  it("only lets an order be cancelled before any goods are being received", () => {
    const cancellable = ORDER_STATUSES.filter((s) => canTransition(s, "CANCELLED"));
    expect(cancellable).toEqual(["EXPECTED", "ARRIVING"]);
  });
});

describe("what can be edited", () => {
  it("lets the lines change only while the order is Expected", () => {
    expect(ORDER_STATUSES.filter(linesEditable)).toEqual(["EXPECTED"]);
  });

  it("lets the header change until the goods are all in", () => {
    expect(ORDER_STATUSES.filter(headerEditable)).toEqual(["EXPECTED", "ARRIVING", "RECEIVING"]);
  });
});

describe("isIsoDate", () => {
  it("accepts real calendar dates", () => {
    for (const d of ["2026-03-01", "2024-02-29", "2026-12-31", "1999-01-01"])
      expect(isIsoDate(d), d).toBe(true);
  });

  it("refuses everything else", () => {
    for (const d of [
      "2026-02-30",
      "2025-02-29",
      "2026-13-01",
      "2026-00-10",
      "2026-3-1",
      "01/03/2026",
      "2026-03-01T10:00:00Z",
      "",
      "tomorrow",
    ]) {
      expect(isIsoDate(d), d).toBe(false);
    }
  });
});

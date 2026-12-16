import { describe, expect, it } from "vitest";
import {
  ASN_STATUSES,
  ORDER_STATUSES,
  asnEditable,
  asnIsLive,
  canAnnounceAgainst,
  canAsnTransition,
  canTransition,
  orderStatusAfterAnnounce,
  orderStatusAfterAsnCancelled,
  type AsnStatus,
  headerEditable,
  isIsoDate,
  linesEditable,
  type OrderStatus,
} from "../../modules/inbound/domain/model.js";

describe("order status moves", () => {
  const moves = (from: OrderStatus) => ORDER_STATUSES.filter((to) => canTransition(from, to));

  it("follows the App Flow, and can skip Arriving when no ASN announces the goods", () => {
    expect(moves("EXPECTED")).toEqual(["ARRIVING", "RECEIVING", "CANCELLED"]);
    expect(moves("ARRIVING")).toEqual(["EXPECTED", "RECEIVING", "CANCELLED"]); // back to Expected only when the last ASN is cancelled
    expect(moves("RECEIVING")).toEqual(["RECEIVED"]);
    expect(moves("RECEIVED")).toEqual(["PUTAWAY_COMPLETE"]);
  });

  it("ends at Putaway Complete or Cancelled", () => {
    expect(moves("PUTAWAY_COMPLETE")).toEqual([]);
    expect(moves("CANCELLED")).toEqual([]);
  });

  it("never goes backwards, except from Arriving back to Expected, or stays where it is", () => {
    const order = ["EXPECTED", "ARRIVING", "RECEIVING", "RECEIVED", "PUTAWAY_COMPLETE"];
    for (const from of ORDER_STATUSES) {
      expect(canTransition(from, from), from).toBe(false);
      for (const to of ORDER_STATUSES) {
        const allowedBack = from === "ARRIVING" && to === "EXPECTED";
        if (
          !allowedBack &&
          order.includes(from) &&
          order.includes(to) &&
          order.indexOf(to) < order.indexOf(from)
        ) {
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

describe("ASN status moves", () => {
  const moves = (from: AsnStatus) => ASN_STATUSES.filter((to) => canAsnTransition(from, to));

  it("goes Announced, Arrived, Received, and can be cancelled only before it arrives", () => {
    expect(moves("ANNOUNCED")).toEqual(["ARRIVED", "CANCELLED"]);
    expect(moves("ARRIVED")).toEqual(["RECEIVED"]);
    expect(moves("RECEIVED")).toEqual([]);
    expect(moves("CANCELLED")).toEqual([]);
  });

  it("counts an announced or arrived ASN as live, and lets only an announced one be edited", () => {
    expect(ASN_STATUSES.filter(asnIsLive)).toEqual(["ANNOUNCED", "ARRIVED"]);
    expect(ASN_STATUSES.filter(asnEditable)).toEqual(["ANNOUNCED"]);
  });
});

describe("what an ASN does to its order", () => {
  it("takes new ASNs until the goods are all in", () => {
    expect(ORDER_STATUSES.filter(canAnnounceAgainst)).toEqual([
      "EXPECTED",
      "ARRIVING",
      "RECEIVING",
    ]);
  });

  it("moves an Expected order to Arriving and leaves the others alone", () => {
    expect(orderStatusAfterAnnounce("EXPECTED")).toBe("ARRIVING");
    for (const s of ORDER_STATUSES.filter((x) => x !== "EXPECTED"))
      expect(orderStatusAfterAnnounce(s), s).toBe(s);
  });

  it("takes an Arriving order back to Expected only when no other ASN is live", () => {
    expect(orderStatusAfterAsnCancelled("ARRIVING", 0)).toBe("EXPECTED");
    expect(orderStatusAfterAsnCancelled("ARRIVING", 1)).toBe("ARRIVING");
    for (const s of ORDER_STATUSES.filter((x) => x !== "ARRIVING")) {
      expect(orderStatusAfterAsnCancelled(s, 0), s).toBe(s); // Receiving and the rest do not move back
    }
  });
});

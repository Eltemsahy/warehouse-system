import { describe, expect, it } from "vitest";
import { MasterDataReferences } from "../../modules/inventory/infrastructure/master-data-references.js";

type Flag = { isActive: boolean } | null;
type LocationFlag = { isActive: boolean; status: "AVAILABLE" | "BLOCKED" } | null;

/** Directories with a fixed answer for each lookup. */
const refs = (o: { warehouse: Flag; location: LocationFlag; item: Flag }) =>
  new MasterDataReferences(
    { getWarehouse: async () => o.warehouse, getLocation: async () => o.location },
    { getItem: async () => o.item },
  );

const active = { isActive: true };
const retired = { isActive: false };
const available = { isActive: true, status: "AVAILABLE" as const };
const blocked = { isActive: true, status: "BLOCKED" as const };
const retiredLocation = { isActive: false, status: "AVAILABLE" as const };
const check = (r: MasterDataReferences, direction: "IN" | "OUT") =>
  r.problem("w", "SKU-1", "A-01", direction);

describe("MasterDataReferences", () => {
  it("accepts stock for active master data, both ways", async () => {
    const r = refs({ warehouse: active, location: available, item: active });
    expect(await check(r, "IN")).toBeUndefined();
    expect(await check(r, "OUT")).toBeUndefined();
  });

  it("rejects an unknown warehouse, location or SKU, both ways", async () => {
    for (const direction of ["IN", "OUT"] as const) {
      expect(
        await check(refs({ warehouse: null, location: available, item: active }), direction),
      ).toContain("warehouse");
      expect(
        await check(refs({ warehouse: active, location: null, item: active }), direction),
      ).toContain("A-01");
      expect(
        await check(refs({ warehouse: active, location: available, item: null }), direction),
      ).toContain("SKU-1");
    }
  });

  it("rejects adding stock to an inactive warehouse, location or SKU", async () => {
    expect(
      await check(refs({ warehouse: retired, location: available, item: active }), "IN"),
    ).toContain("warehouse");
    expect(
      await check(refs({ warehouse: active, location: retiredLocation, item: active }), "IN"),
    ).toContain("A-01");
    expect(
      await check(refs({ warehouse: active, location: available, item: retired }), "IN"),
    ).toContain("SKU-1");
  });

  it("lets stock leave an inactive warehouse, location or SKU", async () => {
    expect(
      await check(refs({ warehouse: retired, location: available, item: active }), "OUT"),
    ).toBeUndefined();
    expect(
      await check(refs({ warehouse: active, location: retiredLocation, item: active }), "OUT"),
    ).toBeUndefined();
    expect(
      await check(refs({ warehouse: active, location: available, item: retired }), "OUT"),
    ).toBeUndefined();
    expect(
      await check(refs({ warehouse: retired, location: retiredLocation, item: retired }), "OUT"),
    ).toBeUndefined();
  });

  it("rejects adding stock to a blocked location, whatever else is in order", async () => {
    const r = refs({ warehouse: active, location: blocked, item: active });
    expect(await check(r, "IN")).toContain("blocked");
    expect(await check(r, "IN")).toContain("A-01");
  });

  it("lets stock leave a blocked location, so a damaged rack can be emptied", async () => {
    expect(
      await check(refs({ warehouse: active, location: blocked, item: active }), "OUT"),
    ).toBeUndefined();
  });

  it("still reports an unknown location before a blocked one", async () => {
    expect(await check(refs({ warehouse: active, location: null, item: active }), "IN")).toContain(
      "unknown location",
    );
  });
});

# outbound module

P3-1 supports sales-order intake with address snapshots and converted item quantities, order
listing/detail, versioned holds and cancellation, and append-only status history. Catalog and
location lookups enter through `OutboundMasterData`; persistence is behind `OutboundRepository`.

The order currently starts `OPEN`. Adding the first hold moves it to `ON_HOLD`; the original
fulfillment status is retained and restored after its final hold is released. Cancellation is
limited to open or held orders in this slice. Later outbound slices own allocation through packing
and extend the same status history.

Layers: `api/` -> `application/` -> `domain/` <- `infrastructure/`. Expose only what's needed
through `index.ts`. Own schema: `outbound`.

# outbound module

P3-1 supports sales-order intake with address snapshots and converted item quantities, order
listing/detail, versioned holds and cancellation, and append-only status history. P3-2 adds stock
allocation across locations, partial allocation with `BACKORDERED` status, retries after
replenishment, and reservation release when an order is cancelled. Catalog and stock lookups enter
through application ports; persistence is behind `OutboundRepository`.

The order currently starts `OPEN`. Adding the first hold moves it to `ON_HOLD`; the original
fulfillment status is retained and restored after its final hold is released. Allocation reserves
only currently available on-hand quantities and visits locations in code order. Lot/serial,
quality-status, and pick-priority filtering are not implemented in this checkout, so this slice
must not be treated as the final inventory eligibility policy. Reservation writes and order status
changes are separately persisted; failed status changes release newly created reservations, and
retries can resume from reservations already linked to the order line.

Pick confirmation retains the actually picked quantities and releases any unpicked reservation;
it does not post an ISSUE movement. A short pick leaves only the unpicked remainder backordered.
Each fully picked order has one packing session containing one or more typed cartons. Closing
requires carton quantities to match every picked order line and atomically settles reservations,
posts ISSUE movements, closes the session, and moves the order to `PACKED`. Carton types are
managed as outbound master data and can be deactivated rather than deleted. Dispatch moves a
packed order to `SHIPPED` and stores the carrier and tracking number in an immutable shipment
record. Carrier API integration is not part of this slice.

Inventory P3-7 adds explicit min/max replenishment rules for pickable locations. Evaluating a rule
reserves available stock from an eligible storage location in a replenishment task; task completion
transfers the stock atomically, after which backordered orders can be allocated again.

Layers: `api/` -> `application/` -> `domain/` <- `infrastructure/`. Expose only what's needed
through `index.ts`. Own schema: `outbound`.

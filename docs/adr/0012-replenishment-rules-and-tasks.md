# ADR 0012: Replenishment rules and tasks

- **Status:** Accepted
- **Context:** Pickable locations need a controlled way to request stock from storage locations without overselling source stock or making replenishment transfers invisible to the inventory ledger.
- **Decision:**
  1. **Rules are defined per warehouse, SKU, and pickable destination location** with minimum and maximum quantity levels.
  2. **Rule evaluation is explicit and uses available stock.** Evaluating a rule creates a task when destination availability is at or below its minimum; it is not an implicit background process. The task targets the maximum, but may be partial when no single eligible source has enough stock.
  3. **Use one eligible storage source per task.** Select the source with the most available stock (breaking ties by location code) and reserve the task quantity there. A rule may have at most one open task, preventing duplicate work and double-allocation.
  4. **Task completion posts an inventory transfer atomically.** Completing a task moves the reserved quantity from its source to its destination as ledger movements.
  5. **A task is not completed against stale destination stock.** If completing it would exceed the destination maximum because stock changed since evaluation, cancel the task and reevaluate the rule.
- **Consequences:** Replenishment is auditable through the inventory ledger and cannot silently consume stock already promised elsewhere. Operators explicitly evaluate rules and must refresh tasks made stale by other stock activity.

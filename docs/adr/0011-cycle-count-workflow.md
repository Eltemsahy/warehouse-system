# ADR 0011: Cycle count workflow

- **Status:** Accepted
- **Context:** Cycle counts must correct inventory without letting expected quantities bias the physical count or allowing a stale count to overwrite intervening stock movements.
- **Decision:**
  1. **Counts are blind.** The expected stock quantity is not shown to the person entering the physical count.
  2. **A count session covers one location.** The session may contain multiple item lines for that location.
  3. **A count is tied to its stock snapshot.** If the relevant stock changes after the snapshot, mark the count stale and require a recount rather than applying its variance to the new balance.
  4. **Every nonzero variance requires approval by a different user** from the one who submitted the count. Zero-variance lines do not require variance approval.
  5. **Approval and stock correction are atomic.** The approval decision and any resulting inventory adjustment commit together; submitted count lines remain immutable.
- **Consequences:** A stale count cannot silently overwrite later stock activity. A submitter cannot approve their own nonzero variance, so approval requires another authorized user.

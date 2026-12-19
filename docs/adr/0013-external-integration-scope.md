# ADR 0013: External integration boundaries and scope

- **Status:** Accepted
- **Context:** Phase 4 includes carrier and ERP integrations, but provider choices are not yet known. EDI and customs workflows are planned beyond the Phase 4 MVP.
- **Decision:**
  1. **Keep carrier and ERP integrations behind module-owned ports.** Do not couple domain workflows to a provider before one is selected.
  2. **Defer provider-specific adapters until vendor selection.**
  3. **Keep EDI (P4-7) and customs (P4-8) outside the Phase 4 MVP.**
- **Consequences:** The Phase 3 warehouse workflows can operate without carrier or ERP integrations; Phase 4 adds external connectivity rather than being a prerequisite for those core workflows. A usable operator UI remains a separate frontend concern and is not supplied by these backend integrations.

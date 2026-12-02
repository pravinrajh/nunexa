# 11 — Document Memory & Rules

> **Last Updated:** 2026-12-02 (Phase 4)

---

## Rule hierarchy (explicit)

1. **Published template** `Template.extractionRulesJson` — wins per field; never overridden by memory
2. **Template-scoped Document Memory** (`fingerprint` + `organizationId` + `templateId`)
3. **Org Document Memory** (`templateId` null)
4. **Heuristics / Stage 3 LLM chain**

Guests (`organization_id is None`) never read or write Document Memory.

---

## Safe merge

`memory.merge_rules()` merges by field key. Incomplete learning cannot delete an existing field rule. Invalid regex patterns are rejected (`rules_engine.validate_rule_pattern`).

---

## Failure handling

- When memory rules are tried and required fields miss → `record_memory_failure()` increments `failCount`
- Quarantine when `failCount >= MEMORY_FAIL_QUARANTINE` (default 5) and success ratio `< MEMORY_MIN_SUCCESS_RATIO` (default 0.4)
- Quarantined rows are skipped (`_quarantined`) so low-confidence memory cannot bypass LLM extraction

---

## Provenance

Rules carry `provenance` (`template` | `document_memory`) and timestamps where learned. Confidence priors differ by provenance (template ≈ 0.93, memory ≈ 0.90).

---

## Learning policy

Auto-learned rules after LLM/heuristic success are **candidates** merged into memory — not automatically elevated over published template rules. Human corrections should not become permanent rules without review (Phase 5 HITL).

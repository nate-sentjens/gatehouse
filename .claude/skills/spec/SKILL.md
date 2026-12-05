---
name: spec
description: Turn the revealed event spec into SPEC.md (numbered requirements + literal contract), features.json, and seed DECISIONS.md. No code.
disable-model-invocation: true
---

# /spec: spec → SPEC.md + features.json

**Objective:** a precise, testable restatement of the organisers' spec. Every
literal the hidden test suite could check is written down once, here.

**Input:** the spec text Nate pastes after `/spec` (or a file path he gives).

**Outputs:**
- `spec/original.md`: the spec **verbatim** (no edits, no reformatting).
- `SPEC.md` (sections below).
- `features.json`.
- `DECISIONS.md` seeded with the decisions made here.

**Boundaries:** no app code, no tests, no stack choice. Don't invent features.
Don't "improve" the spec; record ambiguity instead.

## SPEC.md sections
1. **Requirements**: numbered `R1..Rn`, one testable behaviour each, quoting
   the spec's words where possible. Split compound sentences.
2. **Contract table**: one row per endpoint:
   `| R-id | Method | Path | Auth | Request (fields, types, required) | Success (status, body) | Errors (status → when) |`
   Then, explicitly: error body shape, ID format, timestamp format, ordering of
   every list, pagination params/defaults/max, defaults for optional fields,
   limits (lengths, counts, rate limits), casing of field names.
3. **Invariants under concurrency**: each rule that concurrent requests could
   break (uniqueness, counters, ordering, balances), with its R-id.
4. **Unspecified behaviour → our decision**:
   `| Question | Decision (conservative default) | Why |`. Defaults: 401 for
   no/invalid auth, 404 (not 403) for other users' resources unless the spec
   says otherwise, 400 for validation with field detail, 409 for conflicts,
   newest-first only if the spec implies it (else creation order, stable).
5. **Questions for organizers**: what to ask at the desk, ranked by risk.

## features.json
```json
[{"id": "F1", "title": "Register and log in", "spec_refs": ["R1", "R2"],
  "tests": [], "passes": false, "evidence": null}]
```
One feature = one vertical slice that can ship alone, ordered by dependency
(auth first). Every R-id appears in exactly one feature.

## Self-check before stopping
- Every sentence of `spec/original.md` maps to an R-id or a decision row.
- Every endpoint/field/status in the original appears literally in the table.

## STOP
Print a short summary (counts of R-ids, features, open questions) and say:
"Nate: please review SPEC.md literals and the decisions table; correct anything
misread, then run /skeleton." Do not continue.

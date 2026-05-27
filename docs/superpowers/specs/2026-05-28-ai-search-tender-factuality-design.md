# AI Search Tender Factuality Refinement Design

## Context

AI search already uses a guarded RAG flow for tender overviews. The relevant
assets live under `backend/app/rag/internalprompting/{it,en}/`, with supporting
logic in planning coverage, fact-sheet extraction, and procedure guardrails.

The Sardegna evaluation highlights a recurring class of quality failures:
the generated synthesis gives a good high-level description, but still loses or
misstates structured facts such as CIG per lot, lot articulation, amounts,
award criterion, execution place, and contract durations. It also sometimes
declares facts missing even when they are present in the retrieved context.

The requested refinement must improve general AI-search behavior. Python code
changes are allowed only when they implement general capabilities. Production
code must not match Regione Sardegna, specific CIG values, specific amounts, or
any other case-specific string in order to force a desired answer.

## Goals

- Improve long-form tender synthesis factuality for structured tender facts.
- Make prompt instructions stricter about reconciling retrieved facts before
  writing narrative text.
- Improve planning coverage so broad tender queries retrieve evidence for
  identification, CIG/lots, amounts, durations, deadlines, platform/access,
  award criteria, execution place, and contract obligations when configured.
- Allow multiple CIG values to be represented without automatically treating
  them as conflicts when the evidence associates them with distinct lots or
  distinct structured scopes.
- Represent multiple durations with their role when the source context supports
  it, for example framework agreement duration, extension, and implementation
  contract duration.
- Prevent false "not covered" claims for fields already present in the fact
  sheet or sources.
- Preserve existing procedure guardrails against unsupported numbers,
  cross-procedure contamination, and invented identifiers.

## Non-Goals

- Do not add production logic specific to Regione Autonoma della Sardegna.
- Do not hardcode the Sardegna CIG values, amounts, NUTS code, lot names, or
  duration values in Python production paths.
- Do not replace the current RAG architecture with a new retrieval stack.
- Do not weaken guardrails to make the model more permissive about unverified
  numbers.
- Do not require every answer to expose an explicit fact-sheet section; the
  long-form prompt may stay narrative when response constraints call for it.

## Benchmark Case

The Sardegna evaluation should be converted into a non-production evaluation
fixture. The fixture may contain expected facts because it is test data, not
production reasoning logic.

Expected benchmark facts:

- Four CIG values are associated with four lots:
  `B9C7A857AE`, `B9C7A86881`, `B9C7A87954`, `B9C7A88A27`.
- Lots 1 and 2 concern application services.
- Lots 3 and 4 concern project management and governance services.
- Base tender amount is 175 million euro excluding VAT.
- Estimated global value is 210 million euro excluding VAT.
- Award criterion is the economically most advantageous tender.
- Execution place is Sardegna, NUTS ITG2.
- Framework agreement duration is 36 months, with possible 12 month extension.
- Implementation contracts may last up to 48 months.
- Contract documents include topics such as fees, penalties, guarantee of exact
  performance, transparency, financial-flow traceability, subcontracting,
  termination, and personal-data processing.

## Proposed Approach

Use a layered refinement.

First, improve internalprompting. The Italian and English long-form synthesis
prompts should instruct the model to reconcile critical tender facts before
writing the answer. The prompts should explicitly forbid marking a field as
missing when it appears in the fact sheet or source blocks. They should also
prefer act-faithful phrasing over broad embellishment.

Second, improve planning coverage prompts and retrieval slots. The slot
definitions should ask for evidence around lot tables, lot objects, CIG per lot,
base amount, estimated global value, VAT exclusion, award criterion, execution
place/NUTS, framework duration, extension/prorogation, implementation contract
duration, and contract-obligation sections. This is prompt and retrieval-query
coverage, not case-specific forcing.

Third, if needed, extend Python data handling generically. The fact sheet may
gain or derive structured protected facts such as "identified values with
scope". A CIG value associated with a distinct lot should be protected and
renderable without becoming a conflict solely because another lot has another
CIG. Duration values may carry generic qualifiers extracted from nearby
language, such as framework agreement, extension, or implementation contract.
These qualifiers must be inferred from general language patterns and metadata,
not from the Sardegna benchmark values.

Fourth, add evaluation tests. Tests should use the Sardegna fixture only as
input and expected-output data. Assertions should verify general properties:
multi-lot CIGs are not collapsed into an unverified conflict, qualified
durations are not fused into one vague range, present fields are not listed as
missing, and narrative lot descriptions respect the retrieved lot split.

## Architecture

### Prompt Layer

Files:

- `backend/app/rag/internalprompting/it/tender-longform-synthesis.md`
- `backend/app/rag/internalprompting/en/tender-longform-synthesis.md`
- `backend/app/rag/internalprompting/it/planning-coverage.md`
- `backend/app/rag/internalprompting/en/planning-coverage.md`

Responsibilities:

- State the model contract for long-form synthesis.
- Define the coverage queries used to retrieve missing but important tender
  facts.
- Keep language-specific phrasing in markdown assets, not scattered through
  Python.

### Retrieval Coverage Layer

File:

- `backend/app/rag/planningcoverage.py`

Responsibilities:

- Load slot definitions from localized prompt assets.
- Run sparse, dense, and optional graph retrieval for each activated slot.
- Filter retrieved items by general evidence terms.

Potential general change:

- Add or enable general slots for execution place and contract obligations if
  the existing slot model cannot cover them cleanly.

### Fact Sheet And Guardrail Layer

File:

- `backend/app/rag/procedure_guardrails.py`

Responsibilities:

- Extract protected facts from retrieved context.
- Serialize the fact sheet into guarded prompt context.
- Validate and repair generated answers when they introduce unsupported
  protected facts.

Potential general changes:

- Represent scoped identifiers, for example CIG values linked to lots.
- Detect identifier conflicts only when values compete for the same scope, not
  when each value belongs to a different lot.
- Preserve qualified duration roles when the context provides them.

## Data Flow

1. The user asks a broad tender question.
2. Query intent identifies a tender-like overview request.
3. Planning coverage retrieves targeted evidence across configured slots.
4. Retrieved coverage items and main retrieval results are deduplicated and
   reranked.
5. Procedure guardrails build a fact sheet from scoped evidence.
6. Long-form prompt receives the fact sheet and source blocks.
7. The model writes a narrative answer constrained by verified facts.
8. Guardrails validate protected facts and repair or block unsupported claims.

## Error Handling

- If evidence contains multiple unscoped values for the same protected field,
  keep conflict behavior.
- If evidence contains multiple scoped values, render them with their scope
  instead of treating them as one unqualified conflict.
- If a critical field is absent from both fact sheet and sources, the answer may
  list it as not covered.
- If a critical field is present in fact sheet or sources, prompts and repair
  rules should prevent false "not covered" statements.
- If duration qualifiers cannot be inferred, keep values but avoid explaining
  their contractual role beyond the source wording.

## Testing Strategy

Add focused backend tests around:

- Prompt loader parity for new or changed internalprompting keys.
- Planning coverage generated queries for lots, CIG, amounts, award criteria,
  duration roles, execution place, and contract obligations.
- Fact-sheet extraction with multiple lot-scoped identifiers.
- Fact-sheet extraction with multiple qualified durations.
- Guardrail validation that still blocks unsupported numbers.
- Regression fixture based on the Sardegna evaluation.

Recommended commands:

- `cd backend && pytest -q tests/test_internal_prompting_loaders.py`
- `cd backend && pytest -q tests/test_planningcoverage.py`
- `cd backend && pytest -q tests/test_rag_procedure_guardrails.py`

## Acceptance Criteria

- A long-form tender synthesis does not state that importi, criterio di
  aggiudicazione, luogo di esecuzione, CIG, or durate are missing when they are
  present in retrieved evidence.
- Multiple CIG values tied to distinct lots are rendered as distinct lot facts,
  not as an unqualified conflict.
- Multiple duration values are expressed with their supported role where
  available.
- The Sardegna benchmark answer can include the correct lot/CIG/duration/amount
  facts without production code special-casing the benchmark.
- Existing guardrail tests for unsupported protected facts continue to pass.

## Implementation Boundaries

- Production Python may use general regular expressions for tender concepts
  such as lot numbers, CIG labels, duration units, extension/prorogation terms,
  execution-place terms, and award-criterion terms.
- Production Python must not contain strings or constants that identify the
  Sardegna case, its specific CIG values, its exact amounts, or its NUTS code
  except in test fixtures.
- Test and evaluation fixtures may contain exact expected facts.
- Prompt assets may describe general behavior and may include abstract examples,
  but should not force the Sardegna benchmark answer.

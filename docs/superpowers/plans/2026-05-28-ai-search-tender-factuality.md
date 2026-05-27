# AI Search Tender Factuality Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve AI search tender summaries so they preserve lot-scoped CIGs, qualified durations, critical tender facts, and do not mark retrieved facts as missing.

**Architecture:** Tighten the prompt contract first, then add general fact-sheet support for scoped protected values. Planning coverage remains driven by localized markdown assets; Python changes are limited to general tender concepts such as lots, CIG labels, duration roles, and scoped conflict detection.

**Tech Stack:** FastAPI backend, Python 3.11, pytest, Ruff, markdown internalprompting assets.

---

## File Structure

- Modify `backend/app/rag/internalprompting/it/tender-longform-synthesis.md`
  - Add a general pre-writing reconciliation rule for CIG/lots, amounts, durations, award criteria, execution places, and contract obligations.
- Modify `backend/app/rag/internalprompting/en/tender-longform-synthesis.md`
  - Keep English prompt parity with the Italian long-form contract.
- Modify `backend/app/rag/internalprompting/it/planning-coverage.md`
  - Expand existing generic slot queries and evidence terms.
- Modify `backend/app/rag/internalprompting/en/planning-coverage.md`
  - Keep English planning coverage parity.
- Modify `backend/app/rag/procedure_guardrails.py`
  - Add general scoped protected-value extraction for lot-scoped CIGs and qualified durations.
  - Keep raw protected values for validation and repair.
- Modify `backend/app/rag/engine.py`
  - Render scoped values in the fact sheet when available.
  - Parse scoped fact-sheet lines back into raw protected values during validation.
- Modify `backend/tests/test_rag_anonymizer_routing.py`
  - Add prompt-contract assertions.
- Modify `backend/tests/test_planningcoverage.py`
  - Add planning coverage assertions for generic tender factuality slots.
- Modify `backend/tests/test_rag_procedure_guardrails.py`
  - Add tests for scoped CIG conflicts, scoped CIG rendering, and qualified durations.
- Create `backend/tests/fixtures/sardegna_tender_factuality.json`
  - Store benchmark source snippets and expected facts as test data only.
- Create `backend/tests/test_ai_search_tender_factuality_fixture.py`
  - Verify the benchmark fixture through generic production behavior and scan production Python for forbidden case constants.

## Preflight

- [ ] **Step 1: Use an isolated workspace before implementation**

Run the `superpowers:using-git-worktrees` skill. If the skill reports that the current checkout is already isolated, continue there. If it asks for consent, ask the user before creating a worktree.

- [ ] **Step 2: Capture current git state**

Run:

```bash
git status --short
```

Expected: existing unrelated modifications may be present. Do not revert or stage them.

- [ ] **Step 3: Run focused baseline tests**

Run:

```bash
cd backend && pytest -q tests/test_rag_anonymizer_routing.py::RAGAnonymizerRoutingTests::test_tender_longform_synthesis_prompt_is_narrative_not_fact_sheet_first tests/test_planningcoverage.py::PlanningCoverageDecontaminationTests::test_planning_coverage_still_triggers_duration_scoring_platform_certs tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_blocked_fallback_masks_procedure_id_conflict
```

Expected: PASS. If these fail before edits, report the failing assertions and ask whether to continue.

---

### Task 1: Strengthen Long-Form Prompt Contract

**Files:**
- Modify: `backend/tests/test_rag_anonymizer_routing.py`
- Modify: `backend/app/rag/internalprompting/it/tender-longform-synthesis.md`
- Modify: `backend/app/rag/internalprompting/en/tender-longform-synthesis.md`

- [ ] **Step 1: Add failing prompt-contract test**

Append this test method to the existing prompt tests in `backend/tests/test_rag_anonymizer_routing.py`, near the other `test_tender_longform_*` methods:

```python
    def test_tender_longform_prompt_requires_critical_fact_reconciliation(self) -> None:
        template = PROMPT_TEMPLATES["tender_longform_synthesis"]

        self.assertIn("riconcilia prima della narrativa", template)
        for token in (
            "CIG per lotto",
            "importi",
            "durate",
            "criterio di aggiudicazione",
            "luogo di esecuzione",
            "obblighi contrattuali",
        ):
            self.assertIn(token, template)
        self.assertIn("non dichiarare assente", template)
        self.assertIn("aderenti agli atti", template)
```

- [ ] **Step 2: Run the new test to verify it fails**

Run:

```bash
cd backend && pytest -q tests/test_rag_anonymizer_routing.py::RAGAnonymizerRoutingTests::test_tender_longform_prompt_requires_critical_fact_reconciliation
```

Expected: FAIL because the new prompt phrases are not present yet.

- [ ] **Step 3: Update Italian long-form prompt**

In `backend/app/rag/internalprompting/it/tender-longform-synthesis.md`, insert these bullets under `Regole tassative:` after the existing rule about not using absent protected facts:

```markdown
- Prima di scrivere la narrativa, riconcilia prima della narrativa i fatti critici disponibili: CIG per lotto, articolazione dei lotti, importi, durate, criterio di aggiudicazione, luogo di esecuzione e obblighi contrattuali.
- Se un campo critico compare nella fact sheet o nelle SOURCE, non dichiarare assente quel campo negli aspetti non coperti; usalo con il valore verificato o con la qualifica supportata dalla fonte.
- Quando le fonti distinguono i lotti per oggetto o tipologia di servizio, conserva quella distinzione. Non descrivere i lotti come ripartizioni generiche se le SOURCE indicano categorie diverse.
- Preferisci formulazioni aderenti agli atti e al lessico della gara. Evita enfasi non necessaria se il testo degli atti supporta una descrizione piu precisa.
```

- [ ] **Step 4: Update English long-form prompt with parity wording**

In `backend/app/rag/internalprompting/en/tender-longform-synthesis.md`, insert these bullets under `Strict rules:` after the existing rule about not using absent protected facts:

```markdown
- Before writing the narrative, reconcile the critical facts available in the context: CIG per lot, lot articulation, amounts, durations, award criterion, execution place, and contractual obligations.
- If a critical field appears in the fact sheet or SOURCE blocks, do not mark that field as absent in uncovered aspects; use the verified value or the qualification supported by the source.
- When sources distinguish lots by object or service type, preserve that distinction. Do not describe lots as generic partitions if the SOURCE blocks identify different categories.
- Prefer wording faithful to the tender documents and their terminology. Avoid unnecessary emphasis when the acts support a more precise description.
```

- [ ] **Step 5: Run prompt tests**

Run:

```bash
cd backend && pytest -q tests/test_rag_anonymizer_routing.py::RAGAnonymizerRoutingTests::test_tender_longform_synthesis_prompt_is_narrative_not_fact_sheet_first tests/test_rag_anonymizer_routing.py::RAGAnonymizerRoutingTests::test_tender_longform_prompt_requires_critical_fact_reconciliation tests/test_rag_anonymizer_routing.py::RAGAnonymizerRoutingTests::test_tender_longform_prompt_forbids_missing_claims_for_fact_sheet_values
```

Expected: PASS.

- [ ] **Step 6: Commit Task 1**

Run:

```bash
git add backend/tests/test_rag_anonymizer_routing.py backend/app/rag/internalprompting/it/tender-longform-synthesis.md backend/app/rag/internalprompting/en/tender-longform-synthesis.md
git commit -m "tighten tender longform factuality prompt"
```

Expected: commit contains only the three Task 1 files.

---

### Task 2: Expand Generic Planning Coverage Terms

**Files:**
- Modify: `backend/tests/test_planningcoverage.py`
- Modify: `backend/app/rag/internalprompting/it/planning-coverage.md`
- Modify: `backend/app/rag/internalprompting/en/planning-coverage.md`

- [ ] **Step 1: Add failing planning coverage test**

Append this test method to `PlanningCoverageDecontaminationTests` in `backend/tests/test_planningcoverage.py`:

```python
    def test_planning_coverage_queries_cover_tender_factuality_fields(self) -> None:
        from app.rag.localization import get_planning_coverage_messages

        expected_terms = {
            "it": {
                "cig_lots": ("lotto 1", "oggetto lotto", "cig lotto"),
                "amounts": ("valore globale stimato", "iva esclusa", "base di gara"),
                "duration": ("accordo quadro", "contratti attuativi", "proroga"),
                "scoring": ("criterio di aggiudicazione", "offerta economicamente"),
                "platform": ("luogo di esecuzione", "nuts"),
                "sla_penalties": ("penali", "garanzia", "tracciabilita"),
                "documents": ("subappalto", "trattamento dati", "risoluzione"),
            },
            "en": {
                "cig_lots": ("lot 1", "lot object", "cig per lot"),
                "amounts": ("estimated global value", "vat excluded", "tender base"),
                "duration": ("framework agreement", "implementation contracts", "extension"),
                "scoring": ("award criterion", "most economically advantageous"),
                "platform": ("execution place", "nuts"),
                "sla_penalties": ("penalties", "guarantee", "traceability"),
                "documents": ("subcontracting", "data processing", "termination"),
            },
        }
        for lang, slots in expected_terms.items():
            get_planning_coverage_messages.cache_clear()
            msgs = get_planning_coverage_messages(lang)
            for slot, tokens in slots.items():
                flat = " ".join(
                    (
                        *msgs.slot_triggers.get(slot, ()),
                        *msgs.slot_queries.get(slot, ()),
                        *msgs.slot_evidence.get(slot, ()),
                    )
                ).casefold()
                for token in tokens:
                    self.assertIn(token, flat, msg=f"{lang}/{slot} missing {token!r}")
        get_planning_coverage_messages.cache_clear()
```

- [ ] **Step 2: Run the new planning coverage test to verify it fails**

Run:

```bash
cd backend && pytest -q tests/test_planningcoverage.py::PlanningCoverageDecontaminationTests::test_planning_coverage_queries_cover_tender_factuality_fields
```

Expected: FAIL because several required generic terms are not in the markdown assets.

- [ ] **Step 3: Update Italian planning coverage asset**

Edit `backend/app/rag/internalprompting/it/planning-coverage.md` so these message values become:

```markdown
slot_cig_lots_queries: "CIG" "lotto 1" "lotto 2" "lotto 3" "lotto 4"|"codice CIG" "lotto" "gara"|"SIMOG" "CIG" "lotti"|"CIG lotto" "oggetto lotto" "tabella lotti"
slot_cig_lots_evidence: cig|lotto|lotti|simog|oggetto lotto|cig lotto|tabella lotti

slot_amounts_queries: base d'asta|base di gara|IVA esclusa|importo|€|massimale|valore globale stimato|accordo quadro|quinto d'obbligo|20%|oneri sicurezza|importo|euro
slot_amounts_evidence: base d'asta|base asta|base di gara|iva esclusa|importo|euro|€|massimale|valore globale stimato|oneri|quinto

slot_duration_queries: "durata" "accordo quadro" "mesi" "proroga"|"contratti attuativi" "durata" "mesi"|"estensione" "rinnovo" "decorrenza" "\d+ mesi" "\d+ giorni"
slot_duration_evidence: durata|accordo quadro|contratti attuativi|mesi dalla stipula|giorni|proroga|estensione|rinnovo|decorrenza|\d+ mesi|\d+ giorni

slot_platform_trigger: piattaforma|piattaforma telematica|portale|autenticazione|spid|cie|cns|eidas|url|luogo di esecuzione|nuts
slot_platform_queries: "piattaforma telematica" "portale" "URL" "autenticazione"|"SPID" "CIE" "CNS" "eIDAS" "autenticazione"|"portale" "piattaforma telematica" "gara"|"luogo di esecuzione" "NUTS" "sede"
slot_platform_evidence: piattaforma telematica|portale|url|autenticazione|spid|cie|cns|eidas|luogo di esecuzione|nuts|sede

slot_scoring_trigger: punteggio|offerta tecnica|offerta economica|criterio|criterio di aggiudicazione|valutazione|qualità/prezzo|offerta economicamente
slot_scoring_queries: "criterio di aggiudicazione" "offerta economicamente" "vantaggiosa"|"punteggio" "offerta tecnica" "offerta economica" "criteri di valutazione"|"punteggio tecnico" "punteggio economico" "qualità/prezzo"
slot_scoring_evidence: criterio di aggiudicazione|offerta economicamente|punteggio|offerta tecnica|offerta economica|criteri di valutazione|punteggio tecnico|punteggio economico|qualità/prezzo

slot_sla_penalties_queries: "penale" "%" "livello di servizio" "SLA" "disponibilità"|"penali" "garanzia" "tracciabilita" "livelli di servizio" "risoluzione"
slot_sla_penalties_evidence: sla|penale|penali|garanzia|tracciabilita|livello di servizio|disponibilità|risoluzione

slot_documents_queries: "PASSOE" "AVCpass" "DGUE" "garanzia" "cauzione"|"max" "lotti" "aggiudicabili" "partecipare" "vincolo"|"documentazione amministrativa" "disciplinare" "allegati"|"subappalto" "trattamento dati" "risoluzione"
slot_documents_evidence: passoe|avcpass|dgue|garanzia|cauzione|vincolo|allegati|subappalto|trattamento dati|risoluzione
```

- [ ] **Step 4: Update English planning coverage asset**

Edit `backend/app/rag/internalprompting/en/planning-coverage.md` so these message values become:

```markdown
slot_cig_lots_queries: "CIG" "lot 1" "lot 2" "lot 3" "lot 4"|"CIG code" "lot" "tender"|"SIMOG" "CIG" "lots"|"CIG per lot" "lot object" "lot table"
slot_cig_lots_evidence: cig|lot|lots|simog|lot object|cig per lot|lot table

slot_amounts_trigger: amount|tender base|base amount|value|euro|charges|ceiling|estimated global value|vat excluded
slot_amounts_queries: tender base|base amount|VAT excluded|amount|€|ceiling|estimated global value|framework agreement|fifth obligation|20%|security charges|euro
slot_amounts_evidence: tender base|base amount|vat excluded|amount|euro|€|ceiling|estimated global value|charges|fifth obligation

slot_duration_trigger: duration|months|days|extension|renewal|start date|signing|framework agreement|implementation contracts
slot_duration_queries: "duration" "framework agreement" "months" "extension"|"implementation contracts" "duration" "months"|"renewal" "start date" "\d+ months" "\d+ days"
slot_duration_evidence: duration|framework agreement|implementation contracts|months from signing|days|extension|renewal|start date|\d+ months|\d+ days

slot_platform_trigger: e-procurement platform|portal|authentication|spid|cie|cns|eidas|url|execution place|nuts
slot_platform_queries: "e-procurement platform" "portal" "URL" "authentication"|"SPID" "CIE" "CNS" "eIDAS" "authentication"|"portal" "e-procurement platform" "tender"|"execution place" "NUTS" "location"
slot_platform_evidence: e-procurement platform|portal|url|authentication|spid|cie|cns|eidas|execution place|nuts|location

slot_scoring_trigger: score|technical bid|economic bid|criterion|award criterion|evaluation|quality/price|most economically advantageous
slot_scoring_queries: "award criterion" "most economically advantageous" "tender"|"score" "technical bid" "economic bid" "evaluation criteria"|"technical score" "economic score" "quality/price"
slot_scoring_evidence: award criterion|most economically advantageous|score|technical bid|economic bid|evaluation criteria|technical score|economic score|quality/price

slot_sla_penalties_trigger: sla|penalty|penalties|service level|availability|guarantee|traceability
slot_sla_penalties_queries: "penalty" "%" "service level" "SLA" "availability"|"penalties" "guarantee" "traceability" "service levels" "termination"
slot_sla_penalties_evidence: sla|penalty|penalties|guarantee|traceability|service level|availability|termination

slot_documents_trigger: passoe|avcpass|dgue|guarantee|bond|documents|constraint|subcontracting|data processing|termination
slot_documents_queries: "PASSOE" "AVCpass" "DGUE" "guarantee" "bond"|"max" "lots" "awardable" "participate" "constraint"|"administrative documents" "disciplinare" "attachments"|"subcontracting" "data processing" "termination"
slot_documents_evidence: passoe|avcpass|dgue|guarantee|bond|constraint|attachments|subcontracting|data processing|termination
```

- [ ] **Step 5: Run planning coverage tests**

Run:

```bash
cd backend && pytest -q tests/test_planningcoverage.py::PlanningCoverageDecontaminationTests
```

Expected: PASS.

- [ ] **Step 6: Commit Task 2**

Run:

```bash
git add backend/tests/test_planningcoverage.py backend/app/rag/internalprompting/it/planning-coverage.md backend/app/rag/internalprompting/en/planning-coverage.md
git commit -m "expand generic tender planning coverage"
```

Expected: commit contains only the three Task 2 files.

---

### Task 3: Add General Scoped Fact Extraction

**Files:**
- Modify: `backend/tests/test_rag_procedure_guardrails.py`
- Modify: `backend/app/rag/procedure_guardrails.py`

- [ ] **Step 1: Add failing scoped extraction tests**

Add these tests to `RagEngineGuardrailValidationTests` in `backend/tests/test_rag_procedure_guardrails.py`:

```python
    def test_fact_sheet_treats_lot_scoped_cigs_as_distinct_values(self) -> None:
        from app.rag.procedure_guardrails import build_fact_sheet

        sheet = build_fact_sheet(
            [
                {
                    "text": (
                        "Lotto 1 - servizi applicativi - CIG A123456789. "
                        "Lotto 2 - servizi applicativi - CIG B123456789."
                    ),
                    "metadata": {"chunk_index": 1},
                }
            ],
            query="riassumi la gara con CIG e lotti",
        )

        self.assertEqual(sheet.cigs, ("A123456789", "B123456789"))
        self.assertEqual(
            sheet.scoped_cigs,
            ("Lotto 1: CIG A123456789", "Lotto 2: CIG B123456789"),
        )
        self.assertNotIn("cig", sheet.conflicts)
        self.assertEqual(sheet.status, FactStatus.VERIFIED)

    def test_fact_sheet_keeps_cig_conflict_for_same_lot_scope(self) -> None:
        from app.rag.procedure_guardrails import build_fact_sheet

        sheet = build_fact_sheet(
            [
                {
                    "text": (
                        "Lotto 1 - servizi applicativi - CIG A123456789. "
                        "Lotto 1 - rettifica - CIG B123456789."
                    ),
                    "metadata": {"chunk_index": 1},
                }
            ],
            query="riassumi la gara con CIG e lotti",
        )

        self.assertEqual(sheet.cigs, ("A123456789", "B123456789"))
        self.assertIn("cig", sheet.conflicts)
        self.assertEqual(sheet.status, FactStatus.CONFLICT)

    def test_fact_sheet_qualifies_duration_roles_from_generic_tender_terms(self) -> None:
        from app.rag.procedure_guardrails import build_fact_sheet

        sheet = build_fact_sheet(
            [
                {
                    "text": (
                        "La durata dell'accordo quadro e di 36 mesi. "
                        "E prevista una proroga di 12 mesi. "
                        "I contratti attuativi possono avere durata fino a 48 mesi."
                    ),
                    "metadata": {"chunk_index": 2},
                }
            ],
            query="riassumi durata accordo quadro e contratti attuativi",
        )

        self.assertEqual(sheet.durations, ("36 mesi", "12 mesi", "48 mesi"))
        self.assertEqual(
            sheet.scoped_durations,
            (
                "accordo quadro: 36 mesi",
                "proroga/estensione: 12 mesi",
                "contratto attuativo: 48 mesi",
            ),
        )
```

- [ ] **Step 2: Run scoped extraction tests to verify they fail**

Run:

```bash
cd backend && pytest -q tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_fact_sheet_treats_lot_scoped_cigs_as_distinct_values tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_fact_sheet_keeps_cig_conflict_for_same_lot_scope tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_fact_sheet_qualifies_duration_roles_from_generic_tender_terms
```

Expected: FAIL because `FactSheet` has no `scoped_cigs` or `scoped_durations`.

- [ ] **Step 3: Add scoped fields and generic regexes**

In `backend/app/rag/procedure_guardrails.py`, update the `FactSheet` dataclass:

```python
@dataclass(frozen=True)
class FactSheet:
    procedure_label: ProcedureLabel
    procedure_ids: tuple[str, ...] = ()
    cigs: tuple[str, ...] = ()
    scoped_cigs: tuple[str, ...] = ()
    critical_days: tuple[str, ...] = ()
    durations: tuple[str, ...] = ()
    scoped_durations: tuple[str, ...] = ()
    amounts: tuple[str, ...] = ()
    locations: tuple[str, ...] = ()
    percentages: tuple[str, ...] = ()
    source_ids: tuple[str, ...] = ()
    conflicts: tuple[str, ...] = ()
    status: FactStatus = FactStatus.NOT_DETECTED
```

Then add these generic patterns after `_PARAGRAPH_SPLIT_RE`:

```python
_LOT_SCOPE_RE = re.compile(
    r"\b(?:lotto|lot)\s*(?:n\.?|numero|number|no\.?)?\s*(?P<id>[0-9]+[A-Za-z]?)\b",
    re.IGNORECASE,
)
_SENTENCE_RE = re.compile(r"[^.!?\n]+[.!?]?")
_DURATION_SCOPE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "accordo quadro",
        re.compile(r"\b(?:accordo\s+quadro|framework\s+agreement)\b", re.IGNORECASE),
    ),
    (
        "proroga/estensione",
        re.compile(r"\b(?:proroga|estensione|extension|renewal)\b", re.IGNORECASE),
    ),
    (
        "contratto attuativo",
        re.compile(
            r"\b(?:contratt[oi]\s+attuativ[oi]|implementation\s+contracts?)\b",
            re.IGNORECASE,
        ),
    ),
)
```

- [ ] **Step 4: Add generic scoped extraction helpers**

Add these helpers after `_extract_location_values`:

```python
def _sentence_spans(text: str) -> tuple[tuple[int, int, str], ...]:
    return tuple((m.start(), m.end(), m.group(0)) for m in _SENTENCE_RE.finditer(text or ""))


def _sentence_for_offset(
    spans: tuple[tuple[int, int, str], ...],
    offset: int,
) -> str:
    for start, end, sentence in spans:
        if start <= offset <= end:
            return sentence
    return ""


def _lot_scope_label(sentence: str, offset: int) -> str | None:
    prefix = sentence[: max(offset, 0)]
    matches = list(_LOT_SCOPE_RE.finditer(prefix))
    if not matches:
        matches = list(_LOT_SCOPE_RE.finditer(sentence))
    if not matches:
        return None
    lot_id = matches[-1].group("id")
    return f"Lotto {lot_id}"


def _extract_scoped_cig_values(text: str) -> tuple[ScopedProtectedValue, ...]:
    spans = _sentence_spans(text)
    values: list[ScopedProtectedValue] = []
    for match in _CIG_RE.finditer(text or ""):
        sentence = _sentence_for_offset(spans, match.start())
        scope = _lot_scope_label(sentence, sentence.find(match.group(0)))
        if not scope:
            continue
        values.append(
            ScopedProtectedValue(
                scope_key=_canonical_token(scope),
                scope_label=scope,
                value=match.group(1),
            )
        )
    return _unique_scoped_values(values)


def _duration_scope_label(sentence: str) -> str | None:
    for label, pattern in _DURATION_SCOPE_PATTERNS:
        if pattern.search(sentence or ""):
            return label
    return None


def _extract_scoped_duration_values(text: str) -> tuple[ScopedProtectedValue, ...]:
    spans = _sentence_spans(text)
    values: list[ScopedProtectedValue] = []
    for pattern, unit in (
        (_MONTH_RE, _repair_messages().unit_months),
        (_YEAR_RE, _repair_messages().unit_years),
    ):
        for match in pattern.finditer(text or ""):
            sentence = _sentence_for_offset(spans, match.start())
            scope = _duration_scope_label(sentence)
            if not scope:
                continue
            values.append(
                ScopedProtectedValue(
                    scope_key=_canonical_token(scope),
                    scope_label=scope,
                    value=f"{match.group(1)} {unit}",
                )
            )
    return _unique_scoped_values(values)
```

Add this dataclass and helpers before `FactSheet`:

```python
@dataclass(frozen=True)
class ScopedProtectedValue:
    scope_key: str
    scope_label: str
    value: str

    def render_cig(self) -> str:
        return f"{self.scope_label}: CIG {self.value}"

    def render_duration(self) -> str:
        return f"{self.scope_label}: {self.value}"


def _unique_scoped_values(
    values: Sequence[ScopedProtectedValue],
) -> tuple[ScopedProtectedValue, ...]:
    seen: set[tuple[str, str]] = set()
    result: list[ScopedProtectedValue] = []
    for value in values:
        key = (value.scope_key, _canonical_token(value.value))
        if key in seen:
            continue
        seen.add(key)
        result.append(value)
    return tuple(result)


def _scoped_values_cover_all(
    raw_values: Sequence[str],
    scoped_values: Sequence[ScopedProtectedValue],
) -> bool:
    if not raw_values or not scoped_values:
        return False
    raw = {_canonical_token(value) for value in raw_values}
    scoped = {_canonical_token(value.value) for value in scoped_values}
    if raw - scoped:
        return False
    by_scope: dict[str, set[str]] = {}
    for value in scoped_values:
        by_scope.setdefault(value.scope_key, set()).add(_canonical_token(value.value))
    return all(len(values) == 1 for values in by_scope.values())
```

- [ ] **Step 5: Apply scoped values in `build_fact_sheet`**

In `build_fact_sheet`, add local lists next to `cigs` and `durations`:

```python
    scoped_cigs: list[ScopedProtectedValue] = []
    scoped_durations: list[ScopedProtectedValue] = []
```

Inside the extraction loop, after CIG and duration extraction:

```python
        scoped_cigs.extend(_extract_scoped_cig_values(clean_text))
        scoped_durations.extend(_extract_scoped_duration_values(clean_text))
```

After normalized raw values are computed, add:

```python
    normalized_scoped_cigs = _unique_scoped_values(scoped_cigs)
    normalized_scoped_durations = _unique_scoped_values(scoped_durations)
```

Replace conflict calculation with:

```python
    conflicts = (
        *(
            ()
            if _scoped_values_cover_all(normalized_cigs, normalized_scoped_cigs)
            else _detect_conflicts(normalized_cigs, "cig")
        ),
        *_detect_conflicts(normalized_procedure_ids, "procedure_id"),
    )
```

In the returned `FactSheet`, include:

```python
        scoped_cigs=tuple(value.render_cig() for value in normalized_scoped_cigs),
        scoped_durations=tuple(
            value.render_duration() for value in normalized_scoped_durations
        ),
```

- [ ] **Step 6: Include scoped fields in context parser and replacements**

In `fact_sheet_from_guarded_context`, update CIG and duration parsing so raw protected values are recovered from scoped fact-sheet lines:

```python
    raw_cigs = values.get(em.fact_sheet_label_cig, "")
    raw_durations = values.get(em.fact_sheet_label_duration, "")

    parsed_cigs = (
        _extract_all(_CIG_RE, raw_cigs)
        if raw_cigs not in empty_markers
        else ()
    )
    parsed_durations = (
        _extract_duration_values(raw_durations)
        if raw_durations not in empty_markers
        else ()
    )
```

Then pass these fields:

```python
        cigs=parsed_cigs or split_values(em.fact_sheet_label_cig, "CIG "),
        scoped_cigs=tuple(
            part.strip()
            for part in raw_cigs.split(", ")
            if ":" in part and _CIG_RE.search(part)
        ),
        durations=parsed_durations or split_values(em.fact_sheet_label_duration),
        scoped_durations=tuple(
            part.strip()
            for part in raw_durations.split(", ")
            if ":" in part and (_MONTH_RE.search(part) or _YEAR_RE.search(part))
        ),
```

- [ ] **Step 7: Run scoped extraction tests**

Run:

```bash
cd backend && pytest -q tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_fact_sheet_treats_lot_scoped_cigs_as_distinct_values tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_fact_sheet_keeps_cig_conflict_for_same_lot_scope tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_fact_sheet_qualifies_duration_roles_from_generic_tender_terms
```

Expected: PASS.

- [ ] **Step 8: Commit Task 3**

Run:

```bash
git add backend/tests/test_rag_procedure_guardrails.py backend/app/rag/procedure_guardrails.py
git commit -m "add scoped tender fact extraction"
```

Expected: commit contains only the two Task 3 files.

---

### Task 4: Render Scoped Facts In Guarded Context

**Files:**
- Modify: `backend/tests/test_rag_procedure_guardrails.py`
- Modify: `backend/app/rag/engine.py`

- [ ] **Step 1: Add failing rendering tests**

Add these tests to `RagEngineGuardrailValidationTests` in `backend/tests/test_rag_procedure_guardrails.py`:

```python
    def test_engine_renders_scoped_cigs_without_conflict_marker(self) -> None:
        engine = HybridRAGEngine()
        sheet = FactSheet(
            procedure_label="non_attribuibile",
            cigs=("A123456789", "B123456789"),
            scoped_cigs=("Lotto 1: CIG A123456789", "Lotto 2: CIG B123456789"),
            status=FactStatus.VERIFIED,
        )

        rendered = engine._format_fact_sheet(sheet)
        parsed = fact_sheet_from_guarded_context(rendered)

        self.assertIn("cig: Lotto 1: CIG A123456789, Lotto 2: CIG B123456789", rendered)
        self.assertNotIn("conflitto_rilevato", rendered)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual(parsed.cigs, ("A123456789", "B123456789"))

    def test_engine_renders_scoped_durations_with_raw_duration_validation_values(self) -> None:
        engine = HybridRAGEngine()
        sheet = FactSheet(
            procedure_label="non_attribuibile",
            durations=("36 mesi", "12 mesi", "48 mesi"),
            scoped_durations=(
                "accordo quadro: 36 mesi",
                "proroga/estensione: 12 mesi",
                "contratto attuativo: 48 mesi",
            ),
            status=FactStatus.VERIFIED,
        )

        rendered = engine._format_fact_sheet(sheet)
        parsed = fact_sheet_from_guarded_context(rendered)

        self.assertIn("accordo quadro: 36 mesi", rendered)
        self.assertIn("contratto attuativo: 48 mesi", rendered)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual(parsed.durations, ("36 mesi", "12 mesi", "48 mesi"))
```

Also update the import list at the top of the file if needed so `fact_sheet_from_guarded_context` is imported from `app.rag.procedure_guardrails`.

- [ ] **Step 2: Run rendering tests to verify they fail**

Run:

```bash
cd backend && pytest -q tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_engine_renders_scoped_cigs_without_conflict_marker tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_engine_renders_scoped_durations_with_raw_duration_validation_values
```

Expected: FAIL because `_format_fact_sheet` still renders raw unscoped values.

- [ ] **Step 3: Update engine fact-sheet rendering**

In `backend/app/rag/engine.py`, add this helper near `_format_fact_sheet_values`:

```python
    def _format_scoped_or_raw_fact_sheet_values(
        self,
        raw_values: tuple[str, ...],
        scoped_values: tuple[str, ...],
        *,
        conflict_key: str | None,
        conflicts: tuple[str, ...],
        prefix: str = "",
    ) -> str:
        if conflict_key and conflict_key in conflicts:
            return self._format_fact_sheet_values(
                raw_values,
                conflict_key=conflict_key,
                conflicts=conflicts,
                prefix=prefix,
            )
        if scoped_values:
            return ", ".join(scoped_values)
        return self._format_fact_sheet_values(
            raw_values,
            conflict_key=conflict_key,
            conflicts=conflicts,
            prefix=prefix,
        )
```

Then update `_format_fact_sheet`:

```python
        cigs = self._format_scoped_or_raw_fact_sheet_values(
            fact_sheet.cigs,
            fact_sheet.scoped_cigs,
            conflict_key="cig",
            conflicts=fact_sheet.conflicts,
            prefix="CIG ",
        )
        durations = self._format_scoped_or_raw_fact_sheet_values(
            fact_sheet.durations,
            fact_sheet.scoped_durations,
            conflict_key=None,
            conflicts=fact_sheet.conflicts,
        )
```

And replace the duration line with:

```python
                f"{messages.fact_sheet_label_duration}: {durations}",
```

- [ ] **Step 4: Update blocked fallback rendering for scoped values**

Inside `_build_guardrail_blocked_answer`, add this helper under `values_or_missing`:

```python
        def scoped_or_missing(
            raw_values: tuple[str, ...],
            scoped_values: tuple[str, ...],
            *,
            conflict_key: str | None = None,
            prefix: str = "",
        ) -> str:
            if conflict_key and conflict_key in fact_sheet.conflicts:
                return messages.conflict_detected
            if scoped_values:
                return ", ".join(scoped_values)
            return values_or_missing(raw_values, conflict_key=conflict_key, prefix=prefix)
```

Then change the CIG and duration fallback lines:

```python
                f"- {messages.cig_label}: "
                f"{scoped_or_missing(fact_sheet.cigs, fact_sheet.scoped_cigs, conflict_key='cig', prefix='CIG ')}",
                f"- {messages.duration_label}: "
                f"{scoped_or_missing(fact_sheet.durations, fact_sheet.scoped_durations)}",
```

- [ ] **Step 5: Run rendering and fallback tests**

Run:

```bash
cd backend && pytest -q tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_engine_renders_scoped_cigs_without_conflict_marker tests/test_rag_procedure_guardrails.py::RagEngineGuardrailValidationTests::test_engine_renders_scoped_durations_with_raw_duration_validation_values tests/test_internal_prompting_loaders.py::GuardrailMessagesAssetTests::test_engine_blocked_answer_uses_italian_messages_by_default
```

Expected: PASS.

- [ ] **Step 6: Commit Task 4**

Run:

```bash
git add backend/tests/test_rag_procedure_guardrails.py backend/app/rag/engine.py
git commit -m "render scoped tender facts in fact sheet"
```

Expected: commit contains only Task 4 files.

---

### Task 5: Add Sardegna Benchmark Fixture Without Production Hardcoding

**Files:**
- Create: `backend/tests/fixtures/sardegna_tender_factuality.json`
- Create: `backend/tests/test_ai_search_tender_factuality_fixture.py`

- [ ] **Step 1: Create benchmark fixture**

Create `backend/tests/fixtures/sardegna_tender_factuality.json`:

```json
{
    "query": "Sintetizza la procedura di gara con lotti, CIG, importi, durate, criterio e luogo di esecuzione.",
    "chunks": [
        {
            "text": "La procedura aperta ai sensi dell'art. 71 del D.Lgs. 36/2023 e finalizzata alla stipula di accordi quadro per servizi di governo, sviluppo, evoluzione e gestione dei sistemi informativi della Regione, degli enti e agenzie regionali, del sistema sanitario e degli enti del territorio regionale.",
            "metadata": {"chunk_index": 1, "page_number": 1}
        },
        {
            "text": "La procedura e suddivisa in quattro lotti. Lotto 1 - servizi applicativi - CIG B9C7A857AE. Lotto 2 - servizi applicativi - CIG B9C7A86881. Lotto 3 - servizi di project management e governance - CIG B9C7A87954. Lotto 4 - servizi di project management e governance - CIG B9C7A88A27.",
            "metadata": {"chunk_index": 2, "page_number": 2}
        },
        {
            "text": "La base di gara complessiva e pari a euro 175.000.000,00 IVA esclusa. Il valore globale stimato e pari a euro 210.000.000,00 IVA esclusa. Il criterio di aggiudicazione e quello dell'offerta economicamente piu vantaggiosa.",
            "metadata": {"chunk_index": 3, "page_number": 3}
        },
        {
            "text": "Il luogo di esecuzione e Sardegna, codice NUTS ITG2. L'accordo quadro ha durata di 36 mesi, con possibile estensione di 12 mesi. I contratti attuativi possono avere durata fino a 48 mesi.",
            "metadata": {"chunk_index": 4, "page_number": 4}
        },
        {
            "text": "Lo schema di contratto attuativo disciplina corrispettivi, penali, garanzia dell'esatto adempimento, trasparenza, tracciabilita dei flussi finanziari, subappalto, risoluzione e trattamento dei dati personali.",
            "metadata": {"chunk_index": 5, "page_number": 5}
        }
    ],
    "expected": {
        "cigs": ["B9C7A857AE", "B9C7A86881", "B9C7A87954", "B9C7A88A27"],
        "scoped_cigs": [
            "Lotto 1: CIG B9C7A857AE",
            "Lotto 2: CIG B9C7A86881",
            "Lotto 3: CIG B9C7A87954",
            "Lotto 4: CIG B9C7A88A27"
        ],
        "durations": ["36 mesi", "12 mesi", "48 mesi"],
        "scoped_durations": [
            "accordo quadro: 36 mesi",
            "proroga/estensione: 12 mesi",
            "contratto attuativo: 48 mesi"
        ],
        "amounts": ["euro 175.000.000,00", "euro 210.000.000,00"]
    },
    "forbidden_in_production_python": [
        "B9C7A857AE",
        "B9C7A86881",
        "B9C7A87954",
        "B9C7A88A27",
        "175.000.000",
        "210.000.000",
        "ITG2",
        "Regione Autonoma della Sardegna"
    ]
}
```

- [ ] **Step 2: Add fixture test module**

Create `backend/tests/test_ai_search_tender_factuality_fixture.py`:

```python
from __future__ import annotations

import json
from pathlib import Path

from app.rag.procedure_guardrails import FactStatus, build_fact_sheet


FIXTURE_PATH = Path(__file__).parent / "fixtures" / "sardegna_tender_factuality.json"
APP_ROOT = Path(__file__).parents[1] / "app"


def _fixture() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def test_sardegna_fixture_uses_general_scoped_fact_sheet_behavior() -> None:
    payload = _fixture()

    sheet = build_fact_sheet(payload["chunks"], query=payload["query"])

    assert sheet.status == FactStatus.VERIFIED
    assert sheet.cigs == tuple(payload["expected"]["cigs"])
    assert sheet.scoped_cigs == tuple(payload["expected"]["scoped_cigs"])
    assert "cig" not in sheet.conflicts
    for duration in payload["expected"]["durations"]:
        assert duration in sheet.durations
    for scoped_duration in payload["expected"]["scoped_durations"]:
        assert scoped_duration in sheet.scoped_durations
    for amount in payload["expected"]["amounts"]:
        assert amount in sheet.amounts


def test_sardegna_fixture_values_are_not_hardcoded_in_production_python() -> None:
    payload = _fixture()
    production_text = "\n".join(
        path.read_text(encoding="utf-8", errors="ignore")
        for path in APP_ROOT.rglob("*.py")
    )

    for forbidden in payload["forbidden_in_production_python"]:
        assert forbidden not in production_text
```

- [ ] **Step 3: Run fixture tests to verify they pass**

Run:

```bash
cd backend && pytest -q tests/test_ai_search_tender_factuality_fixture.py
```

Expected: PASS after Tasks 3 and 4.

- [ ] **Step 4: Commit Task 5**

Run:

```bash
git add backend/tests/fixtures/sardegna_tender_factuality.json backend/tests/test_ai_search_tender_factuality_fixture.py
git commit -m "add tender factuality benchmark fixture"
```

Expected: commit contains only the fixture and fixture test.

---

### Task 6: Full Verification

**Files:**
- No file edits.

- [ ] **Step 1: Run focused backend suite**

Run:

```bash
cd backend && pytest -q tests/test_internal_prompting_loaders.py tests/test_planningcoverage.py tests/test_rag_procedure_guardrails.py tests/test_rag_anonymizer_routing.py tests/test_ai_search_tender_factuality_fixture.py
```

Expected: PASS.

- [ ] **Step 2: Run Ruff on touched backend files**

Run:

```bash
cd backend && ruff check app/rag/procedure_guardrails.py app/rag/engine.py tests/test_rag_procedure_guardrails.py tests/test_planningcoverage.py tests/test_rag_anonymizer_routing.py tests/test_ai_search_tender_factuality_fixture.py
```

Expected: PASS.

- [ ] **Step 3: Inspect production Python for benchmark constants manually**

Run:

```bash
rg -n "B9C7A857AE|B9C7A86881|B9C7A87954|B9C7A88A27|175\\.000\\.000|210\\.000\\.000|ITG2|Regione Autonoma della Sardegna" backend/app
```

Expected: no output.

- [ ] **Step 4: Inspect final git diff**

Run:

```bash
git status --short
git diff --stat HEAD~5..HEAD
```

Expected: only the planned prompt, RAG, test, and fixture files are included in the new task commits. Pre-existing unrelated worktree modifications may still appear in `git status --short`; do not stage or revert them.

---

## Self-Review Checklist

- Spec coverage:
  - Prompt reconciliation is covered by Task 1.
  - Planning coverage expansion is covered by Task 2.
  - Scoped CIG extraction and conflict behavior are covered by Task 3.
  - Qualified durations are covered by Tasks 3 and 4.
  - Sardegna benchmark as non-production fixture is covered by Task 5.
  - Anti-hardcoding enforcement is covered by Task 5 and Task 6.
- Type consistency:
  - `FactSheet.scoped_cigs` and `FactSheet.scoped_durations` are introduced before tests use them for rendering.
  - `ScopedProtectedValue` stays internal to `procedure_guardrails.py`.
  - Existing raw fields `cigs` and `durations` remain the validation source for guardrail repair.
- Scope:
  - No production code contains Sardegna-specific values.
  - No retrieval architecture replacement is planned.
  - Existing guardrails remain active.

# report-label-ita.md — Italian UI labels in the frontend

**First scan**: 2026-12-14 · **Conversion completed**: 2026-12-15
**Scope**: `frontend/src/**` (*.tsx, *.ts) + `frontend/public/*.mmd`
**Method**: regex scan for accented characters (`à è é ì ò ù`) plus a distinctive Italian word list. 163 raw hits initially; curated and converted below.

---

## 1. Status after conversion (2026-12-15)

All UI strings from the original scan were translated to English, plus additional Italian strings the scan missed (e.g. "SLA e penali", "Sezione/Pagina/Tipo/Gara", "Nuovo Blocco", tone labels, table headers). Converted files:

- `pages/Settings.tsx` (~75 strings: infra admin, Copilot panel, anonymizer, policy, audit, gateway targets/form)
- `pages/Components.tsx` (~40: tone labels, services inventory, AI routing, privacy, credentials)
- `pages/PlanningCoverage.tsx` (slot labels, default query, "Stato")
- `pages/Search.tsx` (Copilot session message, metadata labels, scope modal, score titles)
- `pages/ForgotPassword.tsx`, `pages/Login.tsx`, `pages/Register.tsx` (auth pages)
- `pages/IngestionMonitor.tsx`, `pages/SystemMonitor.tsx`, `pages/DataExplorer.tsx`
- `pages/EnrichGraphfy.tsx` (table headers incl. "Ultimo JSON/Relazioni Neo4j/Azione"), `pages/TaskManager.tsx`, `pages/TenderIntelligence.tsx`, `pages/OnlyOfficeEditor.tsx`, `pages/ContentLibrary.tsx`
- `pages/searchSettings.ts` (full-document chip) + `pages/searchSettings.test.ts` + `pages/Search.test.ts` (assertions updated)
- Earlier passes (already English before this report): AI Search settings modal, Planning Coverage feature views, Tender Access, Observability KPI, Markov State Process (+ model/graph/mermaid template)

Number/date formatting pinned to `en-GB` where it was `it-IT`.

**Verification**: `npx vitest run` → 146 passed / 3 failed. The 3 failures (`searchSettingsSimulation.test.ts` preset ranking) are **pre-existing at HEAD** (simulation module and its test untouched in the working tree; `searchSettings.ts` diff is only the chip line) and unrelated to the conversion. `e2e/search.spec.ts` fails because `@playwright/test` is not installed in this environment (pre-existing).

---

## 2. Remaining Italian by design (do NOT translate)

| File | Why |
|---|---|
| `pages/searchAnswerSanitizer.ts` (regexes lines 11-35, char class line 76) | Sanitizes **Italian** instruction-injection lines and character ranges in AI answers. Italian is the data being matched, not UI text. |
| `pages/searchAnswerSanitizer.test.ts` | Fixtures for the sanitizer above (Italian sample answers). |

## 3. Test fixtures with Italian data (optional to rename — simulated backend data)

| File:Lines | Content |
|---|---|
| `pages/client.test.ts`:1466, 1473, 1573, 1599 | 'trova CIG della gara', 'Bozza migliorata.' |
| `pages/ProposalWriterPanel.test.tsx`:13, 17 | 'Architettura tecnica' |
| `features/observability/components/PortfolioTab.test.tsx`:33, 43, 59, 61 | 'Requisiti da coprire.', 'Copertura bassa' |
| `pages/Dashboard.test.tsx`:19, 41, 53 | 'documento.pdf' |
| `pages/Search.test.ts`:63 (fixture value only) | '6.10 Presa in carico' (sample section title) |
| `features/observability/.../searchResultReveal.test.ts`:53, 55 | 'Nuova fonte' |

## 4. Known scan limitations

- Strings without accents and outside the word list can be missed (e.g. "SLA e penali" was caught manually; "Procedure identification" now false-positives the word list).
- A visual pass per page is still recommended; the live Vite server on :3000 serves the converted sources directly (bind mount), so a browser refresh shows the English UI.
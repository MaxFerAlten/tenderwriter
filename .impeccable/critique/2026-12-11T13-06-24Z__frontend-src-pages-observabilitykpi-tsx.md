---
target: /observability-kpi
total_score: 18
max_score: 40
na_heuristics:
p0_count: 0
p1_count: 7
timestamp: 2026-12-11T13-06-24Z
slug: frontend-src-pages-observabilitykpi-tsx
---
Method: dual-agent (A: 8d6063ce-bbab-4e87-90c1-876c4f954ba3 · B: d9fbc880-6794-49df-b59b-771d995e2142)

La revisione A ha valutato il design dal sorgente; l'agente B non aveva accesso al detector o al browser. Il coordinatore ha quindi completato la scansione Impeccable e l'ispezione Playwright in una pagina separata, verificando i finding nel contesto. La pagina è stata osservata nello stato degradato, non con dati KPI live aggiornati.

# Revisione di `/observability-kpi`

## Sintesi esecutiva

La pagina espone una quantità ampia e utile di informazioni operative, ma le viste mescolano KPI sintetici, dati di portfolio, diagnostica e controlli di ricalcolo senza un orientamento costante alla decisione. L'incoerenza più importante è visibile già nell'Overview: le card riepilogative selezionano gli elementi per posizione anziché per codice KPI e assegnano ad A1 una scala `/24` che non corrisponde al dato. Inoltre, quando il motore KPI è indisponibile, il BFF restituisce un fallback HTTP 200 con zeri e flag di degrado; la UI non distingue questi zeri da dati reali.

La valutazione Nielsen è **18/40**. L'audit tecnico Impeccable è **9/20 (Poor)**: il principale rischio è l'integrità della rappresentazione, seguito dalla responsività, dall'accessibilità e dalla scarsa gestione visibile degli stati degradati. Il record reale esaminato è una gara di test, non un caso operativo rappresentativo; il servizio `tw-kpi-reason-engine` era unhealthy durante la verifica.

## Perimetro e mappa delle viste

| Area | Route / componenti | Dati e servizi |
|---|---|---|
| Portfolio | `/observability-kpi`; `ObservabilityKPI.tsx`, `useObservabilityPortfolio.ts`, `PortfolioStatsGrid.tsx`, `PortfolioSidebar.tsx` | Overview portfolio, bottleneck, portfolio intelligence e lista tender via API BFF/backend. Le quattro richieste sono caricate in parallelo. |
| Manageriale | `/observability-kpi/:tenderId/:section`; `ManagerialeView.tsx` | Sei tab: Overview, KPI Detail, Forecast, Compliance, Lifecycle e Operations. |
| Operativa | stessa pagina, modalità Operativa; `OperativaView.tsx` | Quattro tab locali: Workspace, Transitions, Lifecycle e Diagnostics. Lo stato della tab non è nello URL. |
| Amministrativa | stessa pagina, modalità Amministrativa; `AmministrativaView.tsx` | Dettaglio snapshot e KPI, analisi, forecast, raccomandazioni e informazioni di audit. |
| Workspace operativo | `/observability-kpi/:tenderId/operational-workspace`; `OperationalWorkspacePage` | Route admin dedicata alla scheda operativa. |
| Dashboard | `/` / `Dashboard.tsx` | Pipeline, stato delle gare, scadenze e win rate dal dominio tender; non legge gli stessi KPI del reason-engine. Questi indicatori non sono confrontabili direttamente con Q/A1. |
| Processo Markov | `/markov-state-process`; `MarkovStateProcess.tsx` | Stati, transizioni e forecast del modello; utile per la metodologia, ma non sostituisce le metriche della Dashboard. |

Il portfolio viene caricato da `useObservabilityPortfolio.ts`; la selezione di una gara avvia in `useObservabilityTenderDetail.ts` una `Promise.all` per snapshot, diagnostics, transitions, forecast, tender detail, workspace e ultimo job. Una singola richiesta che rigetta impedisce l'aggiornamento dell'intero dettaglio. Le route Observability sono riservate agli admin in `App.tsx`.

## Dati reali esaminati e limiti runtime

Le richieste della pagina al backend/BFF, inviate dal browser con la sessione autenticata, hanno restituito HTTP 200 ma payload di fallback `not_ready`, `degraded=true` e `All connection attempts failed`: portfolio con 0 gare/0 bottleneck/health unknown, snapshot e forecast vuoti. Una successiva richiesta manuale senza header di sessione ha ricevuto 401 e **non** è stata usata come fonte dati.

Per distinguere il fallback dai dati persistiti, è stata letta la base PostgreSQL con una transazione esplicitamente read-only. Il record #1 ha titolo di test; l'ultimo snapshot disponibile è del **2026-12-11 10:51:33 UTC**, fase S1, salute red. Nel DB risultano 1 gara, 1 rossa, 25 requisiti, 0 sezioni, 3 eventi, 1 transizione e 6 snapshot. I KPI memorizzati sono A1 **0**, A2 **0**, A3 **25**, A4 **60,4**, Q **22,6**; B1–B4 ed E sono null/unknown.

Q è aritmeticamente coerente con i pesi dichiarati (A1 30%, A2 15%, A3 30%, A4 25%): `0×0,30 + 0×0,15 + 25×0,30 + 60,4×0,25 = 22,6`. La salute red è coerente con i KPI qualitativi bassi e non è una contraddizione con il valore A4 amber. Le soglie sono specifiche per KPI; la UI non le spiega, perciò colori simili possono significare soglie diverse.

Il servizio `tw-kpi-reason-engine` risultava unhealthy e i log riportavano una terminazione mentre PostgreSQL era ancora in avvio. Il BFF maschera l'indisponibilità con fallback HTTP 200, quindi non è stato possibile verificare un forecast live. Una ricalcolazione locale, deterministica e in sola lettura dei dati persistiti ha restituito `heuristic_rule_v1`, fallback `markov_dataset_insufficient`, confidenza 0,79 e scenari 66,7% pausa/stop, 33,3% rilavorazione e 0% invio nei tempi. Questi sono risultati ricalcolati offline, non una risposta dell'engine in esecuzione. Il corpus ha una sola transizione e nessuna uscita da S1: non supporta una previsione Markov affidabile.

Il record di test ha `due_at=2222-02-22`, associato a circa 71.294,5 giorni di margine nel calcolo del forecast. Non va interpretato come una scadenza reale; il dato rende però evidente che la UI dovrebbe segnalare date non plausibili e distinguere i record di test dai casi attivi.

## Incoerenze e coerenza dei dati

| Gravità | Dove | Evidenza | Causa probabile | Correzione consigliata |
|---|---|---|---|---|
| P1 | Portfolio / `PortfolioStatsGrid.tsx` | L'interfaccia visualizza 0 gare e stato unknown mentre il DB read-only contiene una gara rossa. La risposta HTTP 200 ha `degraded=true` e `not_ready`. | `_query_or_fallback` in `backend/app/api/kpi_admin.py` fornisce fallback con shape valida; la UI non considera `degraded`, `status` o `notes` e tratta `overview?.total_tenders ?? 0` come dato. | Rendere il degrado visibile e persistente, distinguere “0” da “dato non disponibile”, mostrare l'ultimo snapshot noto con timestamp e offrire retry. |
| P1 | `OverviewTab.tsx` | La card “Qualitative Score” legge `qualitativeKpis[0]`, che per il record #1 è A1=0, non Q=22,6. “Operational Score” legge `operationalKpis[0]` (B1), non E; qui il valore è null. | Bind basato sull'ordine dell'array invece che sul codice KPI. | Selezionare esplicitamente Q ed E e mostrare la scala/lo stato unknown. |
| P1 | `OverviewTab.tsx` | “Compliance Status” mostra A1 arrotondato `/24` e la label “Documents verified”; A1 è uno score 0–100 e il mirror contiene 25 requisiti. | Un punteggio percentuale è presentato come conteggio di documenti con denominatore fisso. | Mostrare `A1 · 0/100` oppure calcolare requisiti coperti / requisiti totali da dati di copertura reali. |
| P1 | `OverviewTab.tsx`, `ForecastTab.tsx`, metadata KPI | Overview dichiara “Markov-based prediction”, ma il dato disponibile è `heuristic_rule_v1` con Markov inattivo per dati insufficienti. ForecastTab prende engine/path dai metadata dei diagnostics, non sempre dal forecast stesso. | Copy statica e fonti metadata non uniformi. | Dichiarare tipo, confidenza e fallback usando i metadata della stessa risposta forecast; mostrare “euristico” e “Markov non disponibile” quando appropriato. |
| P1 | `backend/app/api/kpi_admin.py`, snapshot/diagnostics BFF | L'API può restituire `status=not_ready` e payload KPI reali. Nel reason-engine `get_snapshot()` popola salute e KPI ma non sovrascrive il default `status="not_ready"` di `TenderSnapshotResponse`; la risposta diagnostics usa lo stesso default. | Campi di stato lasciati al valore predefinito anche sui payload persistiti. | Definire stati coerenti per “snapshot disponibile”, “degradato” e “non pronto”; non basare la UX solo sulla presenza dei KPI. |
| P1 | `OperativaView.tsx` → Diagnostics | Engine Status mostra verde “Idle” per ogni job non `running`, compresi queued, failed, degraded e assenza di job. | Condizione binaria sul solo `job_status === 'running'`. | Mappare tutti gli stati già previsti (`queued`, `running`, `succeeded`, `failed`, `degraded`, unknown) con testo, colore e azione di recupero coerenti. |
| P1 | `contract.py`, `analytics.py`, API/UI | Il contratto dichiara scala interna 0–100 ed esterna 1–10, ma `KpiScore.score` e `.value` sono serializzati entrambi con lo stesso valore 0–100; le viste mostrano numeri senza unità o scala. | Scala esterna dichiarata ma non applicata, mentre le card omettono l'unità. | Scegliere una scala esterna canonica, applicare una conversione solo nel serializer se prevista e mostrarne l'unità in ogni vista. |
| P2 | `PortfolioStatsGrid.tsx` | “Amber watchlist” mostra `Math.max(amberCount, watchlistCount)`, ma la watchlist include sia gare red sia amber. Con una rossa e zero amber può mostrare 1 sotto etichetta Amber. | Conteggio e label rappresentano insiemi diversi. | Separare “Amber” e “Watchlist” oppure definire un unico insieme e una label non ambigua. |
| P2 | `OverviewTab.tsx` → Diagnostics & Drivers | Findings ricevono Critical/Watch/Stable per posizione nell'array, non per severità del finding. | Mappatura visuale basata su `idx`. | Usare severità tipizzata dell'API; se manca, non inventare livelli e mostrare “Informazione”. |
| P2 | Timestamp e navigazione | Snapshot espone timestamp UTC, mentre la UI li formatta in ora locale senza indicare il fuso. Le tab operative sono solo stato locale, a differenza di quelle manageriali addressable nell'URL. | Conversione locale implicita e modelli di navigazione diversi. | Specificare il fuso o UTC e rendere le tab operative bookmarkable, oppure esplicitare che sono temporanee. |
| P2 | Dashboard e Observability | Dashboard mostra win rate e pipeline; Observability mostra KPI A1–E/Q. Non c'è un confronto diretto coerente perché sono definizioni distinte. | Domini e formule differenti, non necessariamente bug. | Collegare i pannelli con definizioni e link di approfondimento; non rinominare win rate come score qualitativo. |
| P2 | Record gara #1 | `due_at=2222-02-22` è un valore di test e produce una distanza temporale anomala. | Seed/fixture di test persistita nel database. | Marcare i record di test e validare date implausibili prima di calcolare forecast o margine. |

**Coerenza confermata:** Q=22,6 corrisponde ai pesi e ai valori osservati; salute red è spiegata dai punteggi bassi, non è un indicatore positivo incoerente. I pannelli di dettaglio che leggono il codice KPI mantengono i valori raw 0–100, ma la scala non è resa evidente. Non è stato possibile confrontare una risposta live del reason-engine con l'ultimo snapshot perché il servizio era unhealthy.

## UX critique

### Heuristic score (Nielsen, 0–4)

| # | Euristica | Score | Evidenza principale |
|---|---|---:|---|
| 1 | Visibilità dello stato | 2 | Il fallback HTTP 200 appare come portfolio vuoto; lo stato engine è ridotto a Idle/Processing. |
| 2 | Corrispondenza col mondo reale | 2 | Gergo come “shadow”, “semantic score”, “formula version”; A1 visualizzato come documenti `/24`. |
| 3 | Controllo e libertà | 3 | Refresh e selezione gara sono disponibili; il comportamento delle azioni operative è poco spiegato. |
| 4 | Coerenza e standard | 2 | Italiano/inglese misti, routing delle tab diverso tra modalità, scala KPI non mostrata. |
| 5 | Prevenzione errori | 1 | Nessun avviso per record di test/scadenza implausibile; azioni di ricalcolo e replay senza contesto sufficiente. |
| 6 | Riconoscimento anziché memoria | 2 | Portfolio e tender selezionato aiutano, ma l'utente deve conoscere sigle e provenienza dei KPI. |
| 7 | Flessibilità ed efficienza | 2 | Drill-down utile, ma troppe superfici e controlli per uso occasionale; tab operative non persistono. |
| 8 | Estetica minimalista | 2 | Card e sidebar competono; diagnostica, confidence, formula e provenance appaiono insieme. |
| 9 | Riconoscere, diagnosticare e recuperare dagli errori | 1 | Stato degraded e `not_ready` non diventano messaggi d'errore/recovery affidabili. |
| 10 | Aiuto e documentazione | 1 | Nelle viste non c'è spiegazione contestuale delle sigle, delle soglie o delle azioni. |
| **Totale** |  | **18/40** | **Debole: la gerarchia aiuta l'esplorazione, ma non dà una risposta affidabile sullo stato corrente.** |

### Audit tecnico Impeccable

| Dimensione | Score | Evidenza |
|---|---:|---|
| Accessibilità | 2/4 | Detector: contrasto misurato 3,6:1 per `#64748b` su `#171c2a`, testo funzionale di circa 10,4 px e salto gerarchico h1→h3. Il modal modalità e i tab custom richiedono verifica di dialog semantics, focus e keyboard states. |
| Performance | 3/4 | Fetch concorrenti e pannelli lazy-loaded; il polling dei job è limitato. Nessun problema prestazionale bloccante osservato nel codice esaminato. |
| Responsive | 1/4 | Layout di riepilogo usa griglie inline a 4 e 3 colonne senza breakpoints locali; rischio concreto di compressione su mobile. Lo screenshot mobile mostra contenuto molto denso e la sidebar riduce lo spazio utile. |
| Theming | 2/4 | Token condivisi presenti, ma numerosi colori e stili inline hard-coded rendono difficile mantenere tema e contrasto. |
| Integrità implementativa | 1/4 | Finding verificati: binding KPI per indice, denominatore errato, health driver per indice, fallback invisibile, stato engine binario e scala ambigua. |
| **Totale** | **9/20** | **Poor: diversi difetti ripetuti alterano il significato o lo stato percepito.** |

### Specificità e findings del detector

Il prodotto ha elementi distintivi coerenti con il dominio: portfolio → selezione gara → metriche di rischio, fasi, provenienza e operazioni. La struttura è però più simile a una console per specialisti che a una superficie guidata da domande; nomi inglesi e componenti molto densi rendono la UI intercambiabile con altri tool di analytics.

La scansione CLI Impeccable sul componente `PortfolioSidebar.tsx` ha restituito un warning verificato sul bordo-accento laterale (riga 94); qui il colore di stato è utile ma va applicato in modo più sobrio. La scansione visuale browser ha rilevato contrasto 3,6:1, testo di 10,4 px, gerarchia heading saltata, uso ripetuto di palette cyan/navy, gradient text e glow. Contrasto, testo piccolo e heading sono problemi effettivi; gradient sul wordmark, palette di prodotto e sidebar edge-flush sono in parte intenzionali e non vanno rimossi meccanicamente. Overlay visuale salvato come screenshot; il detector è stato iniettato nel browser di revisione, non è stata modificata la UI.

### Problemi UX prioritizzati

1. **[P1] La UI non distingue dati reali, fallback e indisponibilità.** Gli zeri sembrano risultati validi e lo stato engine non riflette queued/failed/degraded. L'admin può prendere decisioni su informazioni mancanti. **Fix:** banner di degrado a livello di dato, timestamp dell'ultimo snapshot, retry per sezione e stati job completi. **Comando:** `/impeccable harden`.
2. **[P1] Sintesi KPI semanticamente errata.** Overview mostra A1 al posto di Q, B1 al posto di E e presenta A1 come documenti su 24. Le card di primo livello sono quindi fuorvianti. **Fix:** modello di presentazione esplicito Q/E/A1 e unità/denominatori veri. **Comando:** `/impeccable clarify`.
3. **[P1] Il forecast promette Markov anche quando è euristico.** Rischia di far attribuire probabilità statistiche a un modello senza corpus sufficiente. **Fix:** mostrare metodo, fallback, confidenza e indisponibilità Markov accanto al risultato. **Comando:** `/impeccable clarify`.
4. **[P2] Troppe opzioni e densità persistente.** Modalità, selezione gara, sei tab manageriali, quattro tab operative, portfolio sidebar, card e diagnostica competono. Azioni costose (“Recompute KPI”, “Replay History”, “Resync Portfolio”) non spiegano ambito e conseguenze. **Fix:** una sintesi “stato → previsione → prossima azione”; dettagli progressivi e conferma/descrizione delle azioni. **Comando:** `/impeccable distill`.
5. **[P1] Leggibilità e responsive insufficienti.** Il piccolo testo, il contrasto insufficiente e le griglie a quattro colonne compromettono l'uso su schermi stretti e da tastiera/screen reader. **Fix:** contrasto AA, testo minimo leggibile, reflow a una colonna, tab accessibili e gerarchia heading sequenziale. **Comando:** `/impeccable adapt`.

### Persone e percorsi

- **Amministratore occasionale:** non conosce A1/Q, “shadow” o “semantic score”; il modal obbliga a scegliere fra tre modalità astratte prima di comprendere l'azione principale.
- **Responsabile gare:** vede bottleneck e hotspot ma non una sequenza chiara “cosa è successo → cosa è probabile → cosa fare ora”; il badge Markov statico può confondere.
- **Operatore:** un job fallito o degradato può apparire verde “Idle”; le azioni replay/recompute non chiariscono impatto e tempi.
- **Persona da tastiera o mobile:** tab custom senza ruoli espliciti in fonte e griglie dense rendono più difficile orientarsi; contrasto e testo piccolo aumentano lo sforzo.

## Proposta di riorganizzazione

1. **Header operativo:** gara selezionata, badge di salute motivato, fonte/aggiornamento e stato del motore. Se il backend è degradato, mantenere i dati come “ultimo snapshot disponibile”, mai trasformarli in zeri correnti.
2. **Prima risposta in tre blocchi:** “Dove si trova ora” (fase e Q/E con scala), “Cosa può succedere” (forecast con metodo, confidenza e limiti), “Cosa fare” (massimo 1–3 azioni ordinate).
3. **Portfolio senza duplicati:** conteggi separati Red/Amber/Watchlist, selezione gara e bottleneck con definizioni esplicite; rimuovere card duplicate o ambigue.
4. **Approfondimento progressivo:** tab “Riepilogo”, “KPI e requisiti”, “Forecast”, “Timeline”, “Operazioni”; una sezione tecnica espandibile contiene formule, soglie, confidence, provenance e versione.
5. **Modello e metodo:** transizioni/Markov e matrice disponibili come dettaglio, con stato chiaro “dati insufficienti” e senza copy Markov se il percorso eseguito è euristico.
6. **Accessibilità e responsive:** una colonna su mobile, tabelle trasformate in righe leggibili, target touch adeguati, heading h1→h2→h3, tab/dialog semantici, focus visibile e contrasto AA.

Questa riorganizzazione conserva tutti i contenuti e le azioni attuali, ma li sposta sotto una gerarchia dal risultato alla spiegazione. Mappatura: dati portfolio → header/sidebar; KPI → “Dove si trova ora” e dettaglio tecnico; forecast e next-best-action → “Cosa può succedere / Cosa fare”; compliance e requisiti → “KPI e requisiti”; transitions/lifecycle → “Timeline”; job queue e Diagnostics → “Operazioni”; formula, confidence, provenance, scala e Markov → dettaglio metodo espandibile.

## Evidenze visive

- `artifacts/observability-kpi-current-degraded.png` — contenuto della pagina nello stato di fallback, senza overlay.
- `artifacts/observability-kpi-review-desktop-overlay.png` — vista desktop con overlay detector.
- `artifacts/observability-kpi-review-mobile-overlay.png` — vista mobile con overlay detector.
- `artifacts/observability-kpi-login-gate.png` — primo accesso/modal modalità sopra la pagina in stato degraded; il nome storico del file è impreciso, non mostra una schermata di login.

## Metodologia e limiti

- Fonti: route e componenti frontend, client API/hooks, BFF `backend/app/api/kpi_admin.py`, formule e contratti in `kpi-reason-engine/app/`, pagina Dashboard e pagina Markov.
- I dati persistiti sono stati letti in sola lettura; nessun controllo di autenticazione è stato aggirato. Le risposte HTTP senza sessione (401) non sono state usate per dedurre dati utente.
- Runtime osservato: reason-engine unhealthy; il BFF restituiva fallback HTTP 200. La UI è stata osservata nello stato degraded. Il forecast 66,7/33,3/0 è un calcolo locale deterministico sui record persistiti, non output live del servizio.
- Il record #1 è dichiaratamente di test; i suoi punteggi e la due date anomala non costituiscono un campione rappresentativo delle gare in produzione.
- Nessun sorgente applicativo è stato modificato. La verifica di coerenza live del reason-engine e un test con account admin non sono stati completabili durante la finestra d'analisi.

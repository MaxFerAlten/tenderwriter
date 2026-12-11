---
target: MarkovStateProcess.tsx
total_score: 16
max_score: 40
na_heuristics:
p0_count: 0
p1_count: 2
timestamp: 2026-12-11T11-19-42Z
slug: frontend-src-pages-markovstateprocess-tsx
---
# Proposta UX — Stato della gara

**Metodo:** analisi diretta in un unico contesto del componente, delle API e del motore KPI, per mantenere il filo continuo dei dati.

## Sintesi

La pagina attuale è un pannello di ispezione per sviluppatori: presenta in inglese una fase `S1`, la salute, un evento grezzo e il conteggio transizioni; poi chiede di interpretare un grafo Mermaid a 14 stati, con due modalità e una legenda. Non risponde in modo immediato alle domande operative: *dove siamo, cosa è probabile, qual è la prossima decisione?*

Il prototipo sposta queste risposte sopra la piega e usa tre livelli:

1. **In breve:** fase attuale e significato, salute con spiegazione, previsione e sua provenienza, azione consigliata, pochi segnali KPI leggibili.
2. **Percorso e requisiti:** sequenza cronologica di snapshot e transizioni, driver con causa/confidenza/fonte, requisiti che spiegano la pressione sul percorso.
3. **Come funziona la previsione:** supporto e copertura del modello, definizione di tutti i 14 stati, matrice/transizioni ammesse, pesi campionari, assorbimento, backtest e fallback.

Il tono visivo mantiene il navy/blu di TenderWriter, ma riduce superfici decorative e gergo. La gerarchia usa testo e linee di separazione, non una griglia di card metriche. Il prototipo è un singolo HTML, senza dipendenze esterne; le schede, le sezioni di dettaglio e i collegamenti all’azione sono cliccabili e navigabili da tastiera.

## Critica UX

**Specificità:** il visuale eredita la palette navy/blu di TenderWriter, ma la gerarchia e i dati potrebbero appartenere a qualunque pannello di monitoraggio: niente traduce il modello nei compiti reali di una gara. Il prototipo conserva la palette e rende il percorso decisionale il centro della pagina.

- **[P1] La pagina non risponde al compito:** mostra telemetria di fase, ma non forecast né prossima azione. Non chiama gli endpoint disponibili per forecast e diagnostica; quindi mancano probabilità, fallback, KPI driver e raccomandazioni.
- **[P1] La teoria può essere letta male:** S11 Win e S12 Loss hanno lo stesso tono positivo nel grafo; inoltre S12 è incluso tra i target positivi per `submit_on_time`. Va distinta l’interfaccia dalla validazione semantica del modello.
- **[P2] Gergo non tradotto:** titolo, modalità, legenda, eventi e cause sono in inglese; il codice S0–S13 precede il significato operativo italiano.
- **[P2] Densità e ridondanza:** quattro metriche, portfolio da 320 px, grafo, riepilogo gara e sei driver hanno peso simile; fase/health/evento sono ripetuti.
- **[P2] Cronologia poco leggibile:** i codici evento e le cause lunghe sono in card separate, invece che ordinati come passaggi con data, origine e confidenza.
- **[P2] Aggiornamento ambiguo:** Refresh e Resync Portfolio sono vicini senza spiegare differenza e impatto; errore e successo non chiariscono quale fonte dati sia stata aggiornata.
- **[P2] Layout:** il selettore passa sopra il contenuto sotto 1280 px e il grafo resta molto largo sui viewport piccoli. Il prototipo usa una vista lineare, lasciando la mappa al dettaglio.

**Personas:** chi apre la pagina per la prima volta non sa cosa significhi S1 o `tender_document_ingested`; l’analista esperto vede tutte le 14 fasi ma deve cercare la fase corrente dentro un grafo fitto e non trova supporto campionario, forecast o fallback sulla pagina. L’operatore che deve decidere “partecipiamo?” non vede un’azione raccomandata.

**Questioni da risolvere nel disegno:** la salute rossa deve apparire come conseguenza dei requisiti scoperti, non come allarme isolato; le percentuali devono essere subordinate al motore e al campione; la mappa completa deve essere disponibile senza rubare il primo livello alla sintesi. La perdita S12 e il significato “on time” devono essere chiariti con il proprietario del modello.

**Controlli sul prototipo:** detector Impeccable senza finding; browser desktop 1280 px e mobile 390 px senza overflow orizzontale né errori console; testati tab con tastiera, disclosure dei dettagli e feedback del pulsante Aggiorna.

### Valutazione sintetica (0–4)

| Euristica | Punteggio | Problema principale |
|---|---:|---|
| Visibilità dello stato | 2 | Il codice della fase è visibile, ma stato operativo e forecast restano da interpretare. |
| Corrispondenza col mondo reale | 1 | Lessico inglese e nomi evento interni. |
| Controllo e libertà | 2 | Due azioni di aggiornamento, ma scope e conseguenze poco chiari. |
| Coerenza | 2 | Stato, grafo e driver hanno etichette/modalità diverse e non tradotte. |
| Prevenzione degli errori | 2 | Il selettore funziona, ma manca una chiara distinzione fra telemetria e previsione. |
| Riconoscimento anziché memoria | 1 | La persona deve ricordare il significato di S0–S13 e degli eventi. |
| Flessibilità ed efficienza | 2 | Ricerca portfolio e due modalità, ma nessun percorso rapido verso la decisione. |
| Minimalismo estetico | 1 | Grafico e card multiple hanno peso simile; dettagli tecnici anticipati. |
| Recupero dagli errori | 2 | Messaggio generico e nessuna diagnostica/azione contestuale. |
| Aiuto e documentazione | 1 | Nessuna spiegazione visibile del modello, delle probabilità o dei limiti. |
| **Totale** | **16/40** | **La pagina informa, ma non orienta la decisione.** |

## Dati reali usati nel prototipo

Letti localmente dall’API KPI interna per `external_tender_id=1` il giorno 11 dicembre 2026; il browser della pagina utente reindirizza a `/login`, quindi non ho acquisito uno screenshot della pagina Markov. La ricostruzione “prima” è basata sul componente React e sul grafo Mermaid.

- Fase corrente **S1**, salute **red**, snapshot `2026-12-11T10:51:33Z`. Il mirror indica 25 requisiti, 0 sezioni e 3 eventi.
- Una transizione esplicita: **S0 → S1**, `tender_document_ingested`, 9 dicembre 2026, confidenza 0,9, fonte osservata; documento `Capitolato tecnico_signed.pdf`.
- Sei snapshot storici: **4 dicembre** in S0 (2 snapshot), **9 dicembre** durante il passaggio S0→S1 (3 snapshot) e **11 dicembre** in S1 (1 snapshot). Le righe ravvicinate sono conservate, non contate come transizioni nuove.
- Indicatori: A1 0,0/100; A2 0,0; A3 25,0; A4 60,4; Q 22,6. Le scale B1–B4 ed E sono sconosciute/non calcolate.
- Forecast: `heuristic_rule_v1`, segnale `predicted`, fallback `markov_dataset_insufficient`; scenari pausa/stop 66,7%, rilavorazione 33,3%, invio nei tempi 0%; confidenza engine 79%. L’etichetta “79%” è confidenza del forecast e **non** la probabilità dell’esito.
- Base Markov: 1 transizione nel corpus di 1 gara, 0 uscite da S1, copertura 9%, 0 campioni di backtest; Markov inattivo. Il forecast presentato è quindi euristico, non Markov calibrato.
- Prima azione API: escalation della decisione di sostenibilità; poi chiudere i gap di copertura e consolidare la conformità. Sei requisiti sono visibili subito; gli altri 19 restano consultabili nell’espansione della scheda “Percorso e requisiti”.
- Anomalia da non trasformare in copy operativa: diagnostica KPI riporta deadline in **71.294,5 giorni** mentre i driver del forecast dicono che resta buffer sufficiente. Il prototipo segnala il valore come da convalidare, non afferma che la gara abbia davvero quel margine.

**Nota di integrità:** la pagina in produzione attuale non richiede forecast/diagnostica; il prototipo li mostra perché gli endpoint sono già disponibili (`getTenderForecast`, `getTenderDiagnostics`). Nell’implementazione dovranno essere caricati con stati di errore/assenza indipendenti, non presunti dal solo snapshot. Le cause e i testi dei requisiti sono contenuti reali dell’API, non esempi inventati.

## Modello Markov e spiegazione in UI

Il motore usa le fasi canoniche S0–S13 e sequenze di snapshot per gara; snapshot ripetuti nella stessa fase sono compressi. Le transizioni osservate/inferite/ricostruite ricevono rispettivamente peso 1,00 / 0,75 / 0,55. Una riga della matrice normalizza i conteggi pesati delle uscite da uno stato. S11, S12 e S13 sono stati assorbenti. La probabilità di raggiungere gli insiemi bersaglio si risolve iterativamente sulla matrice; la previsione aggiusta la distribuzione con driver KPI e scadenza.

Il forecast Markov richiede almeno 6 transizioni complessive, almeno 2 uscite dalla fase corrente e una riga disponibile. In caso contrario viene usato `heuristic_rule_v1`; la UI deve mostrare motore attivo, tipo segnale, motivazione del fallback, supporto, copertura e backtest.

**Punto teorico da chiarire prima del rilascio:** nel codice `MARKOV_POSITIVE_STATES` include S12 (gara persa) insieme a S9, S10 e S11. `submit_on_time` viene risolto come hitting probability verso quell’insieme: “persa” non equivale letteralmente a “invio nei tempi”. Il prototipo segnala questa incongruenza invece di correggere silenziosamente la semantica matematica.

## Mappatura completa: pagina attuale → nuova UI

| Elemento attuale | Dove resta | Trattamento |
|---|---|---|
| Titolo “Markov State Process” e sottotitolo inglese | Header “Stato della gara” | Italiano orientato al compito; il modello resta nei dettagli. |
| Pulsante Refresh | Header / In breve | Ricarica snapshot, transizioni, forecast e diagnostica. Mantiene stato e timestamp; per ora il prototipo simula il feedback. |
| Resync Portfolio | Azione secondaria fuori dal percorso primario | Conservare, ma spostare nel controllo portfolio/amministrativo e spiegare che sincronizza il mirror, non solo aggiorna la vista. |
| Errori e `actionNotice` | Stato di pagina vicino all’header o alla sezione che fallisce | Errori per endpoint distinti; feedback sync con esito `n/t` e recovery. |
| Elenco portfolio, selezione gara, status e fase pill | Selettore portfolio non invasivo; nome gara nel header | Restano selezione e accesso a tutte le gare; non occupa la colonna di lettura. |
| Snapshot: fase corrente, salute, ultimo evento e numero transizioni | Blocco iniziale “Stato attuale” e segnali | Mantiene codice/fase, health, timestamp e conteggio; traduce valori e spiega perché. |
| Descrizione `graphVisualMode` analytical/presentation | Scheda “Come funziona la previsione” → mappa completa | Entrambe le modalità restano per l’analista; default semplificato evidenzia il percorso reale. |
| Legenda current/visited/latest/absorbing | Mappa completa, descrizione inline | Mantiene stati correnti/visitati/transizione recente/assorbenti, distinguendo win, loss e stop. |
| Grafo Mermaid canonico di 14 stati | Mappa e matrice nel livello Modello | Nessuno stato o arco viene rimosso; la mappa larga è progressiva invece che prima risposta. |
| Card “Current tender” (titolo, cliente, status, snapshot time, summary) | Header, stato corrente e fonte timestamp | Evita la ripetizione, conserva tutti i campi e il riepilogo della transizione. |
| Recent transition drivers: ultimi 6, evento, from/to, data, causa | Scheda Cronologia e dettagli transizione | Conserva ordinamento, timestamp, causa, confidenza, fonte ed eventuale entity ID; testo evento tradotto con codice tecnico espandibile. |
| `requirement_items`, cronologia snapshot, diagnostica e forecast già nelle API | Percorso/requisiti, In breve, Modello | Espone i dati oggi nascosti; no campi rimossi. |
| Versioni, engine, source mix, supporti, coverage, projected path e backtest | Scheda Modello | Conserva ogni campo tecnico sotto dettagli; espone i limiti importanti anche nella sintesi. |

## Struttura da implementare (proposta)

1. **Dati:** estendere `useMarkovTenderDetail` affinché carichi snapshot, transizioni, forecast e diagnostics per lo stesso tender ID; indipendenza degli stati di caricamento/errore, cancellazione/race-protection e refresh coerenti.
2. **Default:** header gara + fase/health/significato + prossima decisione; tre scenari e confidenza con badge motore/fallback; azione API principale e driver KPI.
3. **Percorso:** timeline sintetica con aggregazione visiva degli snapshot ripetuti (senza perderli), transizione espandibile e lista requisiti/driver con filtri.
4. **Metodo:** mappa canonica interattiva, definizioni S0–S13, transizioni e trigger, formula, pesi delle fonti, condizioni minime, copertura, backtest, driver e versioni. Richiederebbe esporre dal servizio una matrice effettiva con conteggi pesati/supporto; oggi l’API pubblica solo metadata e path.
5. **Verifica modello:** decidere la semantica di S12 in `MARKOV_POSITIVE_STATES`/“submit_on_time” e la precisione della parola “on time” (la catena Markov è per stati, non un modello esplicito di durata) prima di fissare la copy.
6. **Accessibilità/responsive:** tab con tastiera, focus evidente, testo contrastato, colori distinti ma non esclusivi, cronologia in colonna singola su mobile e matrice in scroll orizzontale.

## File consegnati

- `artifacts/markov-state-process-prototype.html` — prototipo autonomo e cliccabile.
- `artifacts/markov-state-process-proposal.md` — analisi, mappatura completa, modello e piano.
- `artifacts/markov-state-process-prototype-desktop.png` e `artifacts/markov-state-process-prototype-mobile.png` — screenshot del prototipo, non della pagina originale.
- `require.md` — breve nota sul lavoro svolto e sul limite di screenshot.

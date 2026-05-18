# Profilo Tender-Instance OSCAT/SCT Toscana (IT)

Payload lessicale e regex per il profilo `oscat_sct_toscana`. Lo scheletro
strutturale (profile_id, kind, enabled_by_default, etichette canoniche
OSCAT/SCT e il loro ordine) resta definito nel codice
(`procedure_profiles.py`); qui si esternalizza solo il payload di stringhe.

I corpi delle sezioni — tranne `Critical Coverage Queries` — sono identici
tra `it/` ed `en/` (cambia solo questa prosa di intestazione): anchor e
pattern matchano testo di gara italiano indipendentemente dalla lingua UI.
Solo `Critical Coverage Queries` ha corpo diverso per lingua.

## Procedure Anchors OSCAT

- gitlab
- sonar
- nexus
- vulnerability assessment
- dpa
- gpa
- gva
- sme
- mam
- sts
- devsecops
- oscat

## Procedure Anchors SCT

- cctt
- rtpc
- presa in carico
- fase transitoria
- qualificazione acn
- tix
- via san piero a quaracchi
- sistema cloud toscana
- sistema cloud toscano
- sct

## Contamination Markers

- sct[-\s]*tix
- tix[-\s]*sct
- cctt
- estar
- impianti\s+industriali
- sistema\s+cloud\s+toscana
- determin[ae]\s+acn
- acn\s+n\.?\s*\d+
- csirt\s+regional[ei]?
- sanit[aà]\s+digitale
- missione\s+1
- pnrr

## Identity Markers

- gitlab
- sonar
- nexus
- devsecops
- continuous\s+integration
- continuous\s+delivery
- continuous\s+deployment
- ci\s*/\s*cd
- vulnerability\s+assessment
- analisi\s+(?:statica\s+|del\s+)?(?:codice\s+sorgente|codice)
- pipeline\s+(?:ci|cd|di\s+rilascio)

## Address Patterns

- via\s+san\s+piero\s+a\s+quaracchi\s+\d+

## Critical Coverage Queries

- OSCAT CIG identificativo procedura
- OSCAT durata accordo quadro fase transitoria regime
- OSCAT importo base gara valore stimato opzioni
- OSCAT luogo sede svolgimento servizio
- OSCAT integrazione SCT CCTT RTPC CMDBuild
- OSCAT GitLab Sonar Nexus Vulnerability Assessment
- qualificazione ACN CCTT RTPC fase transitoria gara
- CCTT monitoraggio governance servizi cloud Toscana
- CO-LO-KW colocation energia impianti industriali SLA

## Graph Query Terms

- acn
- oscat
- sct

## Activation Anchors

- oscat
- sct
- cctt
- rtpc
- sistema cloud toscana
- sistema cloud toscano

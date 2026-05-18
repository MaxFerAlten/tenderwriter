# OSCAT/SCT Toscana Tender-Instance Profile (EN)

Lexical and regex payload for the `oscat_sct_toscana` profile. The structural
skeleton (profile_id, kind, enabled_by_default, the canonical OSCAT/SCT
labels and their order) stays defined in code (`procedure_profiles.py`); only
the string payload is externalized here.

Section bodies — except `Critical Coverage Queries` — are identical between
`it/` and `en/` (only this header prose differs): anchors and patterns match
Italian tender text regardless of the UI language. Only `Critical Coverage
Queries` has a per-language body.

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

- OSCAT CIG procedure identifier
- OSCAT duration framework agreement transition phase
- OSCAT amount tender base estimated value options
- OSCAT location place of service
- OSCAT integration SCT CCTT RTPC CMDBuild
- OSCAT GitLab Sonar Nexus Vulnerability Assessment
- ACN qualification CCTT RTPC transition phase tender
- CCTT monitoring governance cloud services
- CO-LO-KW colocation energy industrial plants SLA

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

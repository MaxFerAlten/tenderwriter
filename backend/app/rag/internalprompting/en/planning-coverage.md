# Planning Coverage Messages (EN)

Slot labels, notes, error templates, and coverage slot definitions.

## Messages

slot_label_identification: Identification
slot_label_cig_lots: CIG and lots
slot_label_amounts: Amounts and ceilings
slot_label_duration: Duration
slot_label_deadlines: Deadlines
slot_label_platform: Platform and access
slot_label_scoring: Scores and criteria
slot_label_certifications: Certifications
slot_label_sla_penalties: SLA and penalties
slot_label_documents: Documents and constraints

tender_query_terms: gara|appalto|procedura|disciplinare|capitolato|lotto|lotti|cig|rup|offerta|stazione appaltante

note_disabled: Planning coverage disabled by configuration.
note_not_tender: Query not classified as tender; coverage not executed.
note_activated_tender: Coverage planner activated on tender-like query.
note_activated_always: Coverage planner activated by always_on configuration.
note_no_slot_activated: No specific slot activated.

error_sparse_retrieval: Sparse retrieval failed for slot {slot}: {error}
error_dense_retrieval: Dense retrieval failed for slot {slot}: {error}
error_graph_retrieval: Graph retrieval failed for slot {slot}: {error}

slot_identification_trigger: determina|determinazione|rup|stazione appaltante|procedura
slot_identification_queries: "determinazione" "rep." "prot." "indice" "indetta"|"responsabile unico del progetto" "RUP" "ing." "dott."|"stazione appaltante" "procedura" "numero gara"
slot_identification_evidence: determinazione|responsabile unico|rup|stazione appaltante|indetta|rep.|prot.

slot_cig_lots_trigger: cig|lotto|lotti|simog
slot_cig_lots_queries: "CIG" "lot 1" "lot 2" "lot 3" "lot 4"|"CIG code" "lot" "tender"|"SIMOG" "CIG" "lots"|"CIG per lot" "lot object" "lot table"
slot_cig_lots_evidence: cig|lot|lots|simog|lot object|cig per lot|lot table

slot_amounts_trigger: amount|tender base|base amount|value|euro|charges|ceiling|estimated global value|vat excluded
slot_amounts_queries: tender base|base amount|VAT excluded|amount|€|ceiling|estimated global value|framework agreement|fifth obligation|20%|security charges|euro
slot_amounts_evidence: tender base|base amount|vat excluded|amount|euro|€|ceiling|estimated global value|charges|fifth obligation

slot_duration_trigger: duration|months|days|extension|renewal|start date|signing|framework agreement|implementation contracts
slot_duration_queries: "duration" "framework agreement" "months" "extension"|"implementation contracts" "duration" "months"|"renewal" "start date" "\d+ months" "\d+ days"
slot_duration_evidence: duration|framework agreement|implementation contracts|months from signing|days|extension|renewal|start date|\d+ months|\d+ days

slot_deadlines_trigger: scadenza|termine|presentazione|offerte|ore|deadline
slot_deadlines_queries: "termine" "presentazione" "offerte" "ore"|"scadenza" "presentazione offerte" "data"
slot_deadlines_evidence: termine|presentazione|offerte|ore|scadenza|deadline

slot_platform_trigger: e-procurement platform|portal|authentication|spid|cie|cns|eidas|url|execution place|nuts
slot_platform_queries: "e-procurement platform" "portal" "URL" "authentication"|"SPID" "CIE" "CNS" "eIDAS" "authentication"|"portal" "e-procurement platform" "tender"|"execution place" "NUTS" "location"
slot_platform_evidence: e-procurement platform|portal|url|authentication|spid|cie|cns|eidas|execution place|nuts|location

slot_scoring_trigger: score|technical bid|economic bid|criterion|award criterion|evaluation|quality/price|most economically advantageous
slot_scoring_queries: "award criterion" "most economically advantageous" "tender"|"score" "technical bid" "economic bid" "evaluation criteria"|"technical score" "economic score" "quality/price"
slot_scoring_evidence: award criterion|most economically advantageous|score|technical bid|economic bid|evaluation criteria|technical score|economic score|quality/price

slot_certifications_trigger: certification|certifications|iso|uni|qualification|attestation
slot_certifications_queries: "certification" "certifications" "ISO" "UNI"|"qualification" "attestation" "mandatory requirement"
slot_certifications_evidence: certification|certifications|iso|uni|qualification|attestation|mandatory requirement

slot_sla_penalties_trigger: sla|penalty|penalties|service level|availability|guarantee|traceability
slot_sla_penalties_queries: "penalty" "%" "service level" "SLA" "availability"|"penalties" "guarantee" "traceability" "service levels" "termination"
slot_sla_penalties_evidence: sla|penalty|penalties|guarantee|traceability|service level|availability|termination

slot_documents_trigger: passoe|avcpass|dgue|guarantee|bond|documents|constraint|subcontracting|data processing|termination
slot_documents_queries: "PASSOE" "AVCpass" "DGUE" "guarantee" "bond"|"max" "lots" "awardable" "participate" "constraint"|"administrative documents" "disciplinare" "attachments"|"subcontracting" "data processing" "termination"
slot_documents_evidence: passoe|avcpass|dgue|guarantee|bond|constraint|attachments|subcontracting|data processing|termination

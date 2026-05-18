from app.rag.internal_prompting import load_keyword_group
from app.rag.procedure_profiles import build_profile_from_asset, get_profile

_A = "profiles/oscat-sct-toscana"

GOLDEN_OSCAT = (
    "gitlab", "sonar", "nexus", "vulnerability assessment", "dpa", "gpa",
    "gva", "sme", "mam", "sts", "devsecops", "oscat",
)
GOLDEN_SCT = (
    "cctt", "rtpc", "presa in carico", "fase transitoria",
    "qualificazione acn", "tix", "via san piero a quaracchi",
    "sistema cloud toscana", "sistema cloud toscano", "sct",
)
GOLDEN_CONTAM = (
    r"sct[-\s]*tix", r"tix[-\s]*sct", r"cctt", r"estar",
    r"impianti\s+industriali", r"sistema\s+cloud\s+toscana",
    r"determin[ae]\s+acn", r"acn\s+n\.?\s*\d+", r"csirt\s+regional[ei]?",
    r"sanit[aà]\s+digitale",
    r"missione\s+1", r"pnrr",
)
GOLDEN_IDENT = (
    r"gitlab", r"sonar", r"nexus", r"devsecops",
    r"continuous\s+integration",
    r"continuous\s+delivery",
    r"continuous\s+deployment",
    r"ci\s*/\s*cd",
    r"vulnerability\s+assessment",
    r"analisi\s+(?:statica\s+|del\s+)?(?:codice\s+sorgente|codice)",
    r"pipeline\s+(?:ci|cd|di\s+rilascio)",
)
GOLDEN_ADDR = (r"via\s+san\s+piero\s+a\s+quaracchi\s+\d+",)
GOLDEN_CCQ_IT = (
    "OSCAT CIG identificativo procedura",
    "OSCAT durata accordo quadro fase transitoria regime",
    "OSCAT importo base gara valore stimato opzioni",
    "OSCAT luogo sede svolgimento servizio",
    "OSCAT integrazione SCT CCTT RTPC CMDBuild",
    "OSCAT GitLab Sonar Nexus Vulnerability Assessment",
    "qualificazione ACN CCTT RTPC fase transitoria gara",
    "CCTT monitoraggio governance servizi cloud Toscana",
    "CO-LO-KW colocation energia impianti industriali SLA",
)
GOLDEN_CCQ_EN = (
    "OSCAT CIG procedure identifier",
    "OSCAT duration framework agreement transition phase",
    "OSCAT amount tender base estimated value options",
    "OSCAT location place of service",
    "OSCAT integration SCT CCTT RTPC CMDBuild",
    "OSCAT GitLab Sonar Nexus Vulnerability Assessment",
    "ACN qualification CCTT RTPC transition phase tender",
    "CCTT monitoring governance cloud services",
    "CO-LO-KW colocation energy industrial plants SLA",
)
GOLDEN_GRAPH = ("acn", "oscat", "sct")
GOLDEN_ACT = (
    "oscat", "sct", "cctt", "rtpc",
    "sistema cloud toscana", "sistema cloud toscano",
)


def test_built_profile_byte_equals_golden():
    p = build_profile_from_asset("oscat_sct_toscana")
    assert p.profile_id == "oscat_sct_toscana"
    assert p.kind == "tender_instance"
    assert p.enabled_by_default is False
    assert tuple(p.procedure_anchors.keys()) == ("OSCAT", "SCT")
    assert p.procedure_anchors["OSCAT"] == GOLDEN_OSCAT
    assert p.procedure_anchors["SCT"] == GOLDEN_SCT
    assert p.contamination_markers == GOLDEN_CONTAM
    assert p.identity_markers == GOLDEN_IDENT
    assert p.address_patterns == GOLDEN_ADDR
    assert p.critical_coverage_queries_it == GOLDEN_CCQ_IT
    assert p.critical_coverage_queries_en == GOLDEN_CCQ_EN
    assert p.graph_query_terms == GOLDEN_GRAPH
    assert p.activation_anchors == GOLDEN_ACT


def test_registry_uses_built_profile():
    reg = get_profile("oscat_sct_toscana")
    assert reg is not None
    assert reg.contamination_markers == GOLDEN_CONTAM
    assert reg.critical_coverage_queries_en == GOLDEN_CCQ_EN


def test_non_bilingual_groups_identical_it_en():
    for grp in (
        "Procedure Anchors OSCAT", "Procedure Anchors SCT",
        "Contamination Markers", "Identity Markers", "Address Patterns",
        "Graph Query Terms", "Activation Anchors",
    ):
        assert load_keyword_group(_A, grp, language="it") == \
            load_keyword_group(_A, grp, language="en")


def test_critical_coverage_differs_it_en():
    assert load_keyword_group(_A, "Critical Coverage Queries", language="it") \
        != load_keyword_group(_A, "Critical Coverage Queries", language="en")

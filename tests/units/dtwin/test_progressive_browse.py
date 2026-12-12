"""Exercise bounded graph reads on a real relational fixture."""

import json
import re
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

from back.core.errors import ConflictError
from back.core.graphdb import RDF_TYPE, RDFS_LABEL

BASE = "https://example.org/"


class Store:
    def __init__(self, flavor):
        self.flavor = flavor
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.create_function("REGEXP_REPLACE", 3, lambda v, p, r: re.sub(p, r, v))
        self.db.create_function("unhex", 1, bytes.fromhex)
        self.db.create_function("decode", 2, bytes.decode)
        self.db.execute("CREATE TABLE graph(subject TEXT, predicate TEXT, object TEXT)")
        self.queries = []

    def adjacency_ready(self, table):
        return False

    def sql_flavor(self):
        return self.flavor

    def sql_table_reference(self, table):
        return table

    def execute_query(self, sql):
        self.queries.append(sql)
        return [dict(row) for row in self.db.execute(sql)]


@pytest.fixture(params=["spark", "postgres"])
def browse(request):
    from back.objects.digitaltwin.explorer import GraphBrowse

    store = Store(request.param)
    ontology = {
        "base_uri": BASE,
        "classes": [
            {"name": n, "uri": BASE + n} for n in ["Study", "Site", "Patient", "Empty"]
        ],
        "properties": [
            {
                "name": "at",
                "label": "Takes place at",
                "domain": "Study",
                "range": "Site",
            },
            {"name": "status", "label": "Study status", "type": "DatatypeProperty"},
        ],
    }
    domain = SimpleNamespace(
        ontology=ontology,
        domain_folder="trials",
        current_version="1",
        last_build="today",
    )
    rows = [
        ("A", RDF_TYPE, BASE + "Study"),
        ("A", RDF_TYPE, BASE + "Study"),
        ("A", BASE + "at", "Z"),
        ("Z", BASE + "hosts", "A"),
        ("A", BASE + "at", "Z"),
        ("A", RDFS_LABEL, "A's 100%"),
        ("A", BASE + "status", "Open"),
        ("A", BASE + "internal_index", "42"),
        ("A", BASE + "at", BASE + "untyped-site"),
        ("Z", RDF_TYPE, BASE + "Site"),
        ("Z", RDFS_LABEL, "Center"),
        ("Z", RDF_TYPE, BASE + "Study"),
        ("Z", BASE + "sees", "P000"),
    ]
    for i in range(65):
        key = f"P{i:03}"
        rows.extend(
            [(key, RDF_TYPE, BASE + "Patient"), (key, BASE + "participates", "A")]
        )
    store.db.executemany("INSERT INTO graph VALUES (?,?,?)", rows)
    return GraphBrowse(domain, store, "graph"), store


def test_navigation_keeps_explorer_as_default():
    menu = json.loads(Path("src/front/config/menu_config.json").read_text())
    kg = next(m for m in menu["menus"] if m["id"] == "digitaltwin")
    group = next(g for g in kg["groups"] if g["id"] == "digitaltwin-data")
    assert [(i["id"], i["default"]) for i in group["items"][:2]] == [
        ("sigmagraph", True),
        ("browse", False),
    ]
    assert 'id="browse-section"' in Path("src/front/templates/dtwin.html").read_text()


def test_types_picker_and_scope(browse):
    service, store = browse
    service.classes[BASE + "Site"]["emoji"] = "🌐"
    catalog = service.catalog()
    types = {t["label"]: t for t in catalog["types"]}
    assert types["Site"]["emoji"] == "🌐"
    assert types["Study"]["emoji"] == ""
    assert len({t["color"] for t in types.values()}) == len(types)
    assert {t["label"]: t["count"] for t in catalog["types"]} == {
        "Study": 2,
        "Site": 1,
        "Patient": 65,
        "Empty": 0,
    }
    assert catalog["edges"][0]["label"] == "Takes place at"
    assert len(store.queries) == 1
    assert [
        r["id"] for r in service.instances(BASE + "Study", "A's 100%", "")["items"]
    ] == ["A"]
    if store.flavor == "spark":
        assert "decode(unhex(" in store.queries[-1]
        assert "a''s" not in store.queries[-1]
    assert not service.instances(BASE + "Site", "A's 100%", "")["items"]
    assert not service.instances(BASE + "Site", "%", "")["items"]
    page = service.instances(BASE + "Patient", "", "")
    assert len(page["items"]) == 25 and page["next"] == "P024"
    assert (
        service.instances(BASE + "Patient", "", page["next"])["items"][0]["id"]
        == "P025"
    )
    with pytest.raises(ConflictError):
        service.check_revision("old")


def test_search_handles_escaped_characters_and_unicode(browse):
    service, store = browse
    key = BASE + "Study/Étude's_05\\A"
    store.db.execute(
        "INSERT INTO graph VALUES (?,?,?)", (key, RDF_TYPE, BASE + "Study")
    )
    store.db.execute(
        "INSERT INTO graph VALUES (?,?,?)", (key, RDFS_LABEL, "étude's_05\\a")
    )
    result = service.instances(BASE + "Study", "étude's_05\\a", "")
    assert [item["id"] for item in result["items"]] == [key]
    assert service.hop(key) == {"groups": []}


def test_one_hop_counts_pages_and_hidden_neighbours(browse):
    service, store = browse
    groups = {g["type"]: g for g in service.hop("A")["groups"]}
    assert groups[BASE + "Patient"]["count"] == 65
    assert groups[BASE + "Patient"]["items"] == []
    site = groups[BASE + "Site"]["items"]
    assert len(site) == 1 and site[0]["id"] == "Z"
    assert {e["direction"] for e in site[0]["edges"]} == {"in", "out"}
    assert service.missing(["A", "Z"]) == {"A": 65, "Z": 1}
    assert service.missing(["A", "Z", "P000"]) == {"A": 64}
    page = service.members("A", BASE + "Patient", "")
    assert len(page["items"]) == 25
    assert page["items"][0]["edges"][0]["direction"] == "in"
    assert (
        service.members("A", BASE + "Patient", page["next"])["items"][0]["id"] == "P025"
    )
    assert service.attributes("A")["fields"] == [
        {"label": "Study status", "value": "Open"}
    ]
    assert all("LIMIT" in q for q in store.queries)


def test_mapped_attribute_names_resolve_to_business_labels(browse):
    from back.objects.digitaltwin.explorer import GraphBrowse

    _, store = browse
    domain = SimpleNamespace(
        ontology={
            "base_uri": BASE,
            "classes": [
                {
                    "name": "Study",
                    "dataProperties": [
                        {
                            "name": "Study phase",
                            "label": "Clinical phase",
                            "uri": "urn:phase",
                        }
                    ],
                }
            ],
        },
        domain_folder="trials",
        current_version="1",
        last_build="today",
    )
    store.db.execute(
        "INSERT INTO graph VALUES (?,?,?)", ("A", BASE + "Study_phase", "III")
    )
    result = GraphBrowse(domain, store, "graph").attributes("A")
    assert result["fields"] == [{"label": "Clinical phase", "value": "III"}]


def test_asserted_read_never_uses_union_adjacency(browse):
    from back.core.graphdb import BrowseQueries

    service, store = browse
    store.db.executescript("""
        CREATE VIEW graph_sync AS SELECT * FROM graph WHERE subject <> 'Z' AND object <> 'Z';
        CREATE VIEW graph_data AS SELECT * FROM graph_sync;
        CREATE VIEW adj_out AS SELECT subject AS src, predicate, object AS dst FROM graph;
        CREATE VIEW adj_in AS SELECT * FROM adj_out;
    """)
    store.adjacency_ready = lambda table: True
    store.adjacency_table_ids = lambda table: ("adj_out", "adj_in")
    assert service.missing(["A"]) == {"A": 66}
    assert "adj_out" in store.queries[-1] and "adj_in" in store.queries[-1]
    for table in ("graph_sync", "graph_data"):
        reads = BrowseQueries(store, table, [BASE + "Patient", BASE + "Site"])
        assert reads.missing(["A"]) == [{"origin": "A", "total": 65}]
        assert "adj_" not in store.queries[-1]


def test_registry_only_projects_allowed_bridges_and_preserves_edit_session():
    from back.objects.digitaltwin.explorer import GraphBrowse
    from back.objects.session import DomainSession

    active = DomainSession({})
    active.domain_folder = "trials"
    active.info["name"] = "Clinical Trial"
    active.ontology["classes"] = [
        {
            "name": "Study",
            "bridges": [
                {"target_domain": "other", "label": "Uses"},
                {"target_domain": "secret", "label": "Hidden"},
            ],
        }
    ]
    data = {
        "info": {
            "name": "Supply Chain",
            "status": "PUBLISHED",
            "graph_backend": "databricks",
        },
        "versions": {"3": {"ontology": {"classes": [{"name": "Supply"}]}}},
    }
    registry = SimpleNamespace(
        load_published_domain_data_cached=lambda name: (True, data, "3", "")
    )
    overview = GraphBrowse.overview(active, registry, ["trials", "other"])
    assert overview["edges"] == [{"from": "trials", "to": "other", "label": "Uses"}]
    assert overview["current"] == "trials"
    assert overview["domains"][1] == {
        "id": "other",
        "label": "Supply Chain",
        "graph_backend": "databricks",
    }
    target = GraphBrowse.published(active, registry, "other")
    assert target.get_classes()[0]["name"] == "Supply"
    assert (target.domain_folder, target.current_version) == ("other", "3")
    assert (
        active.domain_folder == "trials" and active.get_classes()[0]["name"] == "Study"
    )


@pytest.mark.parametrize("role, email", [("user", ""), ("", "user@example.com")])
async def test_unresolved_identity_only_sees_loaded_domain(monkeypatch, role, email):
    from api.routers.internal import browse as routes

    monkeypatch.setattr(routes, "is_databricks_app", lambda: True)
    domain = SimpleNamespace(
        uc_domain_folder="trials", info={"name": "Clinical Trial"}, ontology={}
    )
    monkeypatch.setattr(routes, "get_domain", lambda mgr: domain)
    state = SimpleNamespace(user_role=role, user_email=email, user_domain_role="viewer")
    session = SimpleNamespace(request=SimpleNamespace(state=state, headers={}))
    result = await routes.browse_domains(session, None)
    assert result["domains"] == [
        {"id": "trials", "label": "Clinical Trial", "graph_backend": "lakebase"}
    ]


def test_denied_target_fails_before_registry_or_graph_reads(monkeypatch):
    from api.routers.internal import browse as routes
    from back.core.errors import AuthorizationError

    monkeypatch.setattr(routes, "is_databricks_app", lambda: True)
    monkeypatch.setattr(routes, "resolve_roles", lambda *args: ("app_user", "none"))
    with pytest.raises(AuthorizationError):
        routes._target_domain(
            "other", SimpleNamespace(uc_domain_folder="trials"), None, None
        )


def test_request_limits_are_enforced():
    from pydantic import ValidationError

    from api.routers.internal.browse import BrowseRequest

    with pytest.raises(ValidationError):
        BrowseRequest(domain="test", action="missing", visible=["A"] * 251)
    with pytest.raises(ValidationError):
        BrowseRequest(domain="../invalid", action="catalog")
    with pytest.raises(ValidationError):
        BrowseRequest(domain="test", action="update")


async def test_internal_endpoint_pins_queries_to_scope(browse, monkeypatch):
    from api.routers.internal import browse as routes

    service, store = browse
    domain = SimpleNamespace(
        domain_folder="trials",
        uc_domain_folder="trials",
        ontology={"classes": list(service.classes.values())},
        current_version="1",
        last_build="today",
    )
    session = SimpleNamespace(request=SimpleNamespace())
    monkeypatch.setattr(routes, "get_domain", lambda mgr: domain)
    monkeypatch.setattr(routes.TwinGraphAccess, "require_graph_store", lambda *_: store)
    monkeypatch.setattr(
        routes.TwinGraphAccess,
        "graph_query_table",
        lambda *args, include_inferred: "graph" if include_inferred else "graph_sync",
    )

    # SQLite's test connection belongs to the creating thread.
    async def inline(fn):
        return fn()

    monkeypatch.setattr(routes, "run_blocking", inline)
    catalog = await routes.browse_graph(
        routes.BrowseRequest(domain="trials", action="catalog"), session, None
    )
    result = await routes.browse_graph(
        routes.BrowseRequest(
            domain="trials", action="hop", source="A", revision=catalog["revision"]
        ),
        session,
        None,
    )
    assert len(result["groups"]) == 3
    with pytest.raises(ConflictError):
        await routes.browse_graph(
            routes.BrowseRequest(
                domain="trials",
                action="hop",
                source="A",
                revision=catalog["revision"],
                inferred=False,
            ),
            session,
            None,
        )

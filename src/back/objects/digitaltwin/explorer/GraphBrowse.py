"""Progressive browsing of an ontology and its materialized business graph."""

from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
from urllib.parse import unquote

from back.core.errors import ConflictError, NotFoundError, ValidationError
from back.core.graphdb import BrowseQueries
from back.core.graphdb.GraphDBFactory import normalize_graph_backend
from back.core.graphdb.SearchCachePolicy import SearchCachePolicy
from back.core.helpers import extract_local_name
from back.core.helpers.UIBranding import derive_type_colors
from back.objects.session import DomainSession, get_empty_domain
from shared.config.constants import DEFAULT_BASE_URI


class GraphBrowse:
    """Translate scoped graph reads into business labels and reversible one-hop groups."""

    def __init__(self, domain, store, table: str) -> None:
        ontology = domain.ontology
        self.base = (ontology.get("base_uri") or DEFAULT_BASE_URI).rstrip("/#") + "/"
        self.classes = {
            self._uri(c): c
            for c in ontology.get("classes", [])
            if c.get("uri") or c.get("name")
        }
        self.properties = {}
        self.attributes_by_uri = {}
        self.edges = []
        self._index_properties(ontology.get("properties", []))
        SearchCachePolicy.apply_search_cache_to_store(store, domain, None)
        self.queries = BrowseQueries(store, table, list(self.classes))
        scope = (
            domain.domain_folder,
            domain.current_version,
            domain.last_build,
            getattr(domain, "last_update", ""),
            table,
            tuple(self.classes),
        )
        self.revision = sha256(repr(scope).encode()).hexdigest()

    @staticmethod
    def published(current, registry, folder: str) -> DomainSession:
        """Open another published version without mutating the session or acquiring an edit lock."""
        ok, data, version, _ = registry.load_published_domain_data_cached(folder)
        if not ok:
            raise NotFoundError("This domain has no available published version.")
        state = get_empty_domain()
        state["settings"] = deepcopy(current.data["settings"])
        target = DomainSession({DomainSession.SESSION_KEY: state})
        target.import_from_file(deepcopy(data), version=version)
        target.domain_folder = folder
        target.current_version = str(version)
        return target

    @staticmethod
    def overview(current, registry, folders: list[str]) -> dict:
        """Project only accessible domain names and declared bridges, without reading triples."""
        active = current.uc_domain_folder
        nodes = []
        links = set()
        for folder in dict.fromkeys([active, *folders]):
            if folder == active:
                info, ontology = current.info, current.ontology
            else:
                ok, data, version, _ = registry.load_published_domain_data_cached(
                    folder
                )
                if not ok:
                    continue
                info = data.get("info", {})
                section = data.get("versions", {}).get(str(version), data)
                ontology = section.get("ontology", {})
            nodes.append(
                {
                    "id": folder,
                    "label": info.get("name") or folder.replace("_", " "),
                    "graph_backend": normalize_graph_backend(info.get("graph_backend")),
                }
            )
            for cls in ontology.get("classes", []):
                for bridge in cls.get("bridges") or []:
                    dest = bridge.get("target_domain") or bridge.get("target_project")
                    if dest and dest != folder:
                        links.add((folder, dest, bridge.get("label") or "Related"))
        visible = {n["id"] for n in nodes}
        edges = [
            {"from": a, "to": b, "label": label}
            for a, b, label in sorted(links)
            if b in visible
        ]
        return {"current": active, "domains": nodes, "edges": edges}

    def _uri(self, item: dict) -> str:
        value = item.get("uri") or item.get("name") or item.get("localName", "")
        return value if ":" in value else self.base + value

    @staticmethod
    def _label(item: dict, uri: str) -> str:
        return (
            item.get("label")
            or item.get("name")
            or item.get("localName")
            or extract_local_name(uri)
        )

    def _index_attribute(self, attr: dict) -> None:
        name = attr.get("name") or attr.get("localName")
        if not name and not attr.get("uri"):
            return
        uri = self._uri(attr)
        label = self._label(attr, uri)
        self.attributes_by_uri[uri] = label
        # TwinMapping materializes mapped attributes under the domain base.
        if name:
            self.attributes_by_uri[self.base + name.replace(" ", "_")] = label

    def _index_properties(self, properties: list[dict]) -> None:
        aliases = {}
        for uri, cls in self.classes.items():
            for key in (uri, cls.get("name"), cls.get("label"), cls.get("id")):
                if key:
                    aliases[key] = uri
            for attr in cls.get("dataProperties") or []:
                if isinstance(attr, dict):
                    self._index_attribute(attr)
        for prop in properties:
            if prop.get("type") == "DatatypeProperty":
                self._index_attribute(prop)
                continue
            uri = self._uri(prop)
            label = self._label(prop, uri)
            self.properties[uri] = label
            sources = prop.get("domain") or prop.get("source")
            targets = prop.get("range") or prop.get("target")
            for source in sources if isinstance(sources, list) else [sources]:
                for target in targets if isinstance(targets, list) else [targets]:
                    if (
                        isinstance(source, str)
                        and isinstance(target, str)
                        and source in aliases
                        and target in aliases
                    ):
                        self.edges.append(
                            {
                                "from": aliases[source],
                                "to": aliases[target],
                                "label": label,
                            }
                        )

    def check_revision(self, revision: str) -> None:
        """Reject pages from a different domain, build, version or inference scope."""
        if revision != self.revision:
            raise ConflictError(
                "The graph has changed. Reopen the domain to refresh it."
            )

    def catalog(self) -> dict:
        """Include ontology types with no instances and preserve business relationships."""
        counts = {r["type_uri"]: int(r["total"]) for r in self.queries.counts()}
        neighbors: dict[str, set[str]] = {uri: set() for uri in self.classes}
        for edge in self.edges:
            source, target = edge["from"], edge["to"]
            neighbors[source].add(target)
            neighbors[target].add(source)
        colors = derive_type_colors(neighbors)
        types = [
            {
                "id": uri,
                "label": self._label(c, uri),
                "name": c.get("name", ""),
                "emoji": c.get("emoji") or "",
                "color": colors[uri],
                "count": counts.get(uri, 0),
            }
            for uri, c in self.classes.items()
        ]
        return {"types": types, "edges": self.edges, "revision": self.revision}

    @staticmethod
    def _record(row: dict, type_uri: str) -> dict:
        uri = row["uri"]
        key = unquote(extract_local_name(uri).rsplit("/", 1)[-1])
        label = row.get("label")
        return {
            "id": uri,
            "type": type_uri,
            "label": label if label and label != uri else key,
            "key": key,
            "edges": [],
        }

    def _validate_type(self, type_uri: str) -> None:
        if type_uri not in self.classes:
            raise ValidationError("Choose an entity type in this domain.")

    def instances(self, type_uri: str, search: str, after: str) -> dict:
        """Browse candidates within exactly one class."""
        self._validate_type(type_uri)
        rows = self.queries.instances(type_uri, search.strip(), after)
        items = [self._record(row, type_uri) for row in rows[: self.queries.PAGE]]
        return {
            "items": items,
            "next": items[-1]["id"] if len(rows) > len(items) else "",
        }

    def _groups(self, rows: list[dict]) -> list[dict]:
        groups = {}
        for row in rows:
            kind = row["type_uri"]
            group = groups.setdefault(
                kind,
                {"type": kind, "count": int(row["total"]), "items": {}, "edges": []},
            )
            predicate = row["predicate"]
            edge = {
                "predicate": predicate,
                "direction": row["direction"],
                "label": self.properties.get(predicate)
                or extract_local_name(predicate),
            }
            if row["uri"] is None:
                group["edges"].append(edge)
            else:
                record = group["items"].setdefault(row["uri"], self._record(row, kind))
                record["edges"].append(edge)
        return [{**g, "items": list(g["items"].values())} for g in groups.values()]

    def hop(self, source: str) -> dict:
        """Return direct small sets and collapsed large sets, grouped by target type."""
        return {"groups": self._groups(self.queries.hop(source))}

    def members(self, source: str, type_uri: str, after: str) -> dict:
        """Page through one direct relationship group by canonical subject."""
        self._validate_type(type_uri)
        groups = self._groups(self.queries.members(source, type_uri, after))
        items = groups[0]["items"] if groups else []
        return {"items": items, "next": items[-1]["id"] if items else ""}

    def missing(self, visible: list[str]) -> dict[str, int]:
        """Count absent related entities against the whole visible projection."""
        return {r["origin"]: int(r["total"]) for r in self.queries.missing(visible)}

    def attributes(self, source: str) -> dict:
        """Expose read-only business values; omit structural RDF identifiers."""
        rows = self.queries.attributes(source, list(self.attributes_by_uri))
        fields = [
            {
                "label": self.attributes_by_uri[r["predicate"]],
                "value": r["object"],
            }
            for r in rows[:100]
        ]
        return {"fields": fields, "truncated": len(rows) > 100}

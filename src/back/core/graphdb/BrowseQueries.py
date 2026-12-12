"""Bounded graph reads shared by Lakebase Postgres and Lakehouse SQL."""

from __future__ import annotations

from back.core.errors import ValidationError
from back.core.graphdb.constants import RDF_TYPE, RDFS_LABEL
from back.core.graphdb.entity_search import is_asserted_only_relation
from back.core.helpers import LIKE_ESCAPE, sql_like_escape, sql_literal


class BrowseQueries:
    """Read typed business entities and their immediate neighbours in SQL."""

    PAGE = 25
    SMALL = 10
    MAX_NODES = 250
    MAX_EDGES = 5000

    def __init__(self, store, table: str, types: list[str]) -> None:
        self.store = store
        self.flavor = store.sql_flavor()
        if self.flavor not in ("postgres", "spark"):
            raise ValidationError("Browse requires a Lakebase or Lakehouse graph.")
        self.table = table
        self.graph = store.sql_table_reference(table)
        self.types = self._values(types)

    def _quote(self, value: str) -> str:
        # Spark concatenates adjacent quoted literals ('A''s' becomes 'As').
        # Preserve apostrophes and backslashes regardless of parser settings.
        if self.flavor == "spark" and ("'" in value or "\\" in value):
            return f"decode(unhex('{value.encode('utf-8').hex()}'), 'UTF-8')"
        return sql_literal(value, self.flavor)

    def _values(self, values: list[str]) -> str:
        return ", ".join(self._quote(v) for v in values) or "NULL"

    def _read(self, sql: str, limit: int) -> list[dict]:
        rows = self.store.execute_query(f"{sql} LIMIT {limit + 1}") or []
        if len(rows) > limit:
            raise ValidationError(
                "Too many relationships to display. Choose a smaller branch."
            )
        return rows

    def counts(self) -> list[dict]:
        """Count every declared type membership, including multi-typed subjects."""
        return self._read(
            f"""
            SELECT object AS type_uri, COUNT(DISTINCT subject) AS total
            FROM {self.graph}
            WHERE predicate = '{RDF_TYPE}' AND object IN ({self.types})
            GROUP BY object
        """,
            self.MAX_EDGES,
        )

    def instances(self, type_uri: str, search: str, after: str) -> list[dict]:
        """Read one ordered candidate page and probe for a next page."""
        pattern = self._quote("%" + sql_like_escape(search.lower()) + "%")
        match = ""
        if search:
            match = f"""AND (LOWER(REGEXP_REPLACE(t.subject, '.*[/#]', '')) LIKE {pattern} {LIKE_ESCAPE}
                           OR LOWER(l.object) LIKE {pattern} {LIKE_ESCAPE})"""
        return self.store.execute_query(f"""
            SELECT t.subject AS uri, MIN(l.object) AS label
            FROM {self.graph} t
            LEFT JOIN {self.graph} l ON l.subject = t.subject AND l.predicate = '{RDFS_LABEL}'
            WHERE t.predicate = '{RDF_TYPE}' AND t.object = {self._quote(type_uri)}
              AND t.subject > {self._quote(after)} {match}
            GROUP BY t.subject ORDER BY t.subject LIMIT {self.PAGE + 1}
        """) or []

    def _links(self, sources: list[str]) -> str:
        # The adjacency snapshot includes inferences. Asserted reads must
        # always use the scoped SPO relation. Retain all rdf:type memberships.
        ids = self._values(sources)
        outgoing = incoming = self.graph
        src, dst = "subject", "object"
        if not is_asserted_only_relation(self.table) and self.store.adjacency_ready(
            self.table
        ):
            out_table, in_table = self.store.adjacency_table_ids(self.table)
            outgoing = self.store.sql_table_reference(out_table)
            incoming = self.store.sql_table_reference(in_table)
            src, dst = "src", "dst"
        return f"""
            links AS (
                SELECT {src} AS origin, {dst} AS uri, predicate, 'out' AS direction
                FROM {outgoing} WHERE {src} IN ({ids})
                UNION ALL
                SELECT {dst} AS origin, {src} AS uri, predicate, 'in' AS direction
                FROM {incoming} WHERE {dst} IN ({ids})
            ), neighbours AS (
                SELECT DISTINCT b.origin, b.uri, b.predicate, b.direction, t.object AS type_uri
                FROM links b JOIN {self.graph} t ON t.subject = b.uri
                WHERE t.predicate = '{RDF_TYPE}' AND t.object IN ({self.types})
                  AND b.predicate NOT IN ('{RDF_TYPE}', '{RDFS_LABEL}')
                  AND b.origin <> b.uri
            )
        """

    def missing(self, visible: list[str]) -> list[dict]:
        """Return one count per source, excluding all currently visible records."""
        if not visible:
            return []
        if len(visible) > self.MAX_NODES:
            raise ValidationError("Too many visible entities.")
        return self._read(
            f"""
            WITH {self._links(visible)}
            SELECT origin, COUNT(DISTINCT uri) AS total
            FROM neighbours WHERE uri NOT IN ({self._values(visible)})
            GROUP BY origin
        """,
            len(visible),
        )

    def hop(self, source: str) -> list[dict]:
        """Collapse large sets before joining labels or sending data to Python."""
        return self._labelled(
            source,
            f"""
            totals AS (
                SELECT type_uri, COUNT(DISTINCT uri) AS total
                FROM neighbours GROUP BY type_uri
            ), shown AS (
                SELECT DISTINCT n.type_uri, n.direction, n.predicate, t.total,
                    CASE WHEN t.total <= {self.SMALL} THEN n.uri END AS uri
                FROM neighbours n JOIN totals t ON n.type_uri = t.type_uri
            )
        """,
        )

    def members(self, source: str, type_uri: str, after: str) -> list[dict]:
        """Limit distinct members before retrieving all predicates for each one."""
        type_value = self._quote(type_uri)
        return self._labelled(
            source,
            f"""
            candidates AS (
                SELECT DISTINCT uri FROM neighbours
                WHERE type_uri = {type_value} AND uri > {self._quote(after)}
                ORDER BY uri LIMIT {self.PAGE}
            ), shown AS (
                SELECT n.type_uri, n.direction, n.predicate, 0 AS total, n.uri
                FROM neighbours n JOIN candidates c ON n.uri = c.uri
                WHERE n.type_uri = {type_value}
            )
        """,
        )

    def _labelled(self, source: str, selection: str) -> list[dict]:
        return self._read(
            f"""
            WITH {self._links([source])}, {selection}
            SELECT s.type_uri, s.uri, s.direction, s.predicate, s.total, MIN(l.object) AS label
            FROM shown s LEFT JOIN {self.graph} l
              ON l.subject = s.uri AND l.predicate = '{RDFS_LABEL}'
            GROUP BY s.type_uri, s.uri, s.direction, s.predicate, s.total
            ORDER BY s.type_uri, s.uri, s.direction, s.predicate
        """,
            self.MAX_EDGES,
        )

    def attributes(self, source: str, predicates: list[str]) -> list[dict]:
        """Read only ontology-declared literal fields when an entity is selected."""
        if not predicates:
            return []
        return self.store.execute_query(f"""
            SELECT DISTINCT p.predicate, p.object
            FROM {self.graph} p
            WHERE p.subject = {self._quote(source)}
              AND p.predicate IN ({self._values(predicates)})
              AND p.predicate NOT IN ('{RDF_TYPE}', '{RDFS_LABEL}')
            ORDER BY p.predicate, p.object LIMIT 101
        """) or []

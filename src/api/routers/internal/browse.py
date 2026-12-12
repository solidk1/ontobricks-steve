"""Read-only business graph operations for the Knowledge Graph workspace."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from api.routers.internal._graph_access import assert_domain_graph_read
from api.routers.internal._helpers import map_route_errors, resolve_roles
from api.routers.internal._permissions import filter_visible_domains
from back.core.databricks import is_databricks_app
from back.core.errors import AuthorizationError, ValidationError
from back.core.helpers import run_blocking
from back.core.logging import get_logger
from back.objects.digitaltwin import TwinGraphAccess
from back.objects.digitaltwin.explorer import GraphBrowse
from back.objects.domain import Domain
from back.objects.registry import ROLE_ADMIN, ROLE_VIEWER, RegistryCfg, role_level
from back.objects.session import SessionManager, get_domain, get_session_manager
from shared.config.settings import Settings, get_settings

router = APIRouter(prefix="/dtwin/browse", tags=["Query"])
logger = get_logger(__name__)
_Uri = Annotated[str, Field(min_length=1, max_length=4096)]


class BrowseRequest(BaseModel):
    """Bound the IDs and filters sent to the read-only endpoint."""

    action: Literal["catalog", "instances", "hop", "members", "missing", "attributes"]
    domain: str = Field(min_length=1, max_length=255, pattern=r"^[\w.-]+$")
    inferred: bool = True
    revision: str = Field(default="", max_length=64)
    source: str = Field(default="", max_length=4096)
    type: str = Field(default="", max_length=4096)
    search: str = Field(default="", max_length=256)
    after: str = Field(default="", max_length=4096)
    visible: list[_Uri] = Field(default_factory=list, max_length=250)


@router.get("/domains")
async def browse_domains(
    session_mgr: SessionManager = Depends(get_session_manager),
    settings: Settings = Depends(get_settings),
):
    """List business domains with accessible bridge endpoints only."""
    request = session_mgr.request
    assert_domain_graph_read(request)
    current = get_domain(session_mgr)

    def overview():
        # The registry helper permits unidentified local callers. In an app,
        # keep the already authorized domain when team lookup is unavailable.
        if is_databricks_app():
            role = getattr(request.state, "user_role", "")
            email = getattr(request.state, "user_email", "") or request.headers.get(
                "x-forwarded-email", ""
            )
            if role != ROLE_ADMIN and (not role or not email.strip()):
                return GraphBrowse.overview(current, None, [])
        if not RegistryCfg.from_domain(current, settings).is_configured:
            return GraphBrowse.overview(current, None, [])
        registry = Domain(current, settings).build_registry_service()
        names = Domain.list_domains_result(registry)["domains"]
        visible = filter_visible_domains(request, session_mgr, settings, names)
        return GraphBrowse.overview(current, registry, visible)

    with map_route_errors("Could not load business domains.", logger):
        return await run_blocking(overview)


def _target_domain(folder, current, request, settings):
    if folder == current.uc_domain_folder:
        return current
    if is_databricks_app():
        app_role, domain_role = resolve_roles(request, folder, settings)
        if app_role != ROLE_ADMIN and role_level(domain_role) < role_level(ROLE_VIEWER):
            raise AuthorizationError("You cannot read this domain.")
    registry = Domain(current, settings).build_registry_service()
    if folder not in Domain.list_domains_result(registry)["domains"]:
        raise ValidationError("Choose a registered business domain.")
    return GraphBrowse.published(current, registry, folder)


@router.post("")
async def browse_graph(
    body: BrowseRequest,
    session_mgr: SessionManager = Depends(get_session_manager),
    settings: Settings = Depends(get_settings),
):
    """Read the selected domain without switching the editing session."""
    request = session_mgr.request
    assert_domain_graph_read(request)
    current = get_domain(session_mgr)

    def read():
        domain = _target_domain(body.domain, current, request, settings)
        store = TwinGraphAccess.require_graph_store(domain, settings)
        table = TwinGraphAccess.graph_query_table(
            domain, settings, store, include_inferred=body.inferred
        )
        browse = GraphBrowse(domain, store, table)
        if body.action == "catalog":
            return browse.catalog()
        browse.check_revision(body.revision)
        if body.action == "instances":
            return browse.instances(body.type, body.search, body.after)
        if body.action == "missing":
            return {"missing": browse.missing(body.visible)}
        if not body.source:
            raise ValidationError("Choose a business entity.")
        if body.action == "members":
            return browse.members(body.source, body.type, body.after)
        if body.action == "attributes":
            return browse.attributes(body.source)
        return browse.hop(body.source)

    with map_route_errors(
        "Could not read the graph. Check the build and retry.", logger
    ):
        return await run_blocking(read)

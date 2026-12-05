"""Component catalog and lifecycle HTTP API."""

from typing import Annotated, Any, Literal, cast

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pydantic import ConfigDict, Field

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.common.errors import DomainError
from batteryland.container import Container
from batteryland.experiments.components.service import ComponentService

router = APIRouter(prefix="/api/v1", tags=["components"])


class Component(RequestModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    id: str
    provider_commit: str
    scope: str
    type: str
    source_hash: str | None
    origin: str
    state: str
    referenced_by: int
    resource_ref: str | None
    parameter_schema: dict[str, Any] | None = Field(alias="schema")


class ComponentUpload(RequestModel):
    activation: str
    sha256: str
    components: list[Component]


class ComponentSource(RequestModel):
    scope: str
    type: str
    origin: str
    state: str
    file_name: str
    source: str
    source_hash: str


class ComponentState(RequestModel):
    model_config = ConfigDict(extra="forbid")
    state: Literal["enabled", "disabled"]


def service(request: Request) -> ComponentService:
    return cast(Container, request.app.state.container).components


def _content(request: Request, file: UploadFile) -> bytes:
    limit = cast(Container, request.app.state.container).settings.component_limit
    content = file.file.read(limit + 1)
    if len(content) > limit:
        raise DomainError("invalid_input", "Component upload exceeds the configured size limit")
    return content


@router.get("/components", response_model=Envelope[list[Component]])
def components(
    components: Annotated[ComponentService, Depends(service)], scope: str | None = None
) -> dict[str, Any]:
    return {"data": components.catalog(scope)}


@router.post("/components/uploads", status_code=201, response_model=Envelope[ComponentUpload])
def upload_component(
    request: Request,
    scope: Annotated[str, Form()],
    file: Annotated[UploadFile, File()],
    components: Annotated[ComponentService, Depends(service)],
) -> dict[str, Any]:
    content = _content(request, file)
    return {"data": components.upload(scope, file.filename or "", content)}


@router.get("/components/{scope}/{type}/schema", response_model=Envelope[dict[str, Any]])
def schema(
    scope: str, type: str, components: Annotated[ComponentService, Depends(service)]
) -> dict[str, Any]:
    return {"data": components.schema(scope, type)}


@router.get("/components/{scope}/{type}/source", response_model=Envelope[ComponentSource])
def source(
    scope: str, type: str, components: Annotated[ComponentService, Depends(service)]
) -> dict[str, Any]:
    return {"data": components.source(scope, type)}


@router.patch("/components/{scope}/{type}", response_model=Envelope[Component])
def set_state(
    scope: str,
    type: str,
    body: ComponentState,
    components: Annotated[ComponentService, Depends(service)],
) -> dict[str, Any]:
    return {"data": components.set_state(scope, type, body.state)}


@router.delete("/components/{scope}/{type}", response_model=Envelope[Component])
def delete(
    scope: str, type: str, components: Annotated[ComponentService, Depends(service)]
) -> dict[str, Any]:
    return {"data": components.delete(scope, type)}


@router.post("/components/{scope}/{type}/restore", response_model=Envelope[Component])
def restore(
    scope: str, type: str, components: Annotated[ComponentService, Depends(service)]
) -> dict[str, Any]:
    return {"data": components.restore(scope, type)}


@router.put("/components/{scope}/{type}", response_model=Envelope[Component])
def update(
    request: Request,
    scope: str,
    type: str,
    file: Annotated[UploadFile, File()],
    components: Annotated[ComponentService, Depends(service)],
) -> dict[str, Any]:
    content = _content(request, file)
    return {"data": components.update(scope, type, file.filename or "", content)}

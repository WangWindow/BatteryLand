"""Component catalog and lifecycle HTTP API."""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Form, UploadFile
from pydantic import ConfigDict, Field

from batteryland.api.deps import get_components, get_settings
from batteryland.api.schemas import Envelope, RequestModel
from batteryland.common.errors import DomainError
from batteryland.config import Settings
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


def _content(settings: Settings, file: UploadFile) -> bytes:
    limit = settings.component_limit
    content = file.file.read(limit + 1)
    if len(content) > limit:
        raise DomainError("invalid_input", "Component upload exceeds the configured size limit")
    return content


@router.get("/components", response_model=Envelope[list[Component]])
def components(
    components: Annotated[ComponentService, Depends(get_components)], scope: str | None = None
) -> dict[str, Any]:
    return {"data": components.catalog(scope)}


@router.post("/components/uploads", status_code=201, response_model=Envelope[ComponentUpload])
def upload_component(
    scope: Annotated[str, Form()],
    file: Annotated[UploadFile, File()],
    components: Annotated[ComponentService, Depends(get_components)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    content = _content(settings, file)
    return {"data": components.upload(scope, file.filename or "", content)}


# The response is a JSON Schema document, so its open shape stays a plain mapping.
@router.get("/components/{scope}/{type}/schema", response_model=Envelope[dict[str, Any]])
def schema(
    scope: str, type: str, components: Annotated[ComponentService, Depends(get_components)]
) -> dict[str, Any]:
    return {"data": components.schema(scope, type)}


@router.get("/components/{scope}/{type}/source", response_model=Envelope[ComponentSource])
def source(
    scope: str, type: str, components: Annotated[ComponentService, Depends(get_components)]
) -> dict[str, Any]:
    return {"data": components.source(scope, type)}


@router.patch("/components/{scope}/{type}", response_model=Envelope[Component])
def set_state(
    scope: str,
    type: str,
    body: ComponentState,
    components: Annotated[ComponentService, Depends(get_components)],
) -> dict[str, Any]:
    return {"data": components.set_state(scope, type, body.state)}


@router.delete("/components/{scope}/{type}", response_model=Envelope[Component])
def delete(
    scope: str, type: str, components: Annotated[ComponentService, Depends(get_components)]
) -> dict[str, Any]:
    return {"data": components.delete(scope, type)}


@router.post("/components/{scope}/{type}/restore", response_model=Envelope[Component])
def restore(
    scope: str, type: str, components: Annotated[ComponentService, Depends(get_components)]
) -> dict[str, Any]:
    return {"data": components.restore(scope, type)}


@router.put("/components/{scope}/{type}", response_model=Envelope[Component])
def update(
    scope: str,
    type: str,
    file: Annotated[UploadFile, File()],
    components: Annotated[ComponentService, Depends(get_components)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    content = _content(settings, file)
    return {"data": components.update(scope, type, file.filename or "", content)}

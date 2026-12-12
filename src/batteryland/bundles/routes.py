"""Read-only HTTP edge for the bundle registry and on-disk manifests."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Response

from batteryland.api.deps import get_bundles
from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.bundles.manifest import BundleManifest
from batteryland.bundles.service import BundleService
from batteryland.bundles.verify import BundleVerification
from batteryland.common.errors import DomainError

router = APIRouter(prefix="/api/v1/bundles", tags=["bundles"])

_ASSET_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "content": {
            "text/javascript": {"schema": {"type": "string"}},
            "text/css": {"schema": {"type": "string"}},
        }
    }
}


class BundleSummary(RequestModel):
    id: str
    name: str
    version: str
    kind: Literal["capability", "pack"]
    origin: Literal["registered", "on_disk"]
    status: str
    verification: BundleVerification


class BundleDetail(BundleSummary):
    manifest: BundleManifest | None
    versions: list[str]


class BundleUiPage(RequestModel):
    path: str
    title: str
    icon: str | None
    url: str
    styles: list[str]


class BundleUiNav(RequestModel):
    group: str
    path: str


class BundleUiSlot(RequestModel):
    slot: str
    action: str
    label: str | None = None
    kind: Literal["download"] | None = None
    path: str | None = None


class BundleUiBundle(RequestModel):
    id: str
    version: str
    mode: Literal["declarative", "module", "none"]
    activation: Literal["hot", "reload", "build"]
    pages: list[BundleUiPage]
    nav: list[BundleUiNav]
    slots: list[BundleUiSlot]


class BundleUiCatalog(RequestModel):
    bundles: list[BundleUiBundle]


@router.get("", response_model=Envelope[Page[BundleSummary]])
def list_bundles(
    bundles: Annotated[BundleService, Depends(get_bundles)],
    q: str | None = Query(None, max_length=200),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, object]:
    return {"data": bundles.list(q=q, page=page, page_size=page_size)}


# ``/ui`` must precede ``/{bundle_id}`` or the detail route would swallow it.
@router.get("/ui", response_model=Envelope[BundleUiCatalog])
def bundle_ui(
    bundles: Annotated[BundleService, Depends(get_bundles)],
    response: Response,
) -> dict[str, object]:
    response.headers["Cache-Control"] = "no-store"
    return {"data": bundles.ui_contributions()}


@router.get(
    "/{bundle_id}/assets/{asset_path:path}",
    response_class=Response,
    responses=_ASSET_RESPONSES,
)
def bundle_asset(
    bundle_id: str,
    asset_path: str,
    bundles: Annotated[BundleService, Depends(get_bundles)],
    version: str | None = Query(None, max_length=100),
) -> Response:
    asset = bundles.ui_asset(bundle_id, asset_path, version)
    if asset is None:
        raise DomainError("not_found", f"没有找到捆绑包资源：{asset_path}")
    return Response(
        content=asset.content,
        media_type=asset.media_type,
        headers={
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/{bundle_id}", response_model=Envelope[BundleDetail])
def bundle_detail(
    bundle_id: str,
    bundles: Annotated[BundleService, Depends(get_bundles)],
    version: str | None = Query(None, max_length=100),
) -> dict[str, object]:
    return {"data": bundles.detail(bundle_id, version)}

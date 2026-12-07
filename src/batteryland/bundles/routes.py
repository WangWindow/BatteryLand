"""Read-only HTTP edge for the bundle registry and on-disk manifests."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query

from batteryland.api.deps import get_bundles
from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.bundles.manifest import BundleManifest
from batteryland.bundles.service import BundleService
from batteryland.bundles.verify import BundleVerification

router = APIRouter(prefix="/api/v1/bundles", tags=["bundles"])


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


@router.get("", response_model=Envelope[Page[BundleSummary]])
def list_bundles(
    bundles: Annotated[BundleService, Depends(get_bundles)],
    q: str | None = Query(None, max_length=200),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, object]:
    return {"data": bundles.list(q=q, page=page, page_size=page_size)}


@router.get("/{bundle_id}", response_model=Envelope[BundleDetail])
def bundle_detail(
    bundle_id: str,
    bundles: Annotated[BundleService, Depends(get_bundles)],
    version: str | None = Query(None, max_length=100),
) -> dict[str, object]:
    return {"data": bundles.detail(bundle_id, version)}

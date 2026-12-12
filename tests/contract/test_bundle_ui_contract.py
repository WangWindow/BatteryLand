from pathlib import Path

from batteryland.api.app import create_app
from batteryland.config import Settings


def test_openapi_adds_typed_bundle_ui_routes(settings: Settings) -> None:
    schema = create_app(settings).openapi()

    # Existing registry reads stay in place.
    assert "/api/v1/bundles" in schema["paths"]
    assert "/api/v1/bundles/{bundle_id}" in schema["paths"]

    ui = schema["paths"]["/api/v1/bundles/ui"]["get"]
    reference = ui["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert reference.startswith("#/components/schemas/")
    assert "BundleUiCatalog" in reference

    asset = schema["paths"]["/api/v1/bundles/{bundle_id}/assets/{asset_path}"]["get"]
    assert {parameter["name"] for parameter in asset["parameters"]} == {
        "bundle_id",
        "asset_path",
        "version",
    }
    assert set(asset["responses"]["200"]["content"]) == {"text/javascript", "text/css"}

    components = schema["components"]["schemas"]
    assert set(components["BundleUiCatalog"]["properties"]) == {"bundles"}
    assert set(components["BundleUiBundle"]["properties"]) == {
        "id",
        "version",
        "mode",
        "activation",
        "pages",
        "nav",
        "slots",
    }
    assert set(components["BundleUiPage"]["properties"]) == {
        "path",
        "title",
        "icon",
        "url",
        "styles",
    }
    assert set(components["BundleUiNav"]["properties"]) == {"group", "path"}
    assert set(components["BundleUiSlot"]["properties"]) == {
        "slot",
        "action",
        "label",
        "kind",
        "path",
    }


def test_openapi_output_is_present_without_a_temporary_data_directory(
    tmp_path: Path,
) -> None:
    """The contract command must not need a real var/ tree (it uses Settings(data_dir="."))."""
    schema = create_app(Settings(data_dir=tmp_path / "platform")).openapi()

    assert "/api/v1/bundles/ui" in schema["paths"]

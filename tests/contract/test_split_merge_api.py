from batteryland.api.app import create_app


def test_split_merge_operations_are_typed_static_paths(settings) -> None:
    schema = create_app(settings).openapi()
    paths = schema["paths"]

    preview = paths["/api/v1/splits/merge/preview"]["post"]
    merge = paths["/api/v1/splits/merge"]["post"]
    assert preview["requestBody"]["content"]["application/json"]["schema"]["$ref"] == (
        "#/components/schemas/MergePreviewWrite"
    )
    assert preview["responses"]["200"]["content"]["application/json"]["schema"]["$ref"] == (
        "#/components/schemas/Envelope_MergePreview_"
    )
    assert merge["requestBody"]["content"]["application/json"]["schema"]["$ref"] == (
        "#/components/schemas/SplitMergeWrite"
    )
    assert merge["responses"]["201"]["content"]["application/json"]["schema"]["$ref"] == (
        "#/components/schemas/Envelope_Split_"
    )


def test_split_merge_schemas_describe_sources_conflicts_and_provenance(settings) -> None:
    schema = create_app(settings).openapi()
    components = schema["components"]["schemas"]

    assert set(components["MergePreview"]["properties"]) == {
        "sources",
        "counts",
        "conflicts",
        "execution_ready",
        "resolution",
    }
    assert set(components["MergeSourceView"]["properties"]) == {
        "id",
        "version",
        "name",
        "counts",
    }
    assert set(components["MergeConflict"]["properties"]) == {
        "battery_id",
        "file_name",
        "source_id",
        "source_name",
        "partitions",
        "sources",
    }
    assert set(components["MergeConflictSource"]["properties"]) == {
        "id",
        "version",
        "name",
        "partition",
    }
    assert "name" in components["SplitMergeWrite"]["properties"]
    assert "sources" in components["SplitMergeWrite"]["properties"]
    merged_from_refs = [
        item.get("items", {}).get("$ref")
        for item in components["Split"]["properties"]["merged_from"]["anyOf"]
    ]
    assert "#/components/schemas/MergedFrom" in merged_from_refs
    merged_from = components["MergedFrom"]["properties"]
    assert set(merged_from) == {"id", "version", "name"}

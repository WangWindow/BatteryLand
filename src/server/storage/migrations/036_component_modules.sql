-- A Python module can register several types. Keep one immutable source per digest.
CREATE TABLE component_declarations (
  binding TEXT NOT NULL,
  digest TEXT NOT NULL REFERENCES component_sources(digest),
  declaration TEXT NOT NULL CHECK(json_valid(declaration)),
  PRIMARY KEY (binding, digest)
) STRICT;
INSERT INTO component_declarations(binding, digest, declaration)
SELECT lower(json_extract(declaration, '$.scope') || '/' || json_extract(declaration, '$.type')),
       digest, declaration FROM component_sources;
DROP INDEX component_history;
ALTER TABLE component_sources DROP COLUMN declaration;
CREATE INDEX component_module ON component_declarations(digest);

-- A manual sync supersedes only the offline catalog shipped with this build.
CREATE TABLE platform_catalog (
  build_id TEXT PRIMARY KEY,
  catalog TEXT NOT NULL CHECK(json_valid(catalog))
) STRICT;

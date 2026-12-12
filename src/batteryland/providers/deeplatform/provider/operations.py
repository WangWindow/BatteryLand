"""Control-operation names shared by the API and the standalone bridge.

The bridge runs in the training interpreter, which cannot import the API
package, so this module must stay free of ``batteryland`` imports.  The bridge
loads it by path; the API imports it normally.
"""

INSPECT = "inspect"
UPLOAD = "upload"
UPDATE = "update"
CATALOG = "catalog"
CONFIG_SCHEMA = "config_schema"
VALIDATE = "validate"
PREPARE = "prepare"
INSPECT_CHECKPOINT = "inspect_checkpoint"
CHECK_CHECKPOINT = "check_checkpoint"
WRITE_PRETRAIN = "write_pretrain"
WRITE_ROOM_MODEL = "write_room_model"
READY = "ready"

# Operations that must run in the API interpreter because they only touch the
# static component runtime.
STATIC_OPERATIONS = frozenset({INSPECT, UPLOAD, UPDATE})

# Operations whose partial success cannot be observed, so a timeout or runtime
# mismatch must be reconciled instead of retried.
MUTATING_OPERATIONS = frozenset({UPLOAD, PREPARE})

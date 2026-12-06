"""Shared bounds for the waits in tests."""

# Tests wait for something to happen and then assert that it did: a background
# scan finishes, a worker becomes ready or exits, a service answers, the
# launcher's services record their start.  On this shared machine the work in
# between can take several seconds under load, and short bounds only produced
# false failures.  No test asserts how fast anything is: a wait returns as soon
# as the condition holds, so a generous bound costs nothing when all is well.
LIVENESS_TIMEOUT = 60

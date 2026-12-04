# Comments and API documentation

Use the language reference for syntax and documentation requirements. Add documentation where it helps a caller use an interface correctly or helps a maintainer understand a decision. Keep comments in English by default unless the request or project specifies otherwise.

| Location | What to explain |
| --- | --- |
| Module or file | State its purpose and boundary when they are not obvious, or when the language guide requires it. Point out important entry points or initialization constraints. |
| Class, struct, interface, trait, or enum | Explain what it represents, how to use it, and relevant invariants, ownership, lifecycle, or thread safety. |
| Function or method | Document the caller-facing contract: meaningful inputs and outputs, units, failure conditions, mutations, or other side effects where relevant. |
| Field, property, or member | Explain non-obvious meaning, units, permitted values, ownership, or invariants. Avoid repeating the name or type. |
| Implementation | Explain why a surprising decision, ordering requirement, or workaround exists. Put the comment next to the relevant code and link to an issue or specification when useful. |

Use doc comments on declarations meant for callers; use ordinary comments for implementation details. Keep inherited contracts in one place when the project's tooling supports it, and document behavior that differs. Do not add boilerplate to trivial private helpers. When behavior changes, update or remove stale comments. Follow the project's format for TODOs and suppression comments; make the reason clear.

# C++

Use Microsoft-style formatting. For a new project that uses clang-format, start from its [`Microsoft` preset](https://clang.llvm.org/docs/ClangFormatStyleOptions.html#basedonstyle) rather than hand-copying settings. For an existing project, keep its formatter configuration and the conventions of the affected code.

- Follow the selected preset for braces, indentation, wrapping, and pointer and reference spacing. Do not treat its exact defaults as separate personal preferences or override them without a reason.
- Use descriptive names consistent with the project and its public APIs. The formatter preset does not define naming. Do not infer Hungarian notation, member prefixes, or file naming from legacy Win32 samples or apply Google C++ rules by default.
- Put caller-facing documentation at the declaration, normally in the header. Explain module purpose, type invariants, and relevant ownership, lifetime, threading, or error behavior. Follow the project's doc-comment syntax; use Doxygen tags if the project uses Doxygen. Use `//` for implementation rationale.

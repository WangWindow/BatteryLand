# Rust

Use [rustfmt](https://github.com/rust-lang/rustfmt) and the [Rust Style Guide](https://doc.rust-lang.org/style-guide/) for formatting, and the [Rust API Guidelines](https://rust-lang.github.io/api-guidelines/) for API naming and documentation. Respect the project's toolchain, edition, rustfmt settings, and Clippy policy.

- Let rustfmt handle layout. In Cargo projects, use the project's formatting check or `cargo fmt --check` where appropriate.
- Use `snake_case` for modules, functions, and bindings; `UpperCamelCase` for types, traits, and enum variants; and `SCREAMING_SNAKE_CASE` for constants and statics.
- Use `//!` for crate and module documentation and `///` for public API items. Document what types and fields represent, including invariants and units that are not evident from their types.
- Describe error and panic conditions with `# Errors` and `# Panics` where they apply. Add a `# Safety` section to unsafe APIs to state caller obligations; use a nearby `// SAFETY:` comment to explain why an unsafe operation satisfies its preconditions.
- Provide a rustdoc example when it clarifies normal usage or a subtle contract; keep runnable examples compatible with the public interface.

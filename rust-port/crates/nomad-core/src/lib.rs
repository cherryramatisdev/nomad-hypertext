//! Shell-agnostic core for nomad-hypertext.
//!
//! The module layout from `docs/implementation.md` grows here as milestones land:
//! `domain`, `workspace`, `index`, `embedding`, `retrieval`, and `service`.

/// Crate version reported by binaries that drive the core.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    use super::VERSION;

    #[test]
    fn version_is_not_empty() {
        assert!(!VERSION.is_empty());
    }
}

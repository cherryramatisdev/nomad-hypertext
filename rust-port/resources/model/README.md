# Bundled model assets (placeholder)

This directory holds the offline embedding model assets shipped with the app:

- `gte-small` ONNX model (quantized variant chosen in S0.3)
- Tokenizer files required by `fastembed-rs`
- `manifest.json` with SHA-256 checksums for every asset

Assets are added in S3.1; until then only this README lives here. Runtime code
must never download model files (moat gate, `docs/implementation.md § 16`).

License provenance for these assets is tracked in [`../../THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md).

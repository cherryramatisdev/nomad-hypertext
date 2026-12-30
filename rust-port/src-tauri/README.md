# Tauri 2 packaging spike

This standalone crate contains the minimal macOS packaging probe for S0.3. It
includes a one-window smoke UI, a folder-picker command backed by
`tauri-plugin-dialog`, and a command that resolves the bundled `probe.txt`.
The smoke UI and commands are not the S5.1 application adapter or its final
command contract. See [`docs/spikes/s0.3.md`](../../docs/spikes/s0.3.md) for
the measured results and verification status.

From `rust-port/`, build the macOS app bundle with:

```sh
cargo tauri build --bundles app
```

Run the static smoke UI in development mode with:

```sh
cargo tauri dev --no-watch
```

The crate remains excluded from the headless workspace so core checks do not
pull in GUI dependencies. Runtime code reads only the packaged `probe.txt`; it
does not download resources or make network requests.

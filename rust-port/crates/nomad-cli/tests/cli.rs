use std::process::Command;

fn nomad_cli() -> Command {
    Command::new(env!("CARGO_BIN_EXE_nomad-cli"))
}

#[test]
fn version_exits_zero_and_prints_version() {
    let output = nomad_cli()
        .arg("--version")
        .output()
        .expect("run nomad-cli");

    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).expect("utf8 stdout");
    assert_eq!(
        stdout.trim(),
        format!("nomad-cli {}", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn help_exits_zero() {
    let output = nomad_cli().arg("--help").output().expect("run nomad-cli");

    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).expect("utf8 stdout");
    assert!(stdout.contains("nomad-cli"));
}

#[test]
fn unknown_argument_exits_nonzero() {
    let output = nomad_cli().arg("--nope").output().expect("run nomad-cli");

    assert_eq!(output.status.code(), Some(2));
}

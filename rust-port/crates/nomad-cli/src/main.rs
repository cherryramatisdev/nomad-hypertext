use std::process::ExitCode;

const USAGE: &str = "\
nomad-cli — headless commands for nomad-hypertext

Usage:
  nomad-cli [--version | -V]
  nomad-cli [--help | -h]

Commands are added in later milestones (index, rebuild, search).";

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("--version" | "-V") => {
            println!("nomad-cli {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Some("--help" | "-h") | None => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Some(other) => {
            eprintln!("error: unrecognized argument `{other}`\n\n{USAGE}");
            ExitCode::from(2)
        }
    }
}

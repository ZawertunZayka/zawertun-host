//! These are admission refusal checks, never real-Docker proof.
use std::process::Command;
#[test]
fn executable_cannot_exercise_runtime_outside_disposable_ci() {
    let output = Command::new(env!("CARGO_BIN_EXE_zawertun-runtime-inspector"))
        .env_clear()
        .env("ZAWERTUN_EXPERIMENTAL_RUNTIME", "1")
        .env(
            "ZAWERTUN_AUDIT_DATABASE_URL",
            "postgres://sentinel:private-password@production/example",
        )
        .args(["--exercise-php-runtime", "/var/run/docker.sock"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("missing disposable runtime configuration"));
    assert!(
        !stderr.contains("sentinel")
            && !stderr.contains("private-password")
            && !stderr.contains("production")
    );
}
#[test]
fn disposable_flags_do_not_allow_a_remote_or_alternative_docker_socket() {
    let output = Command::new(env!("CARGO_BIN_EXE_zawertun-runtime-inspector"))
        .env_clear()
        .env("ZAWERTUN_EXPERIMENTAL_RUNTIME", "1")
        .env("GITHUB_ACTIONS", "true")
        .env("CI", "true")
        .env("RUNNER_ENVIRONMENT", "github-hosted")
        .env("ZAWERTUN_DISPOSABLE_DOCKER_TESTS", "1")
        .args(["--exercise-php-runtime", "/private/other-docker.sock"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("disposable local Docker socket required")
    );
}

#[test]
fn running_recovery_requires_disposable_environment() {
    let output = Command::new(env!("CARGO_BIN_EXE_zawertun-runtime-inspector"))
        .env_clear()
        .env("ZAWERTUN_EXPERIMENTAL_RUNTIME", "1")
        .args(["--audit-running-recovery", "/var/run/docker.sock"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr)
        .contains("missing disposable runtime configuration"));
    assert!(output.stdout.is_empty());
}

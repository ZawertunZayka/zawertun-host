//! Private one-session bridge. The caller owns a bounded Unix accept loop.
//! No container name, command, environment, process ID or UID is accepted
//! from the backend. The activity permit survives ambiguous execution.
use crate::{
    budget::{BudgetedOperations, Metrics},
    commands::{DesiredStore, DurableCommands},
    control::BollardOperations,
    intent::StartGuard,
};
use bollard::{
    exec::{CreateExecOptions, ResizeExecOptions},
    Docker,
};
use std::time::Duration;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    time::{sleep, timeout},
};
use uuid::Uuid;

#[derive(Debug, PartialEq, Eq)]
pub enum TerminalError {
    Denied,
    Unconfirmed,
}
use TerminalError::{Denied, Unconfirmed};

fn options() -> CreateExecOptions<&'static str> {
    CreateExecOptions {
        attach_stdin: Some(true),
        attach_stdout: Some(true),
        attach_stderr: Some(true),
        tty: Some(true),
        privileged: Some(false),
        user: Some("1000:1000"),
        working_dir: Some("/var/www/html"),
        cmd: Some(vec!["/bin/sh", "-i"]),
        env: Some(vec!["HOME=/var/www/html", "PS1=project:/var/www/html$ "]),
        ..Default::default()
    }
}
enum Frame {
    Input(usize),
    Resize(u16, u16),
}
async fn read_frame(
    reader: &mut (impl AsyncRead + Unpin),
    buf: &mut [u8; 8192],
) -> Result<Frame, TerminalError> {
    let len = reader.read_u16().await.map_err(|_| Denied)? as usize;
    if len == 0 {
        let w = reader.read_u16().await.map_err(|_| Denied)?;
        let h = reader.read_u16().await.map_err(|_| Denied)?;
        if !(20..=300).contains(&w) || !(5..=100).contains(&h) {
            return Err(Denied);
        }
        Ok(Frame::Resize(w, h))
    } else {
        reader
            .read_exact(buf.get_mut(..len).ok_or(Denied)?)
            .await
            .map_err(|_| Denied)?;
        Ok(Frame::Input(len))
    }
}

// A TTY is a raw byte stream, not Docker's multiplexed log format.
// Bollard 0.21 decodes start_exec output through a log decoder even for TTY.
// Bound upgrade headers and forward opaque bytes without interpreting them.
async fn read_upgrade(stream: &mut UnixStream) -> Result<Vec<u8>, TerminalError> {
    let mut buffer = [0; 8192];
    let mut used = 0;
    loop {
        let n = stream
            .read(&mut buffer[used..])
            .await
            .map_err(|_| Unconfirmed)?;
        if n == 0 {
            return Err(Unconfirmed);
        }
        used += n;
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut response = httparse::Response::new(&mut headers);
        let httparse::Status::Complete(offset) =
            response.parse(&buffer[..used]).map_err(|_| Unconfirmed)?
        else {
            continue;
        };
        let header = |name: &str, value: &[u8]| {
            response
                .headers
                .iter()
                .any(|h| h.name.eq_ignore_ascii_case(name) && h.value.eq_ignore_ascii_case(value))
        };
        if response.code != Some(101)
            || !header("upgrade", b"tcp")
            || !header("connection", b"upgrade")
        {
            return Err(Unconfirmed);
        }
        return Ok(buffer[offset..used].to_vec());
    }
}

async fn start_tty(docker: &Docker, id: &str) -> Result<(UnixStream, Vec<u8>), TerminalError> {
    let version = docker.client_version();
    if version.major_version != 1 || !(44..=53).contains(&version.minor_version) {
        return Err(Unconfirmed);
    }
    let mut stream = UnixStream::connect("/var/run/docker.sock")
        .await
        .map_err(|_| Unconfirmed)?;
    if stream.peer_cred().map_err(|_| Unconfirmed)?.uid() != 0 {
        return Err(Unconfirmed);
    }
    let body = r#"{"Detach":false,"Tty":true}"#;
    let request=format!("POST /v1.{}/exec/{id}/start HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",version.minor_version,body.len());
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|_| Unconfirmed)?;
    let first = read_upgrade(&mut stream).await?;
    Ok((stream, first))
}

async fn pump(
    mut peer: UnixStream,
    docker: &Docker,
    id: &str,
    (mut stream, first): (UnixStream, Vec<u8>),
) {
    if peer.write_u8(1).await.is_err() || peer.write_all(&first).await.is_err() {
        return;
    }
    let (mut output, mut input) = stream.split();
    let (mut reader, mut writer) = peer.split();
    let to_container = async {
        let mut buf = [0; 8192];
        while let Ok(frame) = read_frame(&mut reader, &mut buf).await {
            match frame {
                Frame::Input(len) => {
                    if input.write_all(&buf[..len]).await.is_err() {
                        return;
                    }
                }
                Frame::Resize(width, height) => {
                    if docker
                        .resize_exec(id, ResizeExecOptions { width, height })
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            }
        }
    };
    let to_peer = tokio::io::copy(&mut output, &mut writer);
    tokio::select! { _=to_container=>{}, _=to_peer=>{} }
}

// A disconnected browser can leave Docker exec running. Poll just that
// immutable identity. A transient daemon outage does not prove process exit.
async fn observed_exit<
    F: std::future::Future<Output = Option<bollard::models::ExecInspectResponse>>,
>(
    container: &str,
    exec: &str,
    mut inspect: impl FnMut() -> F,
) -> Result<i64, TerminalError> {
    timeout(Duration::from_secs(60), async {
        let mut interval = Duration::from_millis(100);
        loop {
            if let Some(status) = inspect().await {
                if status.id.as_deref() != Some(exec)
                    || status.container_id.as_deref() != Some(container)
                {
                    return Err(Unconfirmed);
                }
                if let (Some(false), Some(exit)) = (status.running, status.exit_code) {
                    return Ok(exit);
                }
            }
            sleep(interval).await;
            interval = (interval * 2).min(Duration::from_secs(2));
        }
    })
    .await
    .map_err(|_| Unconfirmed)?
}

/// Serve one authorized terminal. Only the peer UID and private activity
/// identity are trusted. Never detach the writer lock from this task.
pub async fn serve<M: Metrics, G: StartGuard, S: DesiredStore>(
    commands: DurableCommands<BudgetedOperations<BollardOperations, M>, G, S>,
    mut peer: UnixStream,
    backend_uid: u32,
) -> Result<i64, TerminalError> {
    if peer.peer_cred().map_err(|_| Denied)?.uid() != backend_uid {
        return Err(Denied);
    }
    let mut bytes = [0u8; 48];
    timeout(Duration::from_secs(3), peer.read_exact(&mut bytes))
        .await
        .map_err(|_| Denied)?
        .map_err(|_| Denied)?;
    let [project, owner, token] = bytes.as_chunks::<16>().0 else {
        return Err(Denied);
    };
    let (project, owner, token) = (
        Uuid::from_bytes(*project),
        Uuid::from_bytes(*owner),
        Uuid::from_bytes(*token),
    );
    let book = commands.activity_book();
    book.attach_terminal(owner, project, token)
        .await
        .map_err(|_| Denied)?;
    // Before start_tty there is no process. Only this task can start the
    // newly created exec. A refusal here must not strand an active lease.
    let prepare = async {
        commands
            .validate_activity_target(owner, project)
            .await
            .map_err(|_| Denied)?;
        let (docker, container) = commands
            .operations()
            .inner_operations()
            .terminal_binding(project, owner)
            .await
            .ok_or(Unconfirmed)?;
        let exec = docker
            .create_exec(&container, options())
            .await
            .map_err(|_| Unconfirmed)?
            .id;
        if exec.len() != 64
            || !exec
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(Unconfirmed);
        }
        commands
            .validate_activity_target(owner, project)
            .await
            .map_err(|_| Denied)?;
        Ok::<_, TerminalError>((docker, container, exec))
    };
    let (docker, container, exec) = match timeout(Duration::from_secs(8), prepare).await {
        Ok(Ok(ready)) => ready,
        _ => {
            book.terminal_exited(token).await.map_err(|_| Unconfirmed)?;
            return Err(Denied);
        }
    };
    // From here on, only positive exit evidence can release this token.
    let stream = timeout(Duration::from_secs(10), start_tty(&docker, &exec))
        .await
        .map_err(|_| Unconfirmed)??;
    let _ = timeout(
        Duration::from_secs(1800),
        pump(peer, &docker, &exec, stream),
    )
    .await;
    let exit = observed_exit(&container, &exec, || async {
        docker.inspect_exec(&exec).await.ok()
    })
    .await?;
    book.terminal_exited(token).await.map_err(|_| Unconfirmed)?;
    Ok(exit)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(start_paused = true)]
    async fn disconnect_requires_both_pinned_ids_and_a_confirmed_exit() {
        use bollard::models::ExecInspectResponse;
        let done = ExecInspectResponse {
            id: Some("exec".into()),
            container_id: Some("pinned".into()),
            running: Some(false),
            exit_code: Some(7),
            ..Default::default()
        };
        let mut calls = 0;
        let result = observed_exit("pinned", "exec", || {
            calls += 1;
            std::future::ready(match calls {
                1 => None,
                2 => Some(ExecInspectResponse {
                    exit_code: None,
                    ..done.clone()
                }),
                3..=10 => Some(ExecInspectResponse {
                    running: Some(true),
                    ..done.clone()
                }),
                _ => Some(done.clone()),
            })
        })
        .await;
        assert_eq!(result, Ok(7));
        assert_eq!(calls, 11);
        for (container, exec) in [("other", "exec"), ("pinned", "other")] {
            assert_eq!(
                observed_exit(container, exec, || std::future::ready(Some(done.clone()))).await,
                Err(Unconfirmed)
            );
        }
        let mut attempts = 0;
        assert_eq!(
            observed_exit("pinned", "exec", || {
                attempts += 1;
                std::future::ready(None)
            })
            .await,
            Err(Unconfirmed)
        );
        assert!((1..=35).contains(&attempts));
    }
    #[tokio::test]
    async fn upgrade_preserves_binary_tty_bytes_and_bounds_headers() {
        let (mut peer, mut daemon) = UnixStream::pair().unwrap();
        daemon
            .write_all(b"HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n\0abc")
            .await
            .unwrap();
        assert_eq!(read_upgrade(&mut peer).await.unwrap(), b"\0abc");
        for bad in [
            b"HTTP/1.1 200 OK\r\n\r\n".as_slice(),
            b"HTTP/1.1 101 Switching Protocols\r\n\r\n",
            &[b'A'; 8192],
        ] {
            let (mut peer, mut daemon) = UnixStream::pair().unwrap();
            daemon.write_all(bad).await.unwrap();
            daemon.shutdown().await.unwrap();
            assert!(read_upgrade(&mut peer).await.is_err());
        }
    }
    #[tokio::test]
    async fn limits_frames_before_reading_payload() {
        let mut buf = [0; 8192];
        for bytes in [
            &[32, 1][..],
            &[0, 0, 0, 19, 0, 8],
            &[0, 0, 0, 80, 0, 101],
            &[0, 3, 1],
        ] {
            assert!(read_frame(&mut &bytes[..], &mut buf).await.is_err());
        }
        assert!(matches!(
            read_frame(&mut &[0u8, 0, 0, 80, 0, 24][..], &mut buf).await,
            Ok(Frame::Resize(80, 24))
        ));
        assert!(matches!(
            read_frame(&mut &[0u8, 2, 1, 2][..], &mut buf).await,
            Ok(Frame::Input(2))
        ));
        assert_eq!(&buf[..2], &[1, 2]);
    }
    #[test]
    fn fixed_unprivileged_exec() {
        let config = options();
        assert_eq!(config.user, Some("1000:1000"));
        assert_eq!(config.cmd, Some(vec!["/bin/sh", "-i"]));
        assert_eq!(config.privileged, Some(false));
        assert_eq!(config.working_dir, Some("/var/www/html"));
    }
}

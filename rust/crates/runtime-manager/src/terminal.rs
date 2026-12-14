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
    exec::{CreateExecOptions, ResizeExecOptions, StartExecOptions, StartExecResults},
    Docker,
};
use futures_util::StreamExt;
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

async fn pump(mut peer: UnixStream, docker: &Docker, id: &str, attached: StartExecResults) {
    let StartExecResults::Attached {
        mut output,
        mut input,
    } = attached
    else {
        return;
    };
    if peer.write_u8(1).await.is_err() {
        return;
    }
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
    let to_peer = async {
        while let Some(Ok(chunk)) = output.next().await {
            if writer.write_all(chunk.as_ref()).await.is_err() {
                return;
            }
        }
    };
    tokio::select! { _=to_container=>{}, _=to_peer=>{} }
}

async fn observed_exit(docker: &Docker, container: &str, exec: &str) -> Result<i64, TerminalError> {
    for _ in 0..30 {
        let status = docker.inspect_exec(exec).await.map_err(|_| Unconfirmed)?;
        if status.id.as_deref() != Some(exec) || status.container_id.as_deref() != Some(container) {
            return Err(Unconfirmed);
        }
        if status.running == Some(false) {
            if let Some(exit) = status.exit_code {
                return Ok(exit);
            }
        }
        sleep(Duration::from_millis(100)).await;
    }
    Err(Unconfirmed)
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
    commands
        .validate_activity_target(owner, project)
        .await
        .map_err(|_| Denied)?;
    let book = commands.activity_book();
    book.attach_terminal(owner, project, token)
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
    let stream = docker
        .start_exec(
            &exec,
            Some(StartExecOptions {
                tty: true,
                detach: false,
                output_capacity: Some(8192),
            }),
        )
        .await
        .map_err(|_| Unconfirmed)?;
    if !matches!(stream, StartExecResults::Attached { .. }) {
        return Err(Unconfirmed);
    }
    let _ = timeout(
        Duration::from_secs(1800),
        pump(peer, &docker, &exec, stream),
    )
    .await;
    let exit = timeout(
        Duration::from_secs(6),
        observed_exit(&docker, &container, &exec),
    )
    .await
    .map_err(|_| Unconfirmed)??;
    book.terminal_exited(token).await.map_err(|_| Unconfirmed)?;
    Ok(exit)
}

#[cfg(test)]
mod tests {
    use super::*;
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

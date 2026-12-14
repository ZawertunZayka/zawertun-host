//! One private terminal listener per recovered coordinator. Stop accepting
//! before draining. An uncertain exec must prevent a clean handoff.
use crate::{
    budget::{BudgetedOperations, Metrics},
    commands::{DesiredStore, DurableCommands},
    control::BollardOperations,
    intent::StartGuard,
    terminal::{serve, TerminalError},
};
use std::future::Future;
use tokio::{
    net::{UnixListener, UnixStream},
    sync::oneshot,
    task::JoinSet,
};

#[derive(Default, Debug, Eq, PartialEq)]
pub struct DrainReport {
    pub exited: u64,
    pub nonzero: u64,
    pub refused: u64,
    pub overloaded: u64,
}

pub async fn listen<M: Metrics, G: StartGuard, S: DesiredStore>(
    listener: UnixListener,
    commands: DurableCommands<BudgetedOperations<BollardOperations, M>, G, S>,
    backend_uid: u32,
    shutdown: oneshot::Receiver<()>,
) -> Result<DrainReport, TerminalError> {
    run(listener, shutdown, 32, move |peer| {
        serve(commands.clone(), peer, backend_uid)
    })
    .await
}

async fn run<F: Future<Output = Result<i64, TerminalError>> + Send + 'static>(
    listener: UnixListener,
    mut shutdown: oneshot::Receiver<()>,
    limit: usize,
    session: impl Fn(UnixStream) -> F,
) -> Result<DrainReport, TerminalError> {
    let mut tasks = JoinSet::new();
    let mut report = DrainReport::default();
    let mut uncertain = false;
    let mut listener = Some(listener);
    while listener.is_some() || !tasks.is_empty() {
        tokio::select! {
            biased;
            _ = &mut shutdown, if listener.is_some() => { listener=None; }
            outcome = tasks.join_next(), if !tasks.is_empty() => {
                match outcome {
                    Some(Ok(Ok(code))) => {
                        report.exited=report.exited.saturating_add(1);
                        if code!=0 { report.nonzero=report.nonzero.saturating_add(1); }
                    }
                    Some(Ok(Err(TerminalError::Denied))) => report.refused=report.refused.saturating_add(1),
                    Some(Ok(Err(TerminalError::Unconfirmed))) => {
                        // Retain this session's lease. A stalled shell must not
                        // prevent other owners from opening their terminals.
                        uncertain=true;
                        tracing::warn!("terminal exit requires independent reconciliation");
                    }
                    _ => { uncertain=true; listener=None; }
                }
            }
            next = async { listener.as_ref().expect("listener enabled").accept().await }, if listener.is_some() => match next {
                Ok((peer,_)) if tasks.len()<limit => { tasks.spawn(session(peer)); }
                Ok(_) => report.overloaded=report.overloaded.saturating_add(1),
                Err(_) => { uncertain=true; listener=None; }
            }
        }
    }
    if uncertain {
        Err(TerminalError::Unconfirmed)
    } else {
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        time::{timeout, Duration},
    };

    #[tokio::test]
    async fn overload_refuses_excess_and_shutdown_drains_existing_connections() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("terminal.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let (shutdown, rx) = oneshot::channel();
        let task = tokio::spawn(run(listener, rx, 1, |mut peer| async move {
            peer.write_u8(1).await.unwrap();
            Ok(i64::from(peer.read_u8().await.unwrap()))
        }));
        let mut first = UnixStream::connect(&path).await.unwrap();
        assert_eq!(first.read_u8().await.unwrap(), 1);
        let mut other = UnixStream::connect(&path).await.unwrap();
        let mut buf = [0; 1];
        assert_eq!(
            timeout(Duration::from_secs(2), other.read(&mut buf))
                .await
                .unwrap()
                .unwrap(),
            0
        );
        shutdown.send(()).unwrap();
        tokio::task::yield_now().await;
        assert!(!task.is_finished());
        first.write_u8(7).await.unwrap();
        assert_eq!(
            task.await.unwrap().unwrap(),
            DrainReport {
                exited: 1,
                nonzero: 1,
                overloaded: 1,
                refused: 0
            }
        );
    }

    #[tokio::test]
    async fn unknown_session_outcome_forbids_clean_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("terminal.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let (shutdown, rx) = oneshot::channel();
        let task = tokio::spawn(run(listener, rx, 2, |mut peer| async move {
            if peer.read_u8().await.unwrap() == 0 {
                return Err(TerminalError::Unconfirmed);
            }
            peer.write_u8(1).await.unwrap();
            Ok(0)
        }));
        let mut peer = UnixStream::connect(&path).await.unwrap();
        peer.write_u8(0).await.unwrap();
        assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
        let mut other = UnixStream::connect(&path).await.unwrap();
        other.write_u8(1).await.unwrap();
        assert_eq!(other.read_u8().await.unwrap(), 1);
        shutdown.send(()).unwrap();
        assert_eq!(
            timeout(Duration::from_secs(2), task)
                .await
                .unwrap()
                .unwrap(),
            Err(TerminalError::Unconfirmed)
        );
    }
}

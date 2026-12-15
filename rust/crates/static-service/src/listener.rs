//! Bounded Unix connections with a hard lifetime, including incomplete
//! headers and stalled response bodies. This is separate from the four file
//! slots and their bounded request queue.
use axum::Router;
use hyper::{
    header::{HeaderValue, CONNECTION},
    server::conn::http1,
    service::{service_fn, Service},
};
use hyper_util::{rt::TokioIo, service::TowerToHyperService};
use std::{future::Future, io, os::fd::AsRawFd, sync::Arc, time::Duration};
use tokio::{net::UnixListener, sync::Semaphore, task::JoinSet};

/// The deadline covers the entire HTTP connection, including headers,
/// handler execution and an unread body. On timeout, dropping the Hyper
/// connection future closes the socket and cancels its request future.
/// `spawn_blocking` work retains its own file permits until it really exits.
pub async fn serve_bounded<F>(
    listener: UnixListener,
    app: Router,
    max_connections: usize,
    lifetime: Duration,
    shutdown: F,
) -> io::Result<()>
where
    F: Future<Output = ()> + Send,
{
    serve_bounded_with_keepalive(listener, app, max_connections, lifetime, false, shutdown).await
}

/// Optional connection reuse still holds the same connection permit and hard deadline.
pub async fn serve_bounded_with_keepalive<F>(
    listener: UnixListener,
    app: Router,
    max_connections: usize,
    lifetime: Duration,
    keep_alive: bool,
    shutdown: F,
) -> io::Result<()>
where
    F: Future<Output = ()> + Send,
{
    if max_connections == 0
        || max_connections > Semaphore::MAX_PERMITS
        || max_connections > i32::MAX as usize
        || lifetime.is_zero()
        || lifetime > Duration::from_secs(300)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid connection limits",
        ));
    }
    // UnixListener::bind has already called listen. Tighten its pending queue.
    if unsafe { libc::listen(listener.as_raw_fd(), max_connections as i32) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let connections = Arc::new(Semaphore::new(max_connections));
    let mut tasks = JoinSet::new();
    tokio::pin!(shutdown);
    loop {
        tokio::select! {
            biased;
            _ = &mut shutdown => break,
            Some(result)=tasks.join_next(), if !tasks.is_empty() => {
                if let Err(error)=result { tracing::warn!(cancelled=error.is_cancelled(), "connection task failed"); }
            }
            accepted=listener.accept() => {
                let (socket, _)=match accepted {
                    Ok(value)=>value,
                    Err(error)=>{
                        tracing::warn!(kind=?error.kind(), "Unix accept failed");
                        tokio::select! { _ = &mut shutdown => break, _ = tokio::time::sleep(Duration::from_millis(100)) => {} }
                        continue;
                    }
                };
                let Ok(permit)=connections.clone().try_acquire_owned() else {
                    // Drop excess immediately; never create an unbounded waiting task.
                    drop(socket);
                    continue;
                };
                // Deadline begins at accept, even if the executor is busy
                // and does not immediately poll the spawned connection task.
                let deadline=tokio::time::Instant::now()+lifetime;
                let upstream=TowerToHyperService::new(app.clone());
                let retire=deadline-(lifetime/5).min(Duration::from_secs(1));
                // Retire busy pooled sockets on a complete response before the
                // hard deadline can interrupt a subsequent request.
                let service=service_fn(move |request| {
                    let result=upstream.call(request);
                    async move {
                        let mut response=result.await?;
                        if keep_alive && tokio::time::Instant::now()>=retire {
                            response.headers_mut().insert(CONNECTION,HeaderValue::from_static("close"));
                        }
                        Ok::<_,std::convert::Infallible>(response)
                    }
                });
                tasks.spawn(async move {
                    let _permit=permit;
                    let mut builder=http1::Builder::new();
                    // This private broker receives short, backend-generated headers.
                    // Reuse is disabled by default; the absolute deadline still applies when enabled.
                    builder.max_buf_size(16*1024).keep_alive(keep_alive);
                    let result=tokio::time::timeout_at(deadline, builder.serve_connection(TokioIo::new(socket), service)).await;
                    if result.is_err() { tracing::debug!("Unix connection lifetime expired"); }
                });
            }
        }
    }
    drop(listener);
    tasks.abort_all();
    while tasks.join_next().await.is_some() {}
    Ok(())
}

//! Private transport for trusted HTTP readers after exclusive handoff.
//! The caller supplies only verified startup pins, never a request-selected IP.
use crate::{
    commands::{DesiredStore, DurableCommands},
    control::ContainerOperations,
    intent::StartGuard,
};
use bollard::{models::ContainerInspectResponse, Docker};
use std::{
    collections::{HashMap, HashSet},
    net::Ipv4Addr,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, UnixListener, UnixStream},
    sync::oneshot,
    task::JoinSet,
    time::{sleep, timeout},
};
use uuid::Uuid;

pub struct HttpPin {
    pub owner: Uuid,
    pub container: String,
    pub network: String,
}

fn address(info: &ContainerInspectResponse, project: Uuid, pin: &HttpPin) -> Option<Ipv4Addr> {
    let state = info.state.as_ref()?;
    if info.id.as_ref() != Some(&pin.container)
        || state.running != Some(true)
        || state.paused != Some(false)
        || state.restarting != Some(false)
        || state.dead != Some(false)
    {
        return None;
    }
    let networks = info.network_settings.as_ref()?.networks.as_ref()?;
    let endpoint = networks.get(&format!("zh-net-{project}"))?;
    if networks.len() != 1 || endpoint.network_id.as_ref() != Some(&pin.network) {
        return None;
    }
    endpoint
        .ip_address
        .as_ref()?
        .parse::<Ipv4Addr>()
        .ok()
        .filter(Ipv4Addr::is_private)
}

struct Bridge<O: ContainerOperations, G: StartGuard, S: DesiredStore> {
    commands: DurableCommands<O, G, S>,
    docker: Docker,
    pins: HashMap<Uuid, HttpPin>,
    uid: u32,
}

impl<O: ContainerOperations, G: StartGuard, S: DesiredStore> Bridge<O, G, S> {
    async fn dial(&self, peer: &mut UnixStream) -> Option<TcpStream> {
        if peer.peer_cred().ok()?.uid() != self.uid {
            return None;
        }
        let mut header = [0u8; 112];
        peer.read_exact(&mut header).await.ok()?;
        let project = Uuid::from_slice(&header[..16]).ok()?;
        let owner = Uuid::from_slice(&header[16..32]).ok()?;
        let token = Uuid::from_slice(&header[32..48]).ok()?;
        let pin = self.pins.get(&project)?;
        if owner != pin.owner || pin.container.as_bytes() != &header[48..] {
            return None;
        }
        let book = self.commands.activity_book();
        book.claim_http(owner, project, token).await.ok()?;
        self.commands
            .validate_activity_target(owner, project)
            .await
            .ok()?;
        let inspect = || async {
            let info = self
                .docker
                .inspect_container(&pin.container, None)
                .await
                .ok()?;
            address(&info, project, pin)
        };
        let ip = inspect().await?;
        let stream = loop {
            match TcpStream::connect((ip, 8080)).await {
                Ok(socket) => break socket,
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                    sleep(Duration::from_millis(50)).await
                }
                Err(_) => return None,
            }
        };
        // No bytes have been forwarded. Recheck the immutable identity after dial.
        if inspect().await? != ip {
            return None;
        }
        self.commands
            .validate_activity_target(owner, project)
            .await
            .ok()?;
        book.status(owner, project, token).await.ok()?;
        peer.write_u8(1).await.ok()?;
        Some(stream)
    }
}

fn validate_inventory(pins: &HashMap<Uuid, HttpPin>) -> Result<(), &'static str> {
    let valid = |id: &str| {
        id.len() == 64
            && id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    let mut containers = HashSet::new();
    let mut networks = HashSet::new();
    if pins.is_empty()
        || pins.len() > 10000
        || pins.iter().any(|(id, p)| {
            id.is_nil()
                || p.owner.is_nil()
                || !valid(&p.container)
                || !valid(&p.network)
                || !containers.insert(&p.container)
                || !networks.insert(&p.network)
        })
    {
        return Err("invalid HTTP inventory");
    }
    Ok(())
}

pub async fn listen<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    listener: UnixListener,
    commands: DurableCommands<O, G, S>,
    docker: Docker,
    pins: HashMap<Uuid, HttpPin>,
    uid: u32,
    mut shutdown: oneshot::Receiver<()>,
) -> Result<u64, &'static str> {
    validate_inventory(&pins)?;
    let bridge = Arc::new(Bridge {
        commands,
        docker,
        pins,
        uid,
    });
    let mut tasks = JoinSet::new();
    let mut served = 0u64;
    let mut listener = Some(listener);
    while listener.is_some() || !tasks.is_empty() {
        tokio::select! {
         biased;
         _=&mut shutdown,if listener.is_some()=>{listener=None;}
         result=tasks.join_next(),if !tasks.is_empty()=>match result{
          Some(Ok(true))=>served=served.saturating_add(1),
          Some(Ok(false))=>{},
          _=>return Err("HTTP bridge task failed"),
         },
         incoming=async{listener.as_ref().expect("listener enabled").accept().await},if listener.is_some()=>{
          let (mut peer,_)=incoming.map_err(|_|"HTTP accept failed")?;
          if tasks.len()>=32{continue;}
          let bridge=bridge.clone();
          tasks.spawn(async move{
           let Ok(Some(mut stream))=timeout(Duration::from_secs(5),bridge.dial(&mut peer)).await else{return false;};
           matches!(timeout(Duration::from_secs(40),copy_bidirectional(&mut peer,&mut stream)).await,Ok(Ok(_)))
          });
         }
        }
    }
    Ok(served)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_shared_or_malformed_pins() {
        let pin = |c: &str, n: &str| HttpPin {
            owner: Uuid::new_v4(),
            container: c.repeat(64),
            network: n.repeat(64),
        };
        let mut pins = HashMap::from([(Uuid::new_v4(), pin("a", "b"))]);
        assert!(validate_inventory(&pins).is_ok());
        let next = Uuid::new_v4();
        for bad in [pin("a", "c"), pin("c", "b"), pin("z", "c")] {
            pins.insert(next, bad);
            assert!(validate_inventory(&pins).is_err());
        }
        pins.insert(next, pin("c", "d"));
        assert!(validate_inventory(&pins).is_ok());
    }
    #[test]
    fn requires_running_pin_and_one_verified_private_network() {
        let project = Uuid::new_v4();
        let pin = HttpPin {
            owner: Uuid::new_v4(),
            container: "a".repeat(64),
            network: "b".repeat(64),
        };
        let name = format!("zh-net-{project}");
        let mut raw = serde_json::json!({"Id":pin.container,"State":{"Running":true,"Paused":false,"Restarting":false,"Dead":false},"NetworkSettings":{"Networks":{(name.clone()):{"NetworkID":pin.network,"IPAddress":"172.18.0.2"}}}});
        let check = |v: &serde_json::Value| {
            address(&serde_json::from_value(v.clone()).unwrap(), project, &pin)
        };
        assert_eq!(check(&raw), Some(Ipv4Addr::new(172, 18, 0, 2)));
        for (field, value) in [
            ("Running", false),
            ("Paused", true),
            ("Restarting", true),
            ("Dead", true),
        ] {
            let mut changed = raw.clone();
            changed["State"][field] = value.into();
            assert_eq!(check(&changed), None);
        }
        for (field, value) in [
            ("NetworkID", "wrong"),
            ("IPAddress", "127.0.0.1"),
            ("IPAddress", "203.0.113.1"),
        ] {
            let mut changed = raw.clone();
            changed["NetworkSettings"]["Networks"][&name][field] = value.into();
            assert_eq!(check(&changed), None);
        }
        raw["NetworkSettings"]["Networks"]["extra"] = serde_json::json!({});
        assert_eq!(check(&raw), None);
    }
}

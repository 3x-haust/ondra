use std::{
    collections::{HashMap, HashSet},
    net::{Ipv4Addr, Ipv6Addr},
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{anyhow, Context, Result};
use iroh::endpoint::{Connection, RecvStream, SendStream};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    task::{AbortHandle, JoinSet},
    time::timeout,
};

use crate::Shared;

const REPLY: Duration = Duration::from_secs(10);
const REACH: Duration = Duration::from_secs(5);
const PROBE: Duration = Duration::from_millis(300);
const MAX_HEAD: u64 = 256;

struct Forward {
    local: u16,
    conn: usize,
    task: AbortHandle,
}

#[derive(Default)]
pub struct Ports {
    allowed: Mutex<HashMap<u64, HashSet<u16>>>,
    open: Mutex<HashMap<(String, u16), Forward>>,
}

impl Ports {
    pub fn allow(&self, conn: u64, port: u16) {
        self.allowed.lock().unwrap().entry(conn).or_default().insert(port);
    }
    pub fn forget(&self, conn: u64) {
        self.allowed.lock().unwrap().remove(&conn);
    }
    fn allows(&self, conn: u64, port: u16) -> bool {
        self.allowed.lock().unwrap().get(&conn).is_some_and(|p| p.contains(&port))
    }
    pub fn close(&self, peer: &str, port: u16) {
        if let Some(f) = self.open.lock().unwrap().remove(&(peer.to_string(), port)) {
            f.task.abort();
        }
    }
}

pub fn port_of(v: &Value) -> Option<u16> {
    v.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).filter(|p| *p > 0)
}

async fn read_head<R: tokio::io::AsyncBufRead + Unpin>(r: &mut R) -> Result<Value> {
    let mut buf = Vec::new();
    r.take(MAX_HEAD).read_until(b'\n', &mut buf).await?;
    anyhow::ensure!(buf.last() == Some(&b'\n'), "bad head");
    Ok(serde_json::from_slice(buf.trim_ascii())?)
}

async fn reach(port: u16) -> std::io::Result<TcpStream> {
    match TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await {
        Ok(t) => Ok(t),
        Err(_) => TcpStream::connect((Ipv6Addr::LOCALHOST, port)).await,
    }
}

pub async fn carry(s: Arc<Shared>, conn: Connection, id: u64) {
    let mut jobs = JoinSet::new();
    loop {
        tokio::select! {
            got = conn.accept_bi() => {
                let Ok((send, recv)) = got else { break };
                let s = s.clone();
                jobs.spawn(async move {
                    let _ = answer(s, id, send, recv).await;
                });
            }
            Some(_) = jobs.join_next(), if !jobs.is_empty() => {}
        }
    }
}

async fn answer(s: Arc<Shared>, id: u64, mut send: SendStream, recv: RecvStream) -> Result<()> {
    let mut recv = BufReader::new(recv);
    let head = timeout(REPLY, read_head(&mut recv)).await??;
    let Some(port) = port_of(&head).filter(|p| s.ports.allows(id, *p)) else {
        send.write_all(b"{\"t\":\"denied\"}\n").await?;
        send.finish()?;
        return Ok(());
    };
    let Ok(Ok(mut tcp)) = timeout(REACH, reach(port)).await else {
        send.write_all(b"{\"t\":\"closed\"}\n").await?;
        send.finish()?;
        return Ok(());
    };
    let _ = tcp.set_nodelay(true);
    send.write_all(b"{\"t\":\"ok\"}\n").await?;
    let mut far = tokio::io::join(recv, send);
    tokio::io::copy_bidirectional(&mut tcp, &mut far).await?;
    Ok(())
}

async fn through(conn: Connection, port: u16, mut tcp: TcpStream) -> Result<()> {
    let _ = tcp.set_nodelay(true);
    let (mut send, recv) = timeout(REPLY, conn.open_bi()).await??;
    send.write_all(format!("{}\n", json!({ "t": "port", "port": port })).as_bytes()).await?;
    let mut recv = BufReader::new(recv);
    let head = timeout(REPLY, read_head(&mut recv)).await??;
    anyhow::ensure!(head.get("t").and_then(Value::as_str) == Some("ok"), "refused");
    let mut far = tokio::io::join(recv, send);
    tokio::io::copy_bidirectional(&mut tcp, &mut far).await?;
    Ok(())
}

async fn answered(port: u16) -> bool {
    matches!(timeout(PROBE, reach(port)).await, Ok(Ok(_)))
}

async fn both(port: u16) -> std::io::Result<(u16, TcpListener, Option<TcpListener>)> {
    if port != 0 && answered(port).await {
        return Err(std::io::ErrorKind::AddrInUse.into());
    }
    let four = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    let local = four.local_addr()?.port();
    match TcpListener::bind((Ipv6Addr::LOCALHOST, local)).await {
        Ok(six) => Ok((local, four, Some(six))),
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => Err(e),
        Err(_) => Ok((local, four, None)),
    }
}

async fn listen(port: u16, exact: bool) -> Result<(u16, TcpListener, Option<TcpListener>)> {
    match both(port).await {
        Ok(l) => return Ok(l),
        Err(e) if exact => return Err(e).context("port in use"),
        Err(_) => {}
    }
    for _ in 0..8 {
        if let Ok(l) = both(0).await {
            return Ok(l);
        }
    }
    Err(anyhow!("no free port"))
}

async fn next(four: &TcpListener, six: &Option<TcpListener>) -> std::io::Result<TcpStream> {
    let Some(six) = six else { return four.accept().await.map(|(t, _)| t) };
    tokio::select! {
        got = four.accept() => got.map(|(t, _)| t),
        got = six.accept() => got.map(|(t, _)| t),
    }
}

pub async fn forward(s: &Arc<Shared>, peer: &str, port: u16, exact: bool) -> Result<u16> {
    let conn = s.peers.lock().await.get(peer).map(|(_, c)| c.clone()).ok_or_else(|| anyhow!("not connected"))?;
    let key = (peer.to_string(), port);
    if let Some(f) = s.ports.open.lock().unwrap().get(&key) {
        if f.conn == conn.stable_id() && !f.task.is_finished() && (!exact || f.local == port) {
            return Ok(f.local);
        }
    }
    let (local, four, six) = listen(port, exact).await?;
    let stable = conn.stable_id();
    let shared = s.clone();
    let mine = key.clone();
    let task = tokio::spawn(async move {
        let mut jobs = JoinSet::new();
        let closed = conn.closed();
        tokio::pin!(closed);
        loop {
            tokio::select! {
                _ = &mut closed => break,
                got = next(&four, &six) => match got {
                    Ok(tcp) => {
                        let conn = conn.clone();
                        jobs.spawn(async move {
                            let _ = through(conn, port, tcp).await;
                        });
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                },
                Some(_) = jobs.join_next(), if !jobs.is_empty() => {}
            }
        }
        let was = {
            let mut open = shared.ports.open.lock().unwrap();
            let was = open.get(&mine).is_some_and(|f| f.local == local && f.conn == stable);
            if was {
                open.remove(&mine);
            }
            was
        };
        if was {
            shared.emit(json!({ "ev": "forward-end", "peer": mine.0, "port": port }));
        }
    });
    s.ports.open.lock().unwrap().insert(key, Forward { local, conn: stable, task: task.abort_handle() });
    Ok(local)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{tests::{dev, shared}, Remote, ALPN};
    use iroh::{endpoint::presets, protocol::Router, Endpoint, EndpointAddr, RelayMode};
    use std::path::Path;
    use tokio::sync::mpsc;

    async fn endpoint() -> Endpoint {
        Endpoint::builder(presets::Minimal)
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await
            .unwrap()
    }

    async fn echo() -> u16 {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut t, _)) = l.accept().await {
                tokio::spawn(async move {
                    let (mut r, mut w) = t.split();
                    let _ = tokio::io::copy(&mut r, &mut w).await;
                });
            }
        });
        port
    }

    async fn said(local: u16, text: &[u8]) -> Vec<u8> {
        let mut t = TcpStream::connect((Ipv4Addr::LOCALHOST, local)).await.unwrap();
        let _ = t.write_all(text).await;
        let _ = t.shutdown().await;
        let mut out = Vec::new();
        let _ = timeout(Duration::from_secs(15), t.read_to_end(&mut out)).await.unwrap();
        out
    }

    struct Pair {
        host: Arc<Shared>,
        near: Arc<Shared>,
        peer: String,
        conn: Connection,
        id: u64,
        ends: mpsc::UnboundedReceiver<Value>,
        _keep: (Router, Endpoint, SendStream, RecvStream),
    }

    async fn pair() -> Pair {
        let (there, here) = (endpoint().await, endpoint().await);
        let (host, _) = shared(vec![dev(&here.id().to_string())], Path::new("/nowhere"));
        let (near, ends) = shared(vec![], Path::new("/nowhere"));
        let at = there.bound_sockets()[0];
        let peer = there.id();
        let router = Router::builder(there).accept(ALPN, Remote(host.clone())).spawn();
        let conn = here.connect(EndpointAddr::new(peer).with_ip_addr(at), ALPN).await.unwrap();
        let (mut send, mut recv) = conn.open_bi().await.unwrap();
        send.write_all(b"{\"t\":\"hello\",\"name\":\"Air\"}\n").await.unwrap();
        let mut ok = [0u8; 11];
        recv.read_exact(&mut ok).await.unwrap();
        assert_eq!(&ok, b"{\"t\":\"ok\"}\n");
        let (tx, _) = mpsc::unbounded_channel();
        near.peers.lock().await.insert(peer.to_string(), (tx, conn.clone()));
        let id = loop {
            if let Some(id) = host.conns.lock().await.keys().next().copied() {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        Pair { host, near, peer: peer.to_string(), conn, id, ends, _keep: (router, here, send, recv) }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_allowed_port_is_carried_and_ends_with_the_connection() {
        let mut p = pair().await;
        let port = echo().await;
        p.host.ports.allow(p.id, port);
        let local = forward(&p.near, &p.peer, port, false).await.unwrap();
        assert_ne!(local, port);
        assert_eq!(forward(&p.near, &p.peer, port, false).await.unwrap(), local);
        assert_eq!(said(local, b"hello").await, b"hello");
        let big = vec![7u8; 3 << 20];
        assert_eq!(said(local, &big).await, big);
        let (a, b) = tokio::join!(said(local, b"one"), said(local, b"two"));
        assert_eq!((a.as_slice(), b.as_slice()), (b"one".as_slice(), b"two".as_slice()));
        p.conn.close(0u32.into(), b"bye");
        let end = timeout(Duration::from_secs(5), p.ends.recv()).await.unwrap().unwrap();
        assert_eq!(end, json!({ "ev": "forward-end", "peer": p.peer, "port": port }));
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, local)).await.is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_port_the_app_has_not_allowed_carries_nothing() {
        let p = pair().await;
        let port = echo().await;
        p.host.ports.allow(p.id + 1, port);
        let local = forward(&p.near, &p.peer, port, false).await.unwrap();
        assert!(said(local, b"hello").await.is_empty());
        p.host.ports.allow(p.id, port);
        assert_eq!(said(local, b"hello").await, b"hello");
        p.host.ports.forget(p.id);
        assert!(said(local, b"hello").await.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_same_number_is_used_when_free_and_asked_for_when_it_must_be() {
        let p = pair().await;
        let taken = echo().await;
        assert!(forward(&p.near, &p.peer, taken, true).await.is_err());
        let free = {
            let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            l.local_addr().unwrap().port()
        };
        assert_eq!(forward(&p.near, &p.peer, free, true).await.unwrap(), free);
        p.near.ports.close(&p.peer, free);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, free)).await.is_err());
        assert!(forward(&p.near, "nobody", free, false).await.is_err());
    }

    #[test]
    fn a_port_is_a_real_port() {
        assert_eq!(port_of(&json!({ "port": 3000 })), Some(3000));
        for v in [json!({}), json!({ "port": 0 }), json!({ "port": 65536 }), json!({ "port": "80" }), json!({ "port": -1 })] {
            assert_eq!(port_of(&v), None);
        }
    }
}

type PeerFn = (host: string, d: Record<string, unknown>) => void;
const peerKinds = new Map<string, Set<PeerFn>>();
export const onPeerKind = (kind: string, f: PeerFn) => void peerKinds.set(kind, (peerKinds.get(kind) ?? new Set<PeerFn>()).add(f));
export const hearPeer = (kind: string, host: string, d: Record<string, unknown>) => peerKinds.get(kind)?.forEach((f) => f(host, d));

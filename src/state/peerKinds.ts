type PeerFn = (host: string, d: Record<string, unknown>) => void;
export const peerKinds = new Map<string, PeerFn>();
export const onPeerKind = (kind: string, f: PeerFn) => void peerKinds.set(kind, f);

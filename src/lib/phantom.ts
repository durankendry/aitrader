// Minimal typing for the provider Phantom injects at window.phantom.solana.
// We only use connect/disconnect and the public key: this app never asks for
// signatures, seed phrases or private keys.
export interface PhantomPublicKey {
  toString(): string;
}

export interface PhantomProvider {
  isPhantom?: boolean;
  publicKey: PhantomPublicKey | null;
  isConnected: boolean;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: PhantomPublicKey }>;
  disconnect(): Promise<void>;
  on(event: "connect" | "disconnect" | "accountChanged", handler: (arg?: PhantomPublicKey | null) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
}

declare global {
  interface Window {
    phantom?: { solana?: PhantomProvider };
  }
}

export function getPhantom(): PhantomProvider | null {
  const provider = window.phantom?.solana;
  return provider?.isPhantom ? provider : null;
}

export const PHANTOM_DOWNLOAD_URL = "https://phantom.com/download";

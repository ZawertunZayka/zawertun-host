export interface Net2FtpArtifactMetadata {
  version: string;
  sha256: string;
  allowedServers: readonly string[];
  allowedPorts: readonly number[];
  archiveExtraction: boolean;
}

const PINNED = {
  version: '1.4b',
  sha256: '5bce714d5d189f3a533bc5bab52ddea4e7fb5b792e1777b29e27fa34f54d0a12',
  allowedServers: ['sftp'],
  allowedPorts: [2222],
  archiveExtraction: false,
} as const;

export function verifyNet2FtpArtifact(metadata: Net2FtpArtifactMetadata): boolean {
  return metadata.version === PINNED.version
    && metadata.sha256 === PINNED.sha256
    && metadata.archiveExtraction === PINNED.archiveExtraction
    && metadata.allowedServers.length === PINNED.allowedServers.length
    && metadata.allowedServers.every((host, index) => host === PINNED.allowedServers[index])
    && metadata.allowedPorts.length === PINNED.allowedPorts.length
    && metadata.allowedPorts.every((port, index) => port === PINNED.allowedPorts[index]);
}

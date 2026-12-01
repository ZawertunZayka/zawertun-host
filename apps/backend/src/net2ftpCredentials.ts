import { randomBytes } from 'node:crypto';

export interface Net2FtpDockerNetworks {
  getNetwork(name: string): { inspect(): Promise<any> };
  createNetwork(spec: Record<string, unknown>): Promise<unknown>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createNet2FtpCredential(): string {
  return randomBytes(32).toString('base64url');
}

export function net2FtpNetworkNames(projectId: string): { privateName: string; ingressName: string } {
  if (!UUID_RE.test(projectId)) throw new Error('Invalid project id');
  return { privateName: `zh-n2f-${projectId}`, ingressName: `zh-n2f-in-${projectId}` };
}

export async function createNet2FtpNetworks(
  projectId: string,
  dockerApi: Net2FtpDockerNetworks,
): Promise<{ privateName: string; ingressName: string }> {
  const names = net2FtpNetworkNames(projectId);
  for (const [networkName, purpose] of [[names.privateName, 'private'], [names.ingressName, 'ingress']] as const) {
    let current: any;
    try {
      current = await dockerApi.getNetwork(networkName).inspect();
    } catch (error: any) {
      if (error?.statusCode !== 404) throw new Error('Unable to inspect Net2FTP network');
    }
    if (current) {
      if (current.Internal !== true || current.Labels?.['zawertun.project'] !== projectId || current.Labels?.['zawertun.net2ftp'] !== purpose) {
        throw new Error('Net2FTP network ownership or policy mismatch');
      }
      continue;
    }
    try {
      await dockerApi.createNetwork({
        Name: networkName,
        Internal: true,
        CheckDuplicate: true,
        Options: { 'com.docker.network.bridge.name': `zhn${purpose === 'private' ? 'p' : 'i'}${projectId.replaceAll('-', '').slice(0, 10)}` },
        Labels: { 'zawertun.project': projectId, 'zawertun.net2ftp': purpose },
      });
    } catch {
      throw new Error('Unable to create Net2FTP network');
    }
  }
  return names;
}

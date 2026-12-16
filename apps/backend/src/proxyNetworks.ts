import type Docker from 'dockerode';
import {networkMatches} from './projectRuntimeProvisioning.js';

type Client=Pick<Docker,'getContainer'|'getNetwork'>;
const infrastructure=['zh-caddy','zh-mariadb'] as const;
type Peer=typeof infrastructure[number];
const identifier=/^[0-9a-f]{64}$/;
function drift():never{
 throw Object.assign(new Error('PROJECT_NETWORK_DRIFT'),{statusCode:503});
}

async function inspectPeer(docker:Client,name:Peer){
 const info=await docker.getContainer(name).inspect();
 if(info.Name!=='/'+name||!identifier.test(info.Id)||!info.NetworkSettings?.Networks)drift();
 return info;
}

function attached(network:Docker.NetworkInspectInfo,name:Peer,container:Docker.ContainerInspectInfo){
 const endpoint=container.NetworkSettings.Networks[network.Name];
 if(endpoint&&endpoint.NetworkID!==network.Id)drift();
 const peer=network.Containers?.[container.Id];
 if(!peer){
  // Never connect a replacement to a network that still lists its predecessor.
  if(Object.values(network.Containers??{}).some(p=>p.Name===name))drift();
  return false;
 }
 if(peer.Name!==name||!identifier.test(peer.EndpointID)||endpoint?.EndpointID!==peer.EndpointID)drift();
 if(name==='zh-mariadb'&&(!Array.isArray(endpoint.Aliases)||!endpoint.Aliases.includes('database')))drift();
 return true;
}

/** Reconcile each approved project bridge once per reload. The broker validates
 * the named network. Match its current peer IDs to fresh infrastructure
 * snapshots before skipping a connect. Nothing is cached across reloads. */
export async function ensureProxyNetworks(docker:Client,projectIds:string[]){
 const caddy=await inspectPeer(docker,'zh-caddy');
 if(!projectIds.length)return caddy;
 const peers={'zh-caddy':caddy,'zh-mariadb':await inspectPeer(docker,'zh-mariadb')};
 for(const id of projectIds){
  const name='zh-net-'+id;
  const network=await docker.getNetwork(name).inspect();
  if(!networkMatches(network,name,id)||network.Labels?.['zawertun.net2ftp']!==undefined)drift();
  const missing=infrastructure.filter(peer=>!attached(network,peer,peers[peer]));
  if(!missing.length)continue;
  for(const peer of missing){
   try{
    await docker.getNetwork(network.Id).connect({Container:peers[peer].Id,
     EndpointConfig:{Aliases:peer==='zh-mariadb'?['database']:[]}});
   }catch(error){
    if(!(error instanceof Error&&error.message.includes('already exists')))throw error;
   }
  }
  // An "already exists" race is not evidence that the endpoint belongs to us.
  const current=await docker.getNetwork(name).inspect();
  if(current.Id!==network.Id||!networkMatches(current,name,id)||current.Labels?.['zawertun.net2ftp']!==undefined)drift();
  for(const peer of missing){
   const fresh=await inspectPeer(docker,peer);
   if(fresh.Id!==peers[peer].Id)drift();
   peers[peer]=fresh;
  }
  for(const peer of infrastructure)if(!attached(current,peer,peers[peer]))drift();
 }
 return peers['zh-caddy'];
}

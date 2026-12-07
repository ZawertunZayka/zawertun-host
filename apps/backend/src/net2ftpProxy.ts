const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function net2FtpProxySite(projectId:string):string|null{
 if(!UUID_RE.test(projectId))return null;
 const path=`/_net2ftp/${projectId}`;
 return `handle ${path}* {
 route {
  forward_auth backend:3000 {
   uri /api/projects/${projectId}/net2ftp/authorize
  }
  header {
   -X-Frame-Options
   X-Frame-Options "SAMEORIGIN"
  }
  reverse_proxy zh-n2f-gateway-${projectId}:8080 {
   header_up Cookie "ZHNet2Ftp={http.request.cookie.ZHNet2Ftp}"
   header_up -Authorization
   header_up -Origin
   header_up -X-Forwarded-For
   header_up -X-Forwarded-Host
   header_up -X-Forwarded-Proto
   header_up -X-Real-IP
   header_up -X-ZH-Project
  }
 }
}
`;
}

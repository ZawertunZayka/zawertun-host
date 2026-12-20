const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function net2FtpProxySite(projectId:string):string|null{
 if(!UUID_RE.test(projectId))return null;
 const path=`/_net2ftp/${projectId}`;
 const target=`zh-n2f-gateway-${projectId}:8080`;
 const key='n'+projectId.replaceAll('-','');
 // The opaque frame may fetch only immutable distribution assets without cookies.
 // A missing asset must never fall back to PHP in the upstream nginx.
 const strip=`header_up -Authorization
   header_up -Origin
   header_up -X-Forwarded-For
   header_up -X-Forwarded-Host
   header_up -X-Forwarded-Proto
   header_up -X-Real-IP
   header_up -X-ZH-Project
   header_down -Set-Cookie`;
 return `handle ${path}/* {
 route {
  header {
   X-Frame-Options "SAMEORIGIN"
   Cache-Control "no-store"
   X-Content-Type-Options nosniff
   Referrer-Policy no-referrer
  }
  @${key}assets {
   method GET HEAD
   path_regexp ^${path}/(skins/shinra|modules)/[a-zA-Z0-9_/-]+[a-zA-Z0-9_.-]*[.](js|css|gif|png|jpg|ico)$
  }
  reverse_proxy @${key}assets ${target} {
   header_up -Cookie
   header_up -X-ZH-Standalone
   header_up -X-ZH-Bridge
   ${strip}
  }
  @${key}client path ${path}/client
  handle @${key}client {
   forward_auth backend:3000 {
    uri /api/net2ftp/authorize
    copy_headers X-ZH-Bridge
   }
   reverse_proxy ${target} {
    header_up -Cookie
    header_up X-ZH-Standalone 1
    ${strip}
   }
  }
  forward_auth backend:3000 {
   uri /api/projects/${projectId}/net2ftp/authorize
  }
  reverse_proxy ${target} {
   header_up Cookie "ZHNet2Ftp={http.request.cookie.ZHNet2Ftp}"
   header_up -X-ZH-Standalone
   header_up -X-ZH-Bridge
   ${strip}
  }
 }
}
`;
}

<?php
$path=parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH);
$path=preg_replace('~^/_net2ftp/[a-z0-9-]+/~','/',$path);
if (preg_match('#^/(skins|modules)/[a-zA-Z0-9._/-]+$#',$path)&&!str_contains($path,'..')&&preg_match('/\.(js|css|gif|png|jpg|ico)$/',$path,$m)){
 header("Content-Type: ".(["css"=>"text/css","js"=>"text/javascript"][$m[1]]??"image/".$m[1]));
 if(!is_file('.'.$path)){http_response_code(404);exit;}
 readfile('.'.$path);exit;
}
if($path!=='/client' && $path!=='/'){http_response_code(404);exit;}
$_SERVER['HTTPS']='on';
$_SERVER['PHP_SELF']=$_SERVER['SCRIPT_NAME']='/_net2ftp/123e4567-e89b-42d3-a456-426614174000/index.php';
require __DIR__.'/pre.php';
require 'index.php';

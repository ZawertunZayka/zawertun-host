<?php
$cfg['Servers'][1]['AllowRoot'] = false;
$cfg['Servers'][1]['AllowNoPassword'] = false;
$cfg['Servers'][1]['hide_db'] = '^(information_schema|performance_schema|mysql|sys)$';
$cfg['LoginCookieValidity'] = 3600;
$cfg['SendErrorReports'] = 'never';

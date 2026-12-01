<?php
require __DIR__ . '/settings.defaults.inc.php';
$net2ftp_settings['default_language'] = 'pl';
$net2ftp_settings['max_filesize'] = 20 * 1024 * 1024;
$net2ftp_settings['show_ads'] = 'no';
$net2ftp_settings['check_authorization'] = 'yes';
$net2ftp_settings['error_reporting'] = 'NONE';
$net2ftp_settings['functionuse_unzip'] = 'no';
$net2ftp_settings['functionuse_zip'] = 'no';
$net2ftp_settings['functionuse_downloadzip'] = 'no';
$net2ftp_settings['functionuse_advanced'] = 'no';
$net2ftp_settings['functionuse_jupload'] = 'no';
$net2ftp_settings['use_database'] = 'no';
$net2ftp_settings['dbusername'] = '';
$net2ftp_settings['dbpassword'] = '';
$net2ftp_settings['dbname'] = '';
$sftpPassword = @file_get_contents('/run/secrets/sftp-password');
$net2ftp_settings['encryption_string'] = hash('sha256', trim((string) $sftpPassword) . ':net2ftp-form-key');
unset($sftpPassword);

<?php
declare(strict_types=1);

// Invoked by the runtime broker before publishing the new project. Never
// accept paths or DB hosts from stdin, or execute PHP from the writable mount.
if (PHP_SAPI !== 'cli') {
    exit(1);
}
ini_set('display_errors', '0');
ini_set('log_errors', '0');
ob_start(static fn() => ''); // wp_die() can output diagnostics and exit with status 0.
$installed = false;
register_shutdown_function(static function () use (&$installed): void {
    if (!$installed) {
        exit(1);
    }
    fwrite(STDOUT, "ZSTI_WP_OK\n");
});

const TEMPLATE = '/usr/local/share/zsti-wordpress';
const WEBROOT = '/var/www/html';

function checkInstall(bool $ok): void {
    if (!$ok) {
        throw new RuntimeException('WordPress installation failed');
    }
}

function copyTemplate(string $source, string $destination): void {
    foreach (new FilesystemIterator($source) as $entry) {
        checkInstall(!$entry->isLink());
        $target = $destination . '/' . $entry->getFilename();
        if ($entry->isDir()) {
            checkInstall(mkdir($target, 0755));
            copyTemplate($entry->getPathname(), $target);
        } else {
            checkInstall($entry->isFile());
            $in = fopen($entry->getPathname(), 'rb');
            $out = fopen($target, 'xb');
            checkInstall(stream_copy_to_stream($in, $out) === $entry->getSize());
            checkInstall(fflush($out) && fclose($out) && fclose($in));
        }
    }
}

try {
    $line = fgets(STDIN, 8193);
    checkInstall(is_string($line) && str_ends_with($line, "\n"));
    $job = json_decode($line, true, 4, JSON_THROW_ON_ERROR);
    unset($line);
    checkInstall(is_array($job) && count($job) === 7);
    foreach (['database', 'password', 'login', 'adminPassword', 'title', 'hostname', 'email'] as $key) {
        checkInstall(is_string($job[$key] ?? null));
    }
    checkInstall((bool) preg_match('/^p[0-9a-f]{12}x[a-z0-9]{6,16}$/D', $job['database']));
    checkInstall((bool) preg_match('/^[a-f0-9]{48}$/D', $job['password']));
    checkInstall((bool) preg_match('/^[a-z][a-z0-9_]{2,31}$/D', $job['login']));
    checkInstall((bool) preg_match('/^[!-~]{14,128}$/D', $job['adminPassword']));
    checkInstall(trim($job['title']) !== '' && strlen($job['title']) <= 240);
    checkInstall((bool) filter_var($job['hostname'], FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME));
    checkInstall((bool) filter_var($job['email'], FILTER_VALIDATE_EMAIL));
    checkInstall(realpath(WEBROOT) === WEBROOT && is_file(TEMPLATE . '/wp-settings.php'));
    foreach (new FilesystemIterator(WEBROOT) as $entry) {
        // ext4 loop volumes retain this root-owned directory at the mount root.
        checkInstall($entry->getFilename() === 'lost+found' && !$entry->isLink() && $entry->isDir() && $entry->getOwner() === 0);
    }
    checkInstall(disk_free_space(WEBROOT) >= 200 * 1024 * 1024);

    // Refuse to touch an existing installation, even if its files are missing.
    mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
    $probe = new mysqli('database', $job['database'], $job['password'], $job['database']);
    checkInstall($probe->query('SHOW TABLES')->num_rows === 0);
    $probe->close();

    $url = 'https://' . $job['hostname'];
    $options = [
        'DB_NAME' => $job['database'], 'DB_USER' => $job['database'], 'DB_PASSWORD' => $job['password'],
        'DB_HOST' => 'database', 'DB_CHARSET' => 'utf8mb4', 'DB_COLLATE' => '',
        'WP_HOME' => $url, 'WP_SITEURL' => $url, 'FORCE_SSL_ADMIN' => true,
        'WP_MEMORY_LIMIT' => '64M', 'WP_MAX_MEMORY_LIMIT' => '64M',
        'DISALLOW_FILE_MODS' => true, 'WP_HTTP_BLOCK_EXTERNAL' => true,
        'DISABLE_WP_CRON' => true, 'WP_DEBUG' => false,
    ];
    foreach (['AUTH', 'SECURE_AUTH', 'LOGGED_IN', 'NONCE'] as $name) {
        $options[$name . '_KEY'] = bin2hex(random_bytes(32));
        $options[$name . '_SALT'] = bin2hex(random_bytes(32));
    }
    $config = <<<'CONFIG'
<?php
// Public traffic is HTTPS at the gateway. Never offer browser setup.
if (defined('WP_INSTALLING') && WP_INSTALLING && PHP_SAPI !== 'cli'
    && ($_SERVER['SCRIPT_FILENAME'] ?? '') !== __DIR__ . '/wp-admin/upgrade.php') {
    http_response_code(403);
    exit;
}
$_SERVER['HTTPS'] = 'on';
$table_prefix = 'wp_';

CONFIG;
    foreach ($options as $name => $value) {
        define($name, $value);
        $config .= "define('$name', " . var_export($value, true) . ");\n";
    }
    $config .= <<<'CONFIG'
if (!defined('ABSPATH')) { define('ABSPATH', __DIR__ . '/'); }
require_once ABSPATH . 'wp-settings.php';
CONFIG;

    $_SERVER['HTTP_HOST'] = $_SERVER['SERVER_NAME'] = $job['hostname'];
    $_SERVER['HTTPS'] = 'on';
    $_SERVER['REQUEST_URI'] = $_SERVER['PHP_SELF'] = '/wp-admin/install.php';
    $_SERVER['REQUEST_METHOD'] = 'POST';
    $table_prefix = 'wp_';
    define('WP_INSTALLING', true);
    define('ABSPATH', TEMPLATE . '/');
    require ABSPATH . 'wp-settings.php';
    require ABSPATH . 'wp-admin/includes/upgrade.php';
    add_filter('pre_wp_mail', '__return_true');
    add_filter('pre_http_request', static fn() => new WP_Error('offline'));
    $title = sanitize_text_field($job['title']);
    checkInstall($title !== '' && is_email($job['email']) !== false);
    $result = wp_install($title, $job['login'], $job['email'], false, '', $job['adminPassword'], 'pl_PL');
    $admin = get_user_by('login', $job['login']);
    checkInstall(is_blog_installed() && $admin && $admin->ID === $result['user_id']);
    checkInstall(user_can($admin, 'manage_options') && wp_check_password($job['adminPassword'], $admin->user_pass));
    checkInstall(get_option('WPLANG') === 'pl_PL' && $result['url'] === $url);
    checkInstall(array_diff($wpdb->tables(), $wpdb->get_col('SHOW TABLES')) === []);

    // Exclusive creates only. The backend owns rollback of the entire new project.
    umask(0077);
    $fp = fopen(WEBROOT . '/wp-config.php', 'xb');
    checkInstall(fwrite($fp, $config) === strlen($config) && fflush($fp) && fclose($fp));
    umask(0022);
    copyTemplate(TEMPLATE, WEBROOT);
    $installed = true;
} catch (Throwable) {
    exit(1);
}

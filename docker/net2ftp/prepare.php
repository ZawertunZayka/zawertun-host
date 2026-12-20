<?php
// Apply only to the pinned distribution at image build time.
declare(strict_types=1);
function replaceOnce(string $file, string $needle, string $replacement): void {
    $source = file_get_contents($file);
    if ($source === false || substr_count($source, $needle) !== 1) {
        throw new RuntimeException("Unexpected net2ftp source in $file");
    }
    if (!file_put_contents($file, str_replace($needle, $replacement, $source))) {
        throw new RuntimeException("Cannot prepare $file");
    }
}

// phpseclib defaults to SOURCE_STRING. In 1.4b an upload otherwise stores
// the temporary filename itself instead of the selected file's contents.
replaceOnce('includes/filesystem.inc.php',
    '$success1 = $conn_id->put($remotetarget, $localsource);',
    <<<'PHP'
$success1 = !is_link($localsource) && is_file($localsource)
    && dirname(realpath($localsource)) === realpath($net2ftp_globals['application_tempdir'])
    && $conn_id->put($remotetarget, $localsource, \phpseclib3\Net\SFTP::SOURCE_LOCAL_FILE);
PHP
);

// The Polish skin must agree with the host's UTF-8 multipart form and editor.
$file = 'languages/pl.inc.php';
$text = iconv('ISO-8859-2', 'UTF-8', file_get_contents($file));
if ($text === false || !file_put_contents($file, $text)) throw new RuntimeException('Invalid Polish translation');
replaceOnce($file, '"iso-8859-2"', '"UTF-8"');

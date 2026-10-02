function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    if (!e || !e.postData || !e.postData.contents || e.postData.contents.length > 300000) {
      return output_({ok: false, code: 'bad_request'});
    }
    const data = JSON.parse(e.postData.contents);
    const expected = PropertiesService.getScriptProperties().getProperty('ZAWERTUN_BRIDGE_SECRET') || '';
    if (!constantTimeEqual_(String(data.secret || ''), expected) || expected.length < 48) {
      return output_({ok: false, code: 'unauthorized'});
    }
    const to = String(data.to || '');
    const subject = String(data.subject || '');
    const body = String(data.text || '');
    const htmlBody = String(data.html || '');
    const name = String(data.name || 'Zawertun Host').slice(0, 80);
    if (to.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to) ||
        !subject || subject.length > 150 || /[\r\n]/.test(subject) ||
        body.length > 100000 || htmlBody.length > 200000) {
      return output_({ok: false, code: 'bad_request'});
    }
    if (!lock.tryLock(5000)) return output_({ok: false, code: 'busy'});
    if (MailApp.getRemainingDailyQuota() < 1) return output_({ok: false, code: 'daily_quota'});
    MailApp.sendEmail({to: to, subject: subject, body: body, htmlBody: htmlBody, name: name});
    return output_({ok: true});
  } catch (err) {
    return output_({ok: false, code: 'send_failed'});
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function constantTimeEqual_(a, b) {
  if (!a || !b) return false;
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i % a.length) || 0) ^ (b.charCodeAt(i % b.length) || 0);
  return diff === 0;
}

function output_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

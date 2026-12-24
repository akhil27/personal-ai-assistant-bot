/**
 * Authenticated Gmail + Google Calendar + Google Drive bridge for the personal
 * assistant. Deployed as a Web App: execute as owner, access: anyone with the
 * link. Every POST must include the shared secret.
 */
const SHARED_SECRET = 'REPLACE_WITH_LONG_RANDOM_SECRET';

function doGet() {
  return json({ ok: true, service: 'email-assistant-google-bridge', capabilities: ['gmail', 'calendar', 'drive'] });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) return json({ error: 'missing body' });
    const body = JSON.parse(e.postData.contents);
    if (!body || body.secret !== SHARED_SECRET) return json({ error: 'unauthorized' });
    switch (body.action) {
      case 'listMessages': {
        const res = Gmail.Users.Messages.list('me', {
          q: body.q || '',
          maxResults: body.maxResults || 10,
        });
        return json(res);
      }
      case 'getMessage': {
        const res = Gmail.Users.Messages.get('me', body.id, { format: body.format || 'full' });
        return json(res);
      }
      case 'getThread': {
        const res = Gmail.Users.Threads.get('me', body.id, { format: body.format || 'minimal' });
        return json(res);
      }
      case 'createDraft': {
        const resource = { message: { raw: body.raw } };
        if (body.threadId) resource.message.threadId = body.threadId;
        const res = Gmail.Users.Drafts.create(resource, 'me');
        return json(res);
      }
      case 'listCalendarEvents': {
        const res = Calendar.Events.list(body.calendarId || 'primary', {
          timeMin: body.timeMin || new Date().toISOString(),
          timeMax: body.timeMax,
          maxResults: body.maxResults || 10,
          singleEvents: true,
          orderBy: 'startTime',
        });
        return json(res);
      }
      case 'listDriveFiles': {
        const res = Drive.Files.list({
          q: body.q || 'trashed = false',
          pageSize: body.maxResults || 10,
          orderBy: 'modifiedTime desc',
          fields: 'files(id,name,mimeType,modifiedTime,webViewLink,owners(displayName,emailAddress),shared,trashed)',
        });
        return json(res);
      }
      default:
        return json({ error: 'unknown action: ' + body.action });
    }
  } catch (err) {
    return json({ error: String(err && err.message ? err.message : err) });
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

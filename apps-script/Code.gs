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
      case 'listMailbox': {
        const max = Math.min(body.maxResults || 25, 100);
        const list = Gmail.Users.Messages.list('me', {
          q: body.q || '',
          maxResults: max,
        });
        const messages = (list.messages || []).map(function (m) {
          try {
            return Gmail.Users.Messages.get('me', m.id, {
              format: 'metadata',
              metadataHeaders: ['From', 'To', 'Subject', 'Date'],
            });
          } catch (err) {
            return { id: m.id, threadId: m.threadId, payload: { headers: [] } };
          }
        });
        return json({
          messages: messages,
          resultSizeEstimate: list.resultSizeEstimate,
          nextPageToken: list.nextPageToken,
        });
      }
      case 'getMessages': {
        const ids = (body.ids || []).slice(0, 40);
        const messages = [];
        ids.forEach(function (id) {
          try {
            messages.push(Gmail.Users.Messages.get('me', id, { format: body.format || 'full' }));
          } catch (err) {
            // skip individual failures
          }
        });
        return json({ messages: messages });
      }
      case 'mailboxStats': {
        const stats = {};
        [['inbox', 'INBOX'], ['sent', 'SENT'], ['drafts', 'DRAFT']].forEach(function (pair) {
          const label = Gmail.Users.Labels.get('me', pair[1]);
          stats[pair[0]] = {
            total: label.messagesTotal || 0,
            unread: label.messagesUnread || 0,
            threads: label.threadsTotal || 0,
          };
        });
        return json(stats);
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

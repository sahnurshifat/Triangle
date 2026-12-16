import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

// Sends one Web Push per device for a single notification row.
// Called by a database trigger (pg_net) and protected by a shared secret kept in public.push_config.
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const { data: rows } = await db.from('push_config').select('key,value');
  const c: Record<string, string> = Object.fromEntries((rows ?? []).map((r) => [r.key, r.value]));
  if (!c.webhook_secret || req.headers.get('x-webhook-secret') !== c.webhook_secret) {
    return new Response('Unauthorized', { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  if (!body.id) return new Response('Missing id', { status: 400 });

  const { data: n } = await db.from('notifications').select('id,user_id,title,body,link').eq('id', body.id).maybeSingle();
  if (!n) return new Response('Notification not found', { status: 404 });

  const { data: subs } = await db.from('push_subscriptions').select('id,endpoint,p256dh,auth').eq('user_id', n.user_id);
  if (!subs || !subs.length) return Response.json({ sent: 0, removed: 0, note: 'no devices' });

  webpush.setVapidDetails(c.vapid_subject, c.vapid_public, c.vapid_private);
  const payload = JSON.stringify({ title: n.title, body: n.body ?? '', url: n.link ?? './', tag: n.id });

  let sent = 0, removed = 0, failed = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 86400, urgency: 'high' },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        await db.from('push_subscriptions').delete().eq('id', s.id);
        removed++;
      } else {
        failed++;
        console.error('push failed', code, (e as { body?: string }).body);
      }
    }
  }));
  return Response.json({ sent, removed, failed });
});

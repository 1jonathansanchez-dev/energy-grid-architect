/**
 * Lemon Squeezy Webhook — Energy Grid Architect
 * Uses native fetch (Node 18+) — zero npm dependencies
 *
 * Set these in Netlify > Site settings > Environment variables:
 *   LEMON_WEBHOOK_SECRET   from Lemon Squeezy > Settings > Webhooks > Secret
 *   SUPABASE_URL           https://knjvqifslqtusrzfncvy.supabase.co
 *   SUPABASE_SERVICE_KEY   service_role key from Supabase > Settings > API
 *   PACK1_VARIANT_ID       Explorer Pack variant ID number
 *   PACK2_VARIANT_ID       Engineer Pack variant ID number
 */
 
const crypto = require('crypto');
 
async function supaRest(url, key, method, path, body) {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      'apikey': key,
      'Authorization': `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=minimal,resolution=merge-duplicates'
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
 
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method not allowed' };
  }
 
  // ── 1. Verify Lemon Squeezy signature ─────────────────────────
  const secret    = process.env.LEMON_WEBHOOK_SECRET;
  const signature = event.headers['x-signature'];
 
  if (!secret || !signature) {
    return { statusCode: 401, body: 'Unauthorised' };
  }
 
  const digest = crypto
    .createHmac('sha256', secret)
    .update(event.body)
    .digest('hex');
 
  if (digest !== signature) {
    console.warn('[webhook] Invalid signature — rejected');
    return { statusCode: 401, body: 'Invalid signature' };
  }
 
  // ── 2. Parse payload ───────────────────────────────────────────
  let payload;
  try { payload = JSON.parse(event.body); }
  catch { return { statusCode: 400, body: 'Bad JSON' }; }
 
  const eventName  = payload.meta?.event_name;
  const attributes = payload.data?.attributes;
  const orderId    = String(payload.data?.id || '');
  const customData = payload.meta?.custom_data || {};
 
  // Only handle paid orders
  if (eventName !== 'order_created' || attributes?.status !== 'paid') {
    return { statusCode: 200, body: 'Ignored' };
  }
 
  const buyerEmail = (attributes?.user_email || '').toLowerCase().trim();
  const variantId  = String(attributes?.first_order_item?.variant_id || '');
  const customPack = customData?.pack || null;
 
  if (!buyerEmail) {
    return { statusCode: 400, body: 'Missing email' };
  }
 
  // ── 3. Determine which pack was purchased ──────────────────────
  let pack = customPack; // from checkout[custom][pack] in the buy URL
  if (!pack) {
    // Fallback: match by variant ID
    if (variantId === String(process.env.PACK1_VARIANT_ID)) pack = 'pack1';
    if (variantId === String(process.env.PACK2_VARIANT_ID)) pack = 'pack2';
  }
 
  if (!pack) {
    console.log(`[webhook] Unknown variant: ${variantId}`);
    return { statusCode: 200, body: 'Unknown variant' };
  }
 
  const SUPA_URL = process.env.SUPABASE_URL;
  const SUPA_KEY = process.env.SUPABASE_SERVICE_KEY;
 
  // ── 4. Always write to pending_purchases ──────────────────────
  // This works even if buyer has no account yet
  try {
    await supaRest(SUPA_URL, SUPA_KEY, 'POST', 'pending_purchases', {
      email:          buyerEmail,
      pack:           pack,
      lemon_order_id: orderId,
      purchased_at:   new Date().toISOString()
    });
    console.log(`[webhook] Pending purchase saved: ${buyerEmail} -> ${pack}`);
  } catch (e) {
    console.error('[webhook] pending_purchases error:', e.message);
  }
 
  // ── 5. If buyer has an account, link purchase immediately ──────
  try {
    const players = await supaRest(
      SUPA_URL, SUPA_KEY, 'GET',
      `players?email=eq.${encodeURIComponent(buyerEmail)}&select=id&limit=1`,
      null
    );
 
    if (players?.length > 0) {
      await supaRest(SUPA_URL, SUPA_KEY, 'POST', 'purchases', {
        player_id:      players[0].id,
        pack:           pack,
        lemon_order_id: orderId,
        purchased_at:   new Date().toISOString()
      });
      console.log(`[webhook] Purchase linked to account: ${buyerEmail} -> ${pack}`);
    } else {
      console.log(`[webhook] No account for ${buyerEmail} — purchase pending until signup`);
    }
  } catch (e) {
    console.error('[webhook] purchases error:', e.message);
  }
 
  return { statusCode: 200, body: 'OK' };
};

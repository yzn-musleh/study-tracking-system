// "Sign in with ChatGPT": lessons are generated on the parent's ChatGPT plan
// instead of a paid API key. This is OpenAI's flow for open-source apps that
// run on the user's own machine (https://developers.openai.com/siwc):
//   1. OAuth + PKCE against auth.openai.com, redirecting to a loopback address.
//      The first sign-in uses the placeholder client "dynamic_agent_client";
//      OpenAI hands back a real client id on the callback, which we keep.
//   2. Model requests go to the Responses API with the user's access token,
//      always with store:false and stream:true. Text input only.
import { createHash, randomBytes } from 'node:crypto';
import { setting, setSetting } from './db.js';

const ISSUER = process.env.OPENAI_AUTH_ISSUER || 'https://auth.openai.com';
const API = process.env.OPENAI_API_BASE || 'https://api.openai.com/v1';
const RESOURCE = 'https://api.openai.com/v1';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const PORT = Number(process.env.PORT || 8787);
// OpenAI only accepts a loopback redirect, so sign-in happens on the machine that runs Hassala.
export const REDIRECT_URI = `http://127.0.0.1:${PORT}/auth/callback`;

const FRIENDLY = {
  subscription_sharing_user_not_eligible: 'This ChatGPT account cannot share its plan with apps (a paid plan is needed).',
  subscription_sharing_usage_limit_exceeded: 'The ChatGPT plan limit for this app was reached. Check the app limit in ChatGPT Settings, or try later.',
  subscription_sharing_unsupported_capability: 'ChatGPT plan sharing does not support this kind of request.',
  model_not_found: 'That model is not available on this ChatGPT plan. Pick another one in Settings.',
  invalid_grant: 'The ChatGPT connection expired. Connect again.',
  access_denied: 'Sign-in was cancelled.',
};

export class ChatGPTError extends Error {
  constructor(code, message) { super(message || FRIENDLY[code] || `ChatGPT error: ${code}`); this.code = code; }
}

function errorFrom(body, status) {
  const e = body?.error;
  const code = (typeof e === 'string' ? e : e?.code || e?.type) || body?.code || `http_${status}`;
  return new ChatGPTError(code, FRIENDLY[code] || (typeof e === 'object' && e?.message) || body?.error_description);
}

let discoveryCache;
async function discovery() {
  if (!discoveryCache) {
    const res = await fetch(`${ISSUER}/.well-known/openid-configuration`);
    if (!res.ok) throw new ChatGPTError('discovery_failed', 'Could not reach ChatGPT sign-in.');
    discoveryCache = await res.json();
  }
  return discoveryCache;
}

const pending = new Map(); // state -> { verifier, at }

export async function startSignIn() {
  const conn = setting('chatgpt');
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  pending.clear();
  pending.set(state, { verifier, at: Date.now() });
  const url = new URL((await discovery()).authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: conn?.clientId || 'dynamic_agent_client',
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce: randomBytes(16).toString('base64url'),
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  if (!conn?.clientId) url.searchParams.set('agent_name_hint', 'Hassala');
  return url.toString();
}

async function token(params) {
  const res = await fetch((await discovery()).token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw errorFrom(body, res.status);
  return body;
}

const claims = (jwt) => {
  try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()); } catch { return {}; }
};

function save(prev, data, clientId) {
  const conn = {
    clientId,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || prev?.refreshToken,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    scopes: data.scope || prev?.scopes || '',
    email: (data.id_token && claims(data.id_token).email) || prev?.email || '',
    model: prev?.model || null,
  };
  setSetting('chatgpt', conn);
  return conn;
}

/** Handles the browser coming back from ChatGPT. `query` is the callback's query string. */
export async function finishSignIn(query) {
  const p = pending.get(query.state);
  pending.delete(query.state);
  if (!p || Date.now() - p.at > 15 * 60_000) throw new ChatGPTError('bad_state', 'This sign-in link expired. Start again from Settings.');
  if (query.error) throw errorFrom({ error: query.error }, 400);
  const prev = setting('chatgpt');
  const clientId = query.client_id || prev?.clientId;
  if (!query.code || !clientId || clientId === 'dynamic_agent_client') {
    throw new ChatGPTError('registration_incomplete', 'ChatGPT did not finish registering the app. Try again.');
  }
  setSetting('chatgpt', { ...(prev || {}), clientId }); // keep the issued id even if the exchange fails
  const data = await token({
    grant_type: 'authorization_code', client_id: clientId, code: query.code,
    code_verifier: p.verifier, redirect_uri: REDIRECT_URI, resource: RESOURCE,
  });
  if (!data.access_token) throw new ChatGPTError('no_token', 'ChatGPT did not return credentials. Try again.');
  return save(prev, data, clientId);
}

let refreshing;
async function accessToken() {
  const conn = setting('chatgpt');
  if (!conn?.accessToken) throw new ChatGPTError('not_connected', 'ChatGPT is not connected yet.');
  if (conn.expiresAt - Date.now() > 60_000) return conn.accessToken;
  if (!conn.refreshToken) throw new ChatGPTError('invalid_grant');
  // Refresh tokens rotate, so only one refresh may run at a time.
  refreshing ??= token({
    grant_type: 'refresh_token', client_id: conn.clientId, refresh_token: conn.refreshToken, resource: RESOURCE,
  }).then((data) => save(conn, data, conn.clientId)).finally(() => { refreshing = undefined; });
  return (await refreshing).accessToken;
}

export function status() {
  const c = setting('chatgpt');
  return {
    connected: !!c?.accessToken,
    email: c?.email || '',
    model: process.env.OPENAI_MODEL || c?.model || null,
    planUsage: !!c?.scopes?.includes('chatgpt.tokens.use.direct'),
  };
}

export function disconnect() {
  const c = setting('chatgpt');
  setSetting('chatgpt', c?.clientId ? { clientId: c.clientId } : null);
}

export function setModel(model) {
  setSetting('chatgpt', { ...setting('chatgpt'), model });
}

export async function listModels() {
  const res = await fetch(`${API}/models`, { headers: { authorization: `Bearer ${await accessToken()}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw errorFrom(body, res.status);
  // Plan sharing returns { models: [{ slug, display_name, visibility }] }; the normal API returns { data: [{ id }] }.
  const list = body.models
    ? body.models.filter((m) => m.visibility === 'list').map((m) => ({ id: m.slug, name: m.display_name }))
    : (body.data || []).map((m) => ({ id: m.id, name: m.id }));
  return list;
}

async function model() {
  const chosen = status().model;
  if (chosen) return chosen;
  const first = (await listModels())[0];
  if (!first) throw new ChatGPTError('model_not_found');
  setModel(first.id);
  return first.id;
}

/** One model call. Returns the full text of the answer. */
export async function respond(instructions, input) {
  const res = await fetch(`${API}/responses`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await accessToken()}`,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model: await model(), instructions, input: [{ role: 'user', content: input }], store: false, stream: true,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok || !res.body) throw errorFrom(await res.json().catch(() => ({})), res.status);

  let text = '', buffer = '', done = false;
  const handle = (block) => {
    const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    if (!data || data === '[DONE]') return;
    let ev;
    try { ev = JSON.parse(data); } catch { return; }
    if (ev.type === 'response.output_text.delta') text += ev.delta || '';
    else if (ev.type === 'response.completed') done = true;
    else if (ev.type === 'response.failed' || ev.type === 'error') throw errorFrom(ev.response || ev, res.status);
    else if (ev.type === 'response.incomplete') throw new ChatGPTError('incomplete', 'ChatGPT stopped before finishing. Try again.');
  };
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
    let i;
    while ((i = buffer.indexOf('\n\n')) >= 0) { handle(buffer.slice(0, i)); buffer = buffer.slice(i + 2); }
  }
  if (buffer.trim()) handle(buffer);
  if (!done) throw new ChatGPTError('interrupted', 'The connection to ChatGPT was interrupted. Try again.');
  return text;
}

/* Monocross Account: sign in, connected games and disconnect. Uses /api/v1 and Supabase Auth. */
(() => {
  'use strict';

  const SESSION_KEY = 'mc-app-session';
  const state = { config: null, session: null, notice: '' };
  const $ = selector => document.querySelector(selector);
  const view = $('#view');

  // Children are added as text nodes, never as HTML.
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs || {})) {
      if (name === 'class') node.className = value;
      else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value);
    }
    node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
    return node;
  }

  function toast(message, kind = 'info') {
    if (window.MCUI) { window.MCUI.toast(message, kind === 'error' ? 'err' : kind); return; }
    const node = el('div', { class: `toast toast-${kind}`, role: 'status' }, message);
    $('#toasts').append(node);
    setTimeout(() => node.remove(), 4200);
  }

  function saveSession(session) {
    state.session = session;
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(SESSION_KEY);
  }

  function sessionFrom(data) {
    return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000 };
  }

  async function authRequest(path, body, options = {}) {
    const headers = { apikey: state.config.publishableKey, 'Content-Type': 'application/json' };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const response = await fetch(`${state.config.supabaseUrl}${path}`, { method: 'POST', headers, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error_description || data.msg || data.message || 'Something went wrong. Try again.');
    return data;
  }

  async function refreshSession() {
    if (!state.session) return false;
    try {
      const data = await authRequest('/auth/v1/token?grant_type=refresh_token', { refresh_token: state.session.refresh_token });
      saveSession(sessionFrom(data));
      return true;
    } catch (err) {
      saveSession(null);
      return false;
    }
  }

  async function api(path, options = {}) {
    if (state.session && state.session.expires_at - Date.now() < 60000) await refreshSession();
    const send = () => fetch(`/api/v1/${path}`, {
      method: options.method || 'GET',
      headers: state.session ? { Authorization: `Bearer ${state.session.access_token}` } : {},
    });
    let response = await send();
    if (response.status === 401 && state.session && await refreshSession()) response = await send();
    if (response.status === 401) {
      saveSession(null);
      const error = new Error('Your session ended. Sign in again.');
      error.signedOut = true;
      throw error;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error && data.error.message ? data.error.message : 'Something went wrong. Try again.');
    return data;
  }

  function setNav(name) {
    document.querySelectorAll('[data-view]').forEach(link => {
      if (link.dataset.view === name) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  const formatDate = iso => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

  function renderSignIn(mode = 'signin') {
    const signUp = mode === 'signup';
    const error = el('p', { class: 'auth-error', role: 'alert' }, state.notice);
    state.notice = '';
    const submit = el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, signUp ? 'Create account' : 'Sign in');
    const form = el('form', {
      class: 'auth glass',
      onsubmit: async event => {
        event.preventDefault();
        const data = new FormData(form);
        submit.disabled = true;
        error.textContent = '';
        try {
          const result = await authRequest(signUp ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password', {
            email: String(data.get('email')).trim(),
            password: String(data.get('password')),
          });
          if (result.access_token) {
            saveSession(sessionFrom(result));
            return route();
          }
          toast('Check your email to confirm your account, then sign in.', 'info');
          return renderSignIn('signin');
        } catch (err) {
          error.textContent = err.message;
          submit.disabled = false;
        }
      },
    },
      el('h1', { class: 'view-title' }, signUp ? 'Create your account' : 'Sign in'),
      el('p', { class: 'view-lead' }, 'Use your Monocross Studios account to manage the games you connected.'),
      el('label', { class: 'field' }, el('span', null, 'Email'), el('input', { name: 'email', type: 'email', autocomplete: 'email', required: '' })),
      el('label', { class: 'field' }, el('span', null, 'Password'), el('input', { name: 'password', type: 'password', minlength: '8', required: '', autocomplete: signUp ? 'new-password' : 'current-password' })),
      error,
      submit,
      el('button', { class: 'btn btn-secondary', type: 'button', onclick: () => renderSignIn(signUp ? 'signin' : 'signup') }, signUp ? 'I already have an account' : 'Create an account'));
    view.replaceChildren(form);
  }

  function askDisconnect(game) {
    const text = `${game.name} stops working on this account until you connect it again.`;
    if (window.MCUI) {
      window.MCUI.confirm({ title: 'Disconnect this game?', text, label: 'Disconnect', danger: true })
        .then(ok => { if (ok) disconnectGame(game.clientId); });
      return;
    }
    const dialog = $('#confirm');
    dialog.dataset.clientId = game.clientId;
    $('#confirmText').textContent = text;
    dialog.showModal();
  }

  async function disconnectGame(clientId, button) {
    if (button) {
      if (window.MCUI) window.MCUI.busy(button, true);
      else button.disabled = true;
    }
    try {
      await api(`account/connections/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
      toast('Game disconnected.', 'ok');
      route();
      return true;
    } catch (err) {
      toast(err.message, 'error');
      return false;
    } finally {
      if (button) {
        if (window.MCUI) window.MCUI.busy(button, false);
        else button.disabled = false;
      }
    }
  }

  async function renderGames() {
    setNav('games');
    view.replaceChildren(el('p', { class: 'view-lead' }, 'Loading your games…'));
    const { connections = [] } = await api('account/connections');
    const head = el('header', { class: 'view-head' }, el('div', null,
      el('h1', { class: 'view-title' }, 'Connected games'),
      el('p', { class: 'view-lead' }, connections.length ? `${connections.length} connected` : 'Nothing connected yet')));
    if (!connections.length) {
      view.replaceChildren(head, el('div', { class: 'empty glass' },
        el('h2', null, 'No games connected'),
        el('p', null, 'Open a Monocross game and choose Connect account. It will show up here.')));
      return;
    }
    view.replaceChildren(head, el('ul', { class: 'game-list' }, connections.map(game => el('li', { class: 'conn glass' },
      el('div', { class: 'conn-info' }, el('strong', null, game.name), el('span', null, `Connected ${formatDate(game.connectedAt)}`)),
      el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => askDisconnect(game) }, 'Disconnect')))));
  }

  function signOut() {
    const token = state.session && state.session.access_token;
    if (token && state.config) authRequest('/auth/v1/logout', null, { token }).catch(() => {});
    saveSession(null);
    route();
  }

  async function renderAccount() {
    setNav('account');
    const me = await api('account');
    view.replaceChildren(
      el('header', { class: 'view-head' }, el('div', null,
        el('h1', { class: 'view-title' }, 'Account'),
        el('p', { class: 'view-lead' }, 'Your Monocross Studios sign-in.'))),
      el('dl', { class: 'facts glass' },
        el('dt', null, 'Email'), el('dd', null, me.email || 'Not shared'),
        el('dt', null, 'Account ID'), el('dd', { class: 'mono' }, me.id)),
      el('button', { class: 'btn btn-secondary', type: 'button', onclick: signOut }, 'Sign out'));
  }

  async function route() {
    $('#side').hidden = !state.session;
    if (!state.session) return renderSignIn('signin');
    try {
      await (location.hash === '#account' ? renderAccount() : renderGames());
    } catch (err) {
      if (err.signedOut) {
        state.notice = err.message;
        return renderSignIn('signin');
      }
      view.replaceChildren(el('p', { class: 'view-lead', role: 'alert' }, err.message));
    }
  }

  async function init() {
    $('#confirmCancel').addEventListener('click', () => $('#confirm').close());
    $('#confirmYes').addEventListener('click', async () => {
      const dialog = $('#confirm');
      const button = $('#confirmYes');
      const ok = await disconnectGame(dialog.dataset.clientId, button);
      if (ok) dialog.close();
    });
    window.addEventListener('hashchange', route);
    try {
      state.config = await api('config');
    } catch (err) {
      view.replaceChildren(el('p', { class: 'view-lead', role: 'alert' }, 'The app is not available right now. Try again later.'));
      return;
    }
    try {
      state.session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    } catch (err) {
      state.session = null;
    }
    route();
  }

  init();
})();

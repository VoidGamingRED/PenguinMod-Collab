// Name: Collab
// ID: pmcollab
// Description: Build PenguinMod projects together in real time, directly between browsers.
// License: MIT
//
// Must run unsandboxed. See the "Config" section to set the address you host this file at.

(function (Scratch) {
'use strict';

const EXT_ID = 'pmcollab';

if (!Scratch.extensions.unsandboxed) {
    // A sandboxed copy cannot reach the editor, so say what to do instead of failing silently.
    Scratch.extensions.register({
        getInfo: () => ({
            id: EXT_ID, name: 'Collab', color1: '#00E6FF', color2: '#00B8CC', color3: '#008FA3',
            blocks: [
                {blockType: 'label', text: 'Collab is blocked by the sandbox.'},
                {blockType: 'label', text: 'Add it from a file and turn on'},
                {blockType: 'label', text: '"Run extension without sandbox".'}
            ]
        })
    });
    return;
}

const vm = Scratch.vm;
const runtime = vm.runtime;
const extMgr = vm.extensionManager;

// Importing the file a second time hands back the copy that is already running.
const INSTANCE = Symbol.for('penguinmod.collab.instance');
if (vm[INSTANCE]) {
    vm[INSTANCE].onSecondImport();
    Scratch.extensions.register(vm[INSTANCE].extension);
    return;
}

/* ------------------------------------------------------------------ Config */

const CONFIG = {
    // Put the public https address of this file here so invite links can load it for your friends.
    // When the extension itself was loaded from an https address, that address is used instead.
    HOSTED_URL: '',
    EDITOR_URL: 'https://studio.penguinmod.com/editor.html',
    PEERJS: {
        urls: [
            'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
            'https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js'
        ],
        integrity: 'sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu'
    },
    AUTOSAVE_MS: 5 * 60 * 1000,
    MAX_AUTO_BACKUPS: 12,
    MAX_MANUAL_BACKUPS: 30,
    CHAT_LIMIT: 1000,
    CHAT_HISTORY: 200,
    MAX_PEERS: 24
};

const PROTO = 1;
const VERSION = '1.0.0';
const ACCENT = '#00E6FF';
const PFP_COLORS = ['#FF0040', '#FFA600', '#FBFF00', '#00FF99', '#00AAFF', '#EE00FF'];
const UID_VAR = 'pmcollab_project_uid';
const UID_VAR_NAME = 'collab project id';
const PFP_URL = 'https://projects.penguinmod.com/api/v1/users/getpfp?username=';
const ALIAS_RE = /^\S{3,25}$/;
const DEFAULT_SETTINGS = {
    chat: true, allowExt: false, allowSave: false, allowLoad: false, allowImport: false, offlineEdit: false, pass: null
};

/* ------------------------------------------------------------------ Utilities */

const enc = new TextEncoder();
const dec = new TextDecoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const str = (v, max = 200) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v)).slice(0, max);
const warn = (...a) => console.warn('[Collab]', ...a);

const randBytes = n => crypto.getRandomValues(new Uint8Array(n));
const b64u = bytes => {
    let s = '';
    const u = new Uint8Array(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes);
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = s => {
    const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/'));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
};
const rid = (n = 9) => b64u(randBytes(n));
const sha256 = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newProjectId = () => {
    const c = [...randBytes(12)].map(b => BASE32[b & 31]).join('');
    return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
};
const PID_RE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const CODE_RE = /([0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})\.([\w-]{16,40})\.([\w-]{16})/;
const makeCode = r => `${r.pid}.${r.key}.${r.fp}`;
const parseCode = text => {
    let s = String(text || '').trim();
    try { s = decodeURIComponent(s); } catch (e) { /* not encoded */ }
    const m = CODE_RE.exec(s);
    return m ? {pid: m[1], key: m[2], fp: m[3]} : null;
};

/** JSON with sorted keys, so the same value always gives the same text. */
const stable = v => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
};

/** Two independent 32-bit hashes of a string. */
const hash2 = s => {
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        a = Math.imul(a ^ c, 2654435761);
        b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return [a >>> 0, b >>> 0];
};

class Emitter {
    constructor () { this._l = new Map(); }
    on (t, f) { if (!this._l.has(t)) this._l.set(t, new Set()); this._l.get(t).add(f); return () => this.off(t, f); }
    off (t, f) { const s = this._l.get(t); if (s) s.delete(f); }
    emit (t, ...a) { const s = this._l.get(t); if (s) for (const f of [...s]) { try { f(...a); } catch (e) { console.error('[Collab]', e); } } }
}

const gzip = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const gunzip = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

const withTimeout = (p, ms, msg) => {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg || 'Timed out')), ms); })]).finally(() => clearTimeout(t));
};
const ago = t => {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
};
const fmtSize = n => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/* ------------------------------------------------------------------ Local storage */

const DB = {
    mem: {kv: new Map(), backups: new Map()},
    open () {
        if (!this._p) {
            this._p = new Promise(resolve => {
                try {
                    const r = indexedDB.open('penguinmod-collab', 1);
                    r.onupgradeneeded = () => {
                        r.result.createObjectStore('kv');
                        r.result.createObjectStore('backups');
                    };
                    r.onsuccess = () => resolve(r.result);
                    r.onerror = () => resolve(null);
                    r.onblocked = () => resolve(null);
                } catch (e) { resolve(null); }
            });
        }
        return this._p;
    },
    async run (store, mode, fn) {
        const db = await this.open();
        if (!db) return undefined;
        return new Promise((resolve, reject) => {
            const tx = db.transaction(store, mode);
            const req = fn(tx.objectStore(store));
            tx.oncomplete = () => resolve(req && req.result);
            tx.onabort = tx.onerror = () => reject(tx.error || new Error('Storage failed'));
        });
    },
    async get (store, key) { return (await this.open()) ? this.run(store, 'readonly', s => s.get(key)) : this.mem[store].get(key); },
    async put (store, key, val) { return (await this.open()) ? this.run(store, 'readwrite', s => s.put(val, key)) : void this.mem[store].set(key, val); },
    async del (store, key) { return (await this.open()) ? this.run(store, 'readwrite', s => s.delete(key)) : void this.mem[store].delete(key); },
    async all (store) {
        if (!(await this.open())) return [...this.mem[store].entries()];
        const out = [];
        const db = await this.open();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readonly');
            const c = tx.objectStore(store).openCursor();
            c.onsuccess = () => { if (c.result) { out.push([c.result.key, c.result.value]); c.result.continue(); } };
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
        return out;
    }
};

const prefs = {
    get (k) { try { return localStorage.getItem(`pmc:${k}`); } catch (e) { return null; } },
    set (k, v) { try { if (v === null) localStorage.removeItem(`pmc:${k}`); else localStorage.setItem(`pmc:${k}`, v); } catch (e) { /* storage is off */ } }
};

/** Collabs this browser belongs to. */
const Rooms = {
    id: r => `room:${r.pid}:${r.fp}`,
    async list () { return (await DB.all('kv')).filter(([k]) => String(k).startsWith('room:')).map(([, v]) => v).sort((a, b) => b.seen - a.seen); },
    get (pid, fp) { return DB.get('kv', `room:${pid}:${fp}`); },
    save (r) { return DB.put('kv', this.id(r), r); },
    remove (r) { return DB.del('kv', this.id(r)); }
};

/* ------------------------------------------------------------------ Keys and signatures */

const EC = {name: 'ECDSA', namedCurve: 'P-256'};
const SIGN = {name: 'ECDSA', hash: 'SHA-256'};
const Keys = {
    async make () {
        const pair = await crypto.subtle.generateKey(EC, false, ['sign', 'verify']);
        const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
        return {priv: pair.privateKey, pub: b64u(raw), uid: await this.uidOf(b64u(raw))};
    },
    async uidOf (pub) { return b64u((await sha256(unb64u(pub))).slice(0, 12)); },
    /** One identity per collab, so rooms cannot link the same person together. */
    async forRoom (pid, fp) {
        const id = `key:${pid}:${fp}`;
        let k = await DB.get('kv', id);
        if (!k) { k = await this.make(); await DB.put('kv', id, k); }
        return k;
    },
    async sign (key, text) { return b64u(new Uint8Array(await crypto.subtle.sign(SIGN, key.priv, enc.encode(text)))); },
    async verify (pub, sig, text) {
        try {
            const k = await crypto.subtle.importKey('raw', unb64u(pub), EC, false, ['verify']);
            return await crypto.subtle.verify(SIGN, k, unb64u(sig), enc.encode(text));
        } catch (e) { return false; }
    }
};

const PASS_ITER = 150000;
const passVerifier = async (pass, salt, iter = PASS_ITER) => {
    const k = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
    return b64u(new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt: unb64u(salt), iterations: iter}, k, 256)));
};
const passProof = async (verifier, nonce) => {
    const k = await crypto.subtle.importKey('raw', unb64u(verifier), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(nonce))));
};
const peerIdFor = async (room, kind) => {
    const h = await sha256(`pmcollab|${room.pid}|${room.key}|${kind}`);
    return 'pmc' + [...h.slice(0, 20)].map(b => b.toString(16).padStart(2, '0')).join('');
};

/* ------------------------------------------------------------------ PeerJS and channels */

let peerLib = null;
const loadPeerJS = () => {
    if (!peerLib) {
        peerLib = (async () => {
            let last;
            for (const url of CONFIG.PEERJS.urls) {
                try {
                    // Keep whatever window.Peer another extension may have put there.
                    const before = Object.getOwnPropertyDescriptor(window, 'Peer');
                    await new Promise((resolve, reject) => {
                        const s = document.createElement('script');
                        s.src = url;
                        s.integrity = CONFIG.PEERJS.integrity;
                        s.crossOrigin = 'anonymous';
                        s.onload = resolve;
                        s.onerror = () => reject(new Error('Could not load PeerJS.'));
                        document.head.appendChild(s);
                        setTimeout(() => reject(new Error('PeerJS took too long to load.')), 15000);
                    });
                    const lib = window.peerjs && window.peerjs.Peer || window.Peer;
                    if (before) Object.defineProperty(window, 'Peer', before);
                    if (typeof lib === 'function') return lib;
                } catch (e) { last = e; }
            }
            peerLib = null;
            throw last || new Error('Could not load PeerJS.');
        })();
        peerLib.catch(() => { peerLib = null; });
    }
    return peerLib;
};

const openPeer = async id => {
    const Peer = await loadPeerJS();
    return new Promise((resolve, reject) => {
        // Guests pick their own random address, which saves asking the service for one.
        const peer = new Peer(id || `pmcg${[...randBytes(16)].map(b => b.toString(16).padStart(2, '0')).join('')}`, {debug: 0});
        const t = setTimeout(() => { fail(new Error('The connection service did not answer.')); }, 15000);
        const fail = e => { clearTimeout(t); try { peer.destroy(); } catch (_) { /* gone */ } reject(e); };
        peer.once('open', () => {
            clearTimeout(t);
            peer.off('error', fail);
            let wait = 1000;
            // Losing the broker does not end live connections. Reconnect so new people can still find us.
            peer.on('disconnected', () => {
                if (peer.destroyed) return;
                setTimeout(() => { if (!peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (_) { /* retried below */ } } }, wait);
                wait = Math.min(wait * 2, 30000);
            });
            peer.on('open', () => { wait = 1000; });
            peer.on('error', e => {
                if (e.type === 'network' && !peer.destroyed && peer.disconnected) {
                    setTimeout(() => { if (!peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (_) { /* next error retries */ } } }, wait);
                    wait = Math.min(wait * 2, 30000);
                }
            });
            resolve(peer);
        });
        peer.once('error', fail);
    });
};

const TEXT_CHUNK = 15000;
const BIN_CHUNK = 32 * 1024;

/**
 * One peer connection with three channels:
 *   ops    ordered and reliable: edits, chat, permissions
 *   bulk   ordered and reliable: project snapshots and assets, so big files never delay edits
 *   fast   unordered, no retries: cursors
 */
class Link extends Emitter {
    constructor (conn) {
        super();
        this.conn = conn;
        this.open = false;
        this.closed = false;
        this.rtt = 0;
        this.queue = [];
        this.sending = false;
        this.parts = new Map();
        this.lastSeen = Date.now();
        conn.on('data', d => this._onText(d));
        conn.on('close', () => this.close());
        conn.on('error', () => this.close());
        if (conn.open) this._setup(); else conn.on('open', () => this._setup());
    }
    _setup () {
        if (this.ops) return;
        this.ops = true;
        const pc = this.conn.peerConnection;
        this.bulk = pc.createDataChannel('bulk', {negotiated: true, id: 100});
        this.fast = pc.createDataChannel('fast', {negotiated: true, id: 101, ordered: false, maxRetransmits: 0});
        this.bulk.binaryType = 'arraybuffer';
        this.bulk.bufferedAmountLowThreshold = 256 * 1024;
        this.bulk.onmessage = e => this._onBulk(e.data);
        this.fast.onmessage = e => { try { this.emit('fast', JSON.parse(e.data)); } catch (_) { /* dropped */ } };
        this._send({t: 'rdy'});
        this.timer = setInterval(() => {
            if (Date.now() - this.lastSeen > 25000) return this.close();
            this._send({t: 'p', n: Math.round(performance.now())});
        }, 4000);
    }
    _onText (raw) {
        this.lastSeen = Date.now();
        if (typeof raw !== 'string') return;
        let text;
        if (raw[0] === '0') text = raw.slice(1);
        else if (raw[0] === '1') {
            const cut = raw.indexOf('|');
            const [id, i, n] = raw.slice(1, cut).split(':');
            if (!(+n > 0 && +n < 20000)) return;
            const p = this.parts.get(id) || [];
            p[+i] = raw.slice(cut + 1);
            this.parts.set(id, p);
            if (+i < +n - 1) return;
            this.parts.delete(id);
            text = p.join('');
        } else return;
        let m;
        try { m = JSON.parse(text); } catch (e) { return; }
        if (!m || typeof m !== 'object') return;
        if (m.t === 'rdy') { if (!this.open) { this.open = true; this.emit('open'); this._pump(); } return; }
        if (m.t === 'p') return this._send({t: 'q', n: m.n});
        if (m.t === 'q') { this.rtt = Math.max(1, Math.round(performance.now() - m.n)); return; }
        if (m.t === 'bye') return this.close();
        this._give('msg', m);
    }
    /** Messages that arrive between the handshake and the first listener are kept, in order. */
    _give (...a) { if (this.held) this.held.push(a); else this.emit(...a); }
    unhold () {
        const h = this.held;
        this.held = null;
        if (h) for (const a of h) this.emit(...a);
    }
    _send (m) {
        if (this.closed) return;
        const text = JSON.stringify(m);
        try {
            if (text.length <= TEXT_CHUNK) return void this.conn.send('0' + text);
            const id = rid(6);
            const n = Math.ceil(text.length / TEXT_CHUNK);
            for (let i = 0; i < n; i++) this.conn.send(`1${id}:${i}:${n}|${text.slice(i * TEXT_CHUNK, (i + 1) * TEXT_CHUNK)}`);
        } catch (e) { warn('send failed', e); }
    }
    send (m) { this._send(m); }
    sendFast (m) {
        if (this.open && this.fast.readyState === 'open' && this.fast.bufferedAmount < 65536) {
            try { this.fast.send(JSON.stringify(m)); } catch (e) { /* cursors may drop */ }
        }
    }
    sendBulk (meta, bytes) {
        this.queue.push([meta, bytes]);
        this._pump();
    }
    async _pump () {
        if (this.sending || !this.open) return;
        this.sending = true;
        try {
            if (this.bulk.readyState === 'connecting') await new Promise(r => { this.bulk.onopen = r; });
            while (this.queue.length && !this.closed) {
                const [meta, bytes] = this.queue.shift();
                this.bulk.send(JSON.stringify({...meta, size: bytes.byteLength}));
                for (let o = 0; o < bytes.byteLength && !this.closed; o += BIN_CHUNK) {
                    if (this.bulk.bufferedAmount > 1024 * 1024) {
                        await new Promise(r => {
                            this.bulk.onbufferedamountlow = r;
                            this.once_ = r;
                        });
                    }
                    this.bulk.send(bytes.slice(o, o + BIN_CHUNK));
                }
            }
        } catch (e) { if (!this.closed) warn('transfer failed', e); }
        this.sending = false;
    }
    _onBulk (d) {
        this.lastSeen = Date.now();
        if (typeof d === 'string') {
            try { this.item = JSON.parse(d); } catch (e) { this.item = null; return; }
            if (!(this.item.size >= 0 && this.item.size < 512 * 1048576)) { this.item = null; return; }
            this.buf = new Uint8Array(this.item.size);
            this.at = 0;
        } else if (this.item) {
            const u = new Uint8Array(d);
            if (this.at + u.length > this.buf.length) { this.item = null; return; }
            this.buf.set(u, this.at);
            this.at += u.length;
            this._give('progress', this.item, u.length);
        }
        if (this.item && this.at >= this.item.size) {
            const it = this.item;
            const b = this.buf;
            this.item = this.buf = null;
            this._give('bulk', it, b);
        }
    }
    wait (type, ms = 12000) {
        return new Promise((resolve, reject) => {
            const done = (f, v) => { clearTimeout(t); a(); b(); f(v); };
            const a = this.on('msg', m => {
                if (m.t !== type && m.t !== 'denied') return;
                if (m.t === 'welcome') this.held = [];
                done(m.t === type ? resolve : reject, m);
            });
            const b = this.on('close', () => done(reject, new Error('The connection closed.')));
            const t = setTimeout(() => done(reject, new Error('The other side did not answer.')), ms);
        });
    }
    close () {
        if (this.closed) return;
        this.closed = true;
        this.open = false;
        clearInterval(this.timer);
        if (this.once_) this.once_();
        try { this.conn.close(); } catch (e) { /* already closed */ }
        this.emit('close');
    }
}

/** Same interface as Link, for the host talking to its own room. */
const loopback = () => {
    const make = () => {
        const l = new Emitter();
        l.open = true;
        l.closed = false;
        l.rtt = 0;
        l.local = true;
        l.send = m => queueMicrotask(() => { if (!l.peer.closed) l.peer.emit('msg', m); });
        l.unhold = () => {};
        l.sendFast = m => { if (!l.peer.closed) l.peer.emit('fast', m); };
        l.sendBulk = (meta, bytes) => queueMicrotask(() => { if (!l.peer.closed) l.peer.emit('bulk', {...meta, size: bytes.byteLength}, bytes); });
        l.close = () => { if (!l.closed) { l.closed = true; l.emit('close'); if (!l.peer.closed) l.peer.close(); } };
        return l;
    };
    const a = make();
    const b = make();
    a.peer = b;
    b.peer = a;
    return [a, b];
};

/** Connects to a peer id. Fails with code 'offline' when nobody holds that id. */
const dial = (peer, id, ms = 12000) => new Promise((resolve, reject) => {
    if (!peer || peer.destroyed) return reject(new Error('Not connected to the connection service.'));
    const conn = peer.connect(id, {label: 'pmc1', serialization: 'raw', reliable: true});
    if (!conn) return reject(Object.assign(new Error('Not connected to the connection service.'), {code: 'broker'}));
    const link = new Link(conn);
    const cleanup = () => { clearTimeout(t); peer.off('error', onErr); offO(); offC(); };
    const onErr = e => {
        if (e.type === 'peer-unavailable' && String(e.message).includes(id)) {
            cleanup();
            link.close();
            reject(Object.assign(new Error('Nobody is hosting this collab right now.'), {code: 'offline'}));
        }
    };
    const offO = link.on('open', () => { cleanup(); resolve(link); });
    const offC = link.on('close', () => { cleanup(); reject(Object.assign(new Error('Could not reach the host.'), {code: 'unreachable'})); });
    const t = setTimeout(() => { cleanup(); link.close(); reject(Object.assign(new Error('Could not reach the host. A firewall may be blocking direct connections.'), {code: 'unreachable'})); }, ms);
    peer.on('error', onErr);
});

/* ------------------------------------------------------------------ Shared project document

   The project is a flat map of small entries, so two people can edit the same sprite at once and a
   sync fault only ever affects single entries:

     T<target>            sprite name and order        B<target>\t<id>  one block
     P<target>            position, size, direction    V<target>\t<id>  one variable or list
     C<target>\t<id>      one costume                  K<target>\t<id>  one comment
     S<target>\t<id>      one sound                    X<id>            one extension
     Gtitle Gfonts Gopts  project-wide values
*/

const TAB = '\t';
const kindOf = k => k[0];
const tidOf = k => {
    if (k[0] === 'G' || k[0] === 'X') return '';
    const i = k.indexOf(TAB);
    return i < 0 ? k.slice(1) : k.slice(1, i);
};
const subOf = k => k.slice(k.indexOf(TAB) + 1);
const key = (kind, tid, id) => `${kind}${tid}${TAB}${id}`;
const KEY_RE = /^(?:[TP][^\t]{1,200}|[BVKCS][^\t]{1,200}\t[^\t]{1,300}|X[a-zA-Z0-9]{1,100}|G(?:title|fonts|opts))$/;
// Entries whose live value moves while a project runs are left out of the consistency check.
const isHashed = (k, v) => k[0] !== 'P' && k[0] !== 'G' && !(k[0] === 'V' && v.includes('"broadcast_msg"'));

class Doc {
    constructor (entries) {
        this.m = new Map();
        this.idx = new Map();
        this.h = new Map();
        if (entries) for (const [k, v] of entries) this.set(k, v);
    }
    get (k) { return this.m.get(k); }
    has (k) { return this.m.has(k); }
    _mix (tid, k, v) {
        if (!isHashed(k, v)) return;
        const h = this.h.get(tid) || [0, 0, 0];
        const [a, b] = hash2(k + '\0' + v);
        h[0] = (h[0] ^ a) >>> 0;
        h[1] = (h[1] ^ b) >>> 0;
        this.h.set(tid, h);
    }
    set (k, v) {
        const tid = tidOf(k);
        const old = this.m.get(k);
        if (old === v) return;
        if (old !== undefined) this._mix(tid, k, old);
        this._mix(tid, k, v);
        this.m.set(k, v);
        let s = this.idx.get(tid);
        if (!s) this.idx.set(tid, s = new Set());
        s.add(k);
    }
    del (k) {
        const old = this.m.get(k);
        if (old === undefined) return;
        const tid = tidOf(k);
        this._mix(tid, k, old);
        this.m.delete(k);
        const s = this.idx.get(tid);
        if (s) { s.delete(k); if (!s.size) { this.idx.delete(tid); this.h.delete(tid); } }
    }
    put (k, v) {
        if (v === null) { if (k[0] === 'T') this.purge(k.slice(1)); else this.del(k); } else this.set(k, v);
    }
    keys (tid) { return this.idx.get(tid) || new Set(); }
    purge (tid) { for (const k of [...this.keys(tid)]) this.del(k); }
    hash (tid) { const h = this.h.get(tid); return h ? `${h[0].toString(36)}.${h[1].toString(36)}` : '0'; }
    hashes () { const o = {}; for (const t of this.idx.keys()) o[t] = this.hash(t); return o; }
    entries () { return [...this.m.entries()]; }
    targets () { return [...this.idx.keys()].filter(Boolean); }
}

/* -------------------------------------------- packing single entries */

const SIGS = new WeakMap(); // costume or sound -> {live, decl}: how loading normalised what we were sent

const rnd = n => { n = Math.round(Number(n)); return Number.isFinite(n) ? n : 0; };
const r4 = n => { n = Math.round(Number(n) * 1e4) / 1e4; return Number.isFinite(n) ? n : 0; };

const packBlock = b => {
    const top = !!b.topLevel && !b.parent;
    const inputs = Object.keys(b.inputs || {}).sort().map(n => [n, b.inputs[n].block || null, b.inputs[n].shadow || null]).filter(i => i[1] || i[2]);
    const fields = Object.keys(b.fields || {}).sort().map(n => {
        const f = b.fields[n];
        const out = [n, f.value === undefined ? null : f.value];
        if (f.id !== undefined || f.variableType !== undefined) out.push(f.id === undefined ? null : f.id);
        if (f.variableType !== undefined) out.push(f.variableType);
        return out;
    });
    const a = [b.opcode, b.next || null, b.parent || null, (top ? 1 : 0) | (b.shadow ? 2 : 0), top ? rnd(b.x) : 0, top ? rnd(b.y) : 0, inputs, fields];
    if (b.mutation || b.comment) a.push(b.mutation || 0);
    if (b.comment) a.push(b.comment);
    return stable(a);
};
const unpackBlock = (id, a) => {
    const b = {
        id, opcode: a[0], next: a[1], parent: a[2], topLevel: !!(a[3] & 1), shadow: !!(a[3] & 2), inputs: {}, fields: {}
    };
    if (b.topLevel) { b.x = a[4]; b.y = a[5]; }
    for (const [n, blk, sh] of a[6]) b.inputs[n] = {name: n, block: blk, shadow: sh};
    for (const f of a[7]) {
        const o = {name: f[0], value: f[1]};
        if (f.length > 2 && f[2] !== null) o.id = f[2];
        if (f.length > 3) o.variableType = f[3];
        b.fields[f[0]] = o;
    }
    if (a[8]) b.mutation = a[8];
    if (a[9]) b.comment = a[9];
    return b;
};
const packComment = c => stable([c.blockId || null, c.x === null ? null : rnd(c.x), c.y === null ? null : rnd(c.y), rnd(c.width), rnd(c.height), !!c.minimized, String(c.text)]);
const packVar = v => stable([v.name, v.type, !!v.isCloud]);
const isPlainVar = v => v.type === '' || v.type === 'list' || v.type === 'broadcast_msg';
const packProps = t => stable({
    x: r4(t.x), y: r4(t.y), size: r4(t.size), direction: r4(t.direction), rotationStyle: t.rotationStyle, visible: !!t.visible, draggable: !!t.draggable
});
/** Loading can normalise an asset slightly. Report it the way it was sent, or two editors would argue forever. */
const declared = (c, body, order) => {
    const s = SIGS.get(c);
    return stable([...(s && s.live === stable([...body, 0]) ? s.decl : body), order]);
};
const packCostume = (c, order) => {
    const s = c.broken || c;
    return declared(c, [c.name, s.md5, r4(s.rotationCenterX), r4(s.rotationCenterY), s.bitmapResolution || 1], order);
};
const packSound = (c, order) => declared(c, [c.name, (c.broken || c).md5, c.format || ''], order);
const orderOf = v => { const a = JSON.parse(v); return a[a.length - 1]; };

/** Keeps known order numbers where the sequence still agrees and numbers only the items that moved. */
const assignOrders = (ids, prev) => {
    const known = ids.map(prev);
    // Longest increasing run of already-numbered items stays put.
    const best = [];
    const from = new Array(ids.length).fill(-1);
    for (let i = 0; i < ids.length; i++) {
        if (known[i] === undefined) continue;
        let lo = 0;
        let hi = best.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (known[best[mid]] < known[i]) lo = mid + 1; else hi = mid; }
        from[i] = lo ? best[lo - 1] : -1;
        best[lo] = i;
    }
    const keep = new Set();
    for (let i = best.length ? best[best.length - 1] : -1; i >= 0; i = from[i]) keep.add(i);
    const out = new Array(ids.length);
    let last = 0;
    for (let i = 0; i < ids.length; i++) {
        if (keep.has(i)) { out[i] = last = known[i]; continue; }
        let j = i;
        while (j < ids.length && !keep.has(j)) j++;
        const hi = j < ids.length ? known[j] : last + 1024 * (j - i + 1);
        const step = (hi - last) / (j - i + 1);
        out[i] = last = last + step;
    }
    return out;
};

/* -------------------------------------------- assets */

const objIds = new WeakMap();
const idFor = o => { let i = objIds.get(o); if (!i) objIds.set(o, i = rid(9)); return i; };
const md5Of = v => { const a = JSON.parse(v); return a[1]; };
const MD5_RE = /^[\w-]{1,80}\.(svg|png|jpg|jpeg|bmp|gif|webp|wav|mp3|ogg|flac|ttf|otf|woff|woff2)$/i;

const Assets = {
    map: new Map(),
    clear () { this.map.clear(); },
    put (id, data) { if (MD5_RE.test(id) && !this.map.has(id)) this.map.set(id, data); },
    get (id) {
        const a = this.map.get(id);
        if (a) return a;
        for (const t of runtime.targets) {
            if (!t.isOriginal) continue;
            for (const list of [t.sprite.costumes, t.sprite.sounds]) {
                for (const c of list) {
                    if (c.md5 === id && c.asset && c.asset.data) { this.map.set(id, c.asset.data); return c.asset.data; }
                    if (c.broken && c.broken.md5 === id && c.broken.asset) return c.broken.asset.data;
                }
            }
        }
        for (const f of runtime.fontManager ? runtime.fontManager.serializeAssets() : []) {
            if (`${f.assetId}.${f.dataFormat}` === id) return f.data;
        }
        return null;
    },
    toAsset (id, type) {
        const data = this.get(id);
        if (!data) return null;
        const dot = id.lastIndexOf('.');
        return runtime.storage.createAsset(type, id.slice(dot + 1).toLowerCase(), data, id.slice(0, dot), false);
    }
};

/* -------------------------------------------- reading the live project */

const originals = () => runtime.targets.filter(t => t.isOriginal);
const targetById = id => { const t = runtime.getTargetById(id); return t && t.isOriginal ? t : null; };

/** Everything about one sprite as entries. `base` supplies known order numbers. */
const readTarget = (t, base, order) => {
    const out = new Map();
    const tid = t.id;
    out.set(`T${tid}`, stable([!!t.isStage, t.isStage ? 'Stage' : t.sprite.name, order]));
    const blocks = t.blocks._blocks;
    for (const id in blocks) if (has(blocks, id)) out.set(key('B', tid, id), packBlock(blocks[id]));
    for (const id in t.variables) if (has(t.variables, id) && isPlainVar(t.variables[id])) out.set(key('V', tid, id), packVar(t.variables[id]));
    for (const id in t.comments) if (has(t.comments, id)) out.set(key('K', tid, id), packComment(t.comments[id]));
    for (const [kind, list, pack] of [['C', t.sprite.costumes, packCostume], ['S', t.sprite.sounds, packSound]]) {
        const keys = list.map(c => key(kind, tid, idFor(c)));
        const orders = assignOrders(keys, k => { const v = base ? base.get(k) : undefined; return v === undefined ? undefined : orderOf(v); });
        list.forEach((c, i) => {
            if (!(c.broken || c).md5) return;
            out.set(keys[i], pack(c, orders[i]));
        });
    }
    return out;
};
const targetOrders = base => {
    const ts = originals();
    const nums = assignOrders(ts.map(t => t.id), id => { const v = base ? base.get(`T${id}`) : undefined; return v === undefined ? undefined : orderOf(v); });
    return new Map(ts.map((t, i) => [t.id, nums[i]]));
};
const readExtensions = () => {
    const urls = extMgr.getExtensionURLs();
    const out = new Map();
    for (const id of extMgr._loadedExtensions.keys()) if (id !== EXT_ID) out.set(`X${id}`, typeof urls[id] === 'string' ? urls[id] : '');
    return out;
};
const readOpts = () => stable({
    fps: runtime.frameLoop.framerate, interp: !!runtime.interpolationEnabled, w: runtime.stageWidth, h: runtime.stageHeight, ro: runtime.runtimeOptions
});
const readFonts = () => stable(runtime.fontManager ? runtime.fontManager.serializeJSON() : null);
const readProject = () => {
    const d = new Doc();
    const orders = targetOrders(null);
    for (const t of originals()) {
        for (const [k, v] of readTarget(t, null, orders.get(t.id))) d.set(k, v);
        if (!t.isStage) d.set(`P${t.id}`, packProps(t));
    }
    for (const [k, v] of readExtensions()) d.set(k, v);
    d.set('Gtitle', JSON.stringify(Store.title()));
    d.set('Gfonts', readFonts());
    d.set('Gopts', readOpts());
    return d;
};

/** Value a new variable starts with, sent once when the variable is created. */
const initialValue = v => {
    if (v.type === 'list') return v.value.length ? v.value.filter(i => typeof i !== 'object') : undefined;
    if (v.type === '' && typeof v.value !== 'object' && v.value !== 0) return v.value;
    return undefined;
};

/* -------------------------------------------- structure check, run by the host after every edit */

const checkBlocks = (doc, tid) => {
    const blocks = new Map();
    for (const k of doc.keys(tid)) if (k[0] === 'B') blocks.set(subOf(k), JSON.parse(doc.get(k)));
    const changed = new Set();
    const refs = (a, id) => a[1] === id || a[6].some(i => i[1] === id || i[2] === id);
    const unlink = (pid, id) => {
        const a = blocks.get(pid);
        if (a[1] === id) a[1] = null;
        a[6] = a[6].map(i => {
            const sh = i[2] === id ? null : i[2];
            return [i[0], i[1] === id ? sh : i[1], sh];
        }).filter(i => i[1] || i[2]);
        changed.add(pid);
    };
    const makeTop = id => {
        const a = blocks.get(id);
        a[2] = null;
        a[3] |= 1;
        if (!a[4] && !a[5]) { a[4] = 60; a[5] = 60; }
        changed.add(id);
    };
    // References to blocks that are gone, and children that belong to someone else.
    for (const [id, a] of blocks) {
        const kids = [a[1], ...a[6].flatMap(i => [i[1], i[2]])].filter(Boolean);
        for (const c of kids) {
            const child = blocks.get(c);
            if (!child) { unlink(id, c); continue; }
            if (child[2] !== id) {
                if (child[2] && blocks.has(child[2]) && refs(blocks.get(child[2]), c)) unlink(id, c);
                else { child[2] = id; child[3] &= ~1; changed.add(c); }
            }
        }
    }
    const dead = [];
    for (const [id, a] of blocks) {
        if (a[2]) {
            const p = blocks.get(a[2]);
            if (!p || !refs(p, id)) { if (a[3] & 2) dead.push(id); else makeTop(id); }
        } else if (!(a[3] & 1)) { if (a[3] & 2) dead.push(id); else makeTop(id); }
    }
    for (const id of dead) { blocks.delete(id); changed.add(id); }
    // Two stacks moved into each other at the same moment form a loop with no top block. Cut it open.
    const seen = new Set();
    const walk = root => {
        const st = [root];
        while (st.length) {
            const id = st.pop();
            if (!id || seen.has(id) || !blocks.has(id)) continue;
            seen.add(id);
            const a = blocks.get(id);
            st.push(a[1], ...a[6].flatMap(i => [i[1], i[2]]));
        }
    };
    for (const [id, a] of blocks) if (!a[2]) walk(id);
    for (const [id, a] of blocks) {
        if (seen.has(id) || (a[3] & 2)) continue;
        unlink(a[2], id);
        makeTop(id);
        walk(id);
    }
    return [...changed].map(id => [key('B', tid, id), blocks.has(id) ? stable(blocks.get(id)) : null]);
};

/* ------------------------------------------------------------------ Editor state */

const Store = {
    get s () { return window.ReduxStore || null; },
    gui () { const s = this.s; return s ? s.getState().scratchGui : null; },
    dispatch (a) { const s = this.s; if (s) s.dispatch(a); },
    title () { const g = this.gui(); return str(g && g.projectTitle || 'Project', 120); },
    setTitle (title) { if (title !== this.title()) this.dispatch({type: 'projectTitle/SET_PROJECT_TITLE', title: str(title, 120)}); },
    username () { const g = this.gui(); return g && g.tw && g.tw.usernameLoggedIn ? str(g.tw.username, 40) : null; },
    tab () { const g = this.gui(); return g ? g.editorTab.activeTabIndex : 0; },
    ready () { const g = this.gui(); return !g || /^SHOWING/.test(g.projectState.loadingState); },
    closeModal (modal) { this.dispatch({type: 'scratch-gui/modals/CLOSE_MODAL', modal}); }
};

const SB = () => window.ScratchBlocks || null;
let cachedWs = null;
/** The main code workspace. The custom block editor also becomes "main" while open, so check for a toolbox. */
const mainWs = () => {
    const B = SB();
    if (!B) return null;
    const w = B.getMainWorkspace();
    if (w && w.toolbox_ && !w.options.parentWorkspace) cachedWs = w;
    if (cachedWs && !cachedWs.getParentSvg) cachedWs = null;
    return cachedWs;
};
const wsDragging = () => { const w = mainWs(); return !!(w && w.isDragging && w.isDragging() && w.currentGesture_ && !w.currentGesture_.isDraggingWorkspace_); };
/** Block whose field is being typed in right now, if any. */
const editingBlock = () => {
    const B = SB();
    if (!B) return null;
    const o = (B.WidgetDiv.isVisible() && B.WidgetDiv.owner_) || (B.DropDownDiv.isVisible() && B.DropDownDiv.owner_);
    return o && o.sourceBlock_ && !o.sourceBlock_.isInFlyout ? o.sourceBlock_ : null;
};

/* ------------------------------------------------------------------ Sync engine

   shadow   what this editor held when it last agreed with the room
   pending  entries sent but not yet confirmed; incoming values for them are older, so they are skipped
   inbox    entries received but not yet applied (someone is mid-drag, or an asset is on its way)
*/

class Sync {
    constructor (session) {
        this.s = session;
        this.epoch = 0;
        this.paused = true;
        this.batch = 0;
        this.applying = 0;
        this.reset();
    }
    reset () {
        this.epoch++;
        this.shadow = new Doc();
        this.pending = new Map();
        this.inbox = new Map();
        this.inits = new Map();
        this.dirty = new Set();
        this.props = new Set();
        this.removed = new Set();
        this.sawDelete = new Set();
        this.busy = new Set();
        this.asked = new Map();
        this.declined = new Set();
        this.wsBlocks = new Set();
        this.wsFull = false;
        this.wsVars = false;
        this.idleAt = 0;
        this.idleIndex = 0;
        this.lastRepair = 0;
        this.checkAt = 0;
        this.checks = 0;
    }

    /* ---------------- starting points */

    startFromLive () {
        this.reset();
        this.shadow = readProject();
        this.paused = false;
        return this.shadow.entries();
    }
    /** After a snapshot was loaded: line this editor up with the room, entry by entry. */
    adopt (entries) {
        this.reset();
        const doc = new Doc(entries);
        for (const tid of doc.targets()) {
            const t = targetById(tid);
            if (!t) continue;
            for (const [kind, list] of [['C', t.sprite.costumes], ['S', t.sprite.sounds]]) {
                const want = [...doc.keys(tid)].filter(k => k[0] === kind).sort((a, b) => orderOf(doc.get(a)) - orderOf(doc.get(b)));
                if (want.length !== list.length) continue;
                want.forEach((k, i) => { if (md5Of(doc.get(k)) === (list[i].broken || list[i]).md5) objIds.set(list[i], subOf(k)); });
            }
        }
        const orders = targetOrders(doc);
        for (const t of originals()) for (const [k, v] of readTarget(t, doc, orders.get(t.id))) this.shadow.set(k, v);
        for (const [k, v] of readExtensions()) this.shadow.set(k, v);
        this.reconcile(doc, null);
        this.paused = false;
        this.flush();
        this.fullRefresh();
    }
    /** Queues every difference between the shadow and `doc`, for all targets or only `tids`. */
    reconcile (doc, tids) {
        const want = k => !tids || tids.includes(tidOf(k));
        for (const [k, v] of doc.entries()) if (want(k) && !this.pending.has(k) && this.shadow.get(k) !== v) this.inbox.set(k, v);
        for (const k of [...this.shadow.m.keys()]) {
            if (!want(k) || doc.has(k) || this.pending.has(k)) continue;
            const tid = tidOf(k);
            if (tid && !doc.has(`T${tid}`)) this.inbox.set(`T${tid}`, null); else this.inbox.set(k, null);
        }
    }

    /* ---------------- local edits */

    touch (tid) { if (!this.applying) this.dirty.add(tid); }
    tick () {
        if (this.paused || !runtime.getTargetForStage()) return;
        const now = Date.now();
        if (now - this.idleAt > 900) {
            // Slow sweep: picks up changes made in ways no hook covers, such as addons or the console.
            this.idleAt = now;
            const ts = originals();
            if (ts.length) this.dirty.add(ts[this.idleIndex++ % ts.length].id);
            this.dirty.add('*meta');
        }
        if (this.dirty.size) this.scan();
        if (this.props.size) this.sendProps();
        if (this.inbox.size) this.flush();
        this.paint();
        if (this.checkAt && now > this.checkAt) this.checkDrawing();
    }
    /** Blockly reports edits a moment late. Deliver what it is still holding before acting on the project. */
    settle () {
        const B = SB();
        if (B && B.Events.FIRE_QUEUE_ && B.Events.FIRE_QUEUE_.length && !wsDragging()) { try { B.Events.fireNow_(); } catch (e) { warn(e); } }
    }
    scan () {
        const dirty = this.dirty;
        this.dirty = new Set();
        const out = [];
        const inits = {};
        const orders = targetOrders(this.shadow);
        const live = originals();
        const ids = new Set(live.map(t => t.id));
        for (const t of live) {
            const tid = t.id;
            const known = this.shadow.has(`T${tid}`);
            if (!known || dirty.has(tid) || dirty.has('*')) {
                const now = readTarget(t, this.shadow, orders.get(tid));
                let gone = 0;
                let blocks = 0;
                const lost = [];
                for (const [k, v] of now) {
                    if (k[0] === 'B') blocks++;
                    if (this.shadow.get(k) !== v) out.push([k, v]);
                    if (k[0] === 'V' && !this.shadow.has(k)) {
                        const i = initialValue(t.variables[subOf(k)]);
                        if (i !== undefined) inits[k] = i;
                    }
                }
                for (const k of this.shadow.keys(tid)) {
                    if (now.has(k) || !'BVKCS'.includes(k[0])) continue;
                    if (k[0] === 'V' && this.shadow.get(k).includes('"broadcast_msg"')) {
                        // The editor drops messages no block uses at the moment. Keep them for the others.
                        this.put(k, this.shadow.get(k), t);
                        continue;
                    }
                    if (k[0] === 'B') { gone++; lost.push(k); } else out.push([k, null]);
                }
                if (gone >= 10 && blocks === 0 && !this.sawDelete.has(tid) && !this.sawDelete.has('*')) {
                    // A whole sprite's code vanished without a single delete action. That is a fault, not an edit.
                    warn('Restoring blocks that disappeared from', t.getName());
                    for (const k of lost) this.inbox.set(k, this.shadow.get(k));
                } else for (const k of lost) out.push([k, null]);
                if (!known && !t.isStage) out.push([`P${tid}`, packProps(t)]);
            } else {
                const v = stable([!!t.isStage, t.isStage ? 'Stage' : t.sprite.name, orders.get(tid)]);
                if (this.shadow.get(`T${tid}`) !== v) out.push([`T${tid}`, v]);
            }
        }
        this.sawDelete.clear();
        for (const tid of this.shadow.targets()) {
            if (ids.has(tid) || !this.shadow.has(`T${tid}`)) continue;
            if (this.removed.has(tid)) out.push([`T${tid}`, null]);
            else for (const k of this.shadow.keys(tid)) if (!this.inbox.has(k)) this.inbox.set(k, this.shadow.get(k));
        }
        if (dirty.has('*meta') || dirty.has('*')) {
            const x = readExtensions();
            for (const [k, v] of x) if (this.shadow.get(k) !== v) out.push([k, v]);
            for (const k of this.shadow.keys('')) if (k[0] === 'X' && !x.has(k) && !this.declined.has(k)) out.push([k, null]);
            const title = JSON.stringify(Store.title());
            if (this.shadow.has('Gtitle') && this.shadow.get('Gtitle') !== title) out.push(['Gtitle', title]);
            const fonts = readFonts();
            if (this.shadow.has('Gfonts') && this.shadow.get('Gfonts') !== fonts) out.push(['Gfonts', fonts]);
        }
        if (out.length) this.commit(out, inits);
    }
    commit (list, inits) {
        const send = [];
        let denied = null;
        for (const [k, v] of list) {
            const why = this.s.whyNot(k);
            if (why) { denied = denied || why; this.inbox.set(k, this.shadow.has(k) ? this.shadow.get(k) : null); continue; }
            send.push([k, v]);
        }
        if (denied) { this.wsFull = true; this.s.denied(denied); }
        if (!send.length) return;
        const b = ++this.batch;
        const files = new Set();
        for (const [k, v] of send) {
            this.shadow.put(k, v);
            this.pending.set(k, b);
            this.inbox.delete(k);
            if (v === null && k[0] === 'T') {
                this.removed.delete(k.slice(1));
                for (const q of [...this.pending.keys()]) if (q !== k && tidOf(q) === k.slice(1)) this.pending.delete(q);
            }
            if (v !== null && (k[0] === 'C' || k[0] === 'S')) files.add(md5Of(v));
            if (k === 'Gfonts') for (const f of JSON.parse(v) || []) if (f.md5ext) files.add(f.md5ext);
        }
        for (const id of files) this.s.offerAsset(id);
        this.s.send({t: 'op', b, e: send, i: inits});
        this.s.changed();
    }
    /** Puts entries back into the project and sends them again. */
    resend (list) {
        const e = list.filter(([k, v]) => (this.shadow.has(k) ? this.shadow.get(k) : null) !== v && (k[0] === 'T' || !tidOf(k) || this.shadow.has(`T${tidOf(k)}`)));
        if (!e.length) return;
        for (const [k, v] of e) this.inbox.set(k, v);
        this.flush();
        const b = ++this.batch;
        for (const [k] of e) this.pending.set(k, b);
        this.s.send({t: 'op', b, e, i: {}});
    }
    sendProps () {
        const out = [];
        for (const tid of this.props) {
            if (tid === '*opts') { const v = readOpts(); if (this.shadow.get('Gopts') !== v) out.push(['Gopts', v]); continue; }
            const t = targetById(tid);
            if (!t || t.isStage) continue;
            const v = packProps(t);
            if (this.shadow.get(`P${tid}`) !== v) out.push([`P${tid}`, v]);
        }
        this.props.clear();
        if (out.length && this.s.canEdit()) this.commit(out, {});
    }

    /* ---------------- messages from the room */

    onOp (m) {
        if (m.by === this.s.sid) {
            for (const [k] of m.e) if (this.pending.get(k) === m.b) this.pending.delete(k);
        } else this.receive(m.e, m.i);
        if (m.f) this.receive(m.f);
        this.flush();
        this.s.changed();
    }
    receive (list, inits) {
        for (const [k, v] of list) {
            if (this.pending.has(k)) continue;
            if (v === null && k[0] === 'T') {
                const tid = k.slice(1);
                for (const q of [...this.inbox.keys()]) if (tidOf(q) === tid) this.inbox.delete(q);
                for (const q of [...this.pending.keys()]) if (tidOf(q) === tid) this.pending.delete(q);
            }
            if (this.shadow.get(k) === v || (v === null && !this.shadow.has(k))) { this.inbox.delete(k); continue; }
            this.inbox.set(k, v);
            if (inits && has(inits, k)) this.inits.set(k, inits[k]);
        }
    }
    onReject (m) {
        for (const [k, v] of m.e) {
            if (this.pending.get(k) !== m.b) continue;
            this.pending.delete(k);
            this.inbox.set(k, v);
        }
        this.wsFull = true;
        this.flush();
    }
    onHashes (m) {
        if (this.paused || m.q !== this.s.seq || this.pending.size || this.inbox.size || this.busy.size) return;
        const mine = this.shadow.hashes();
        const bad = [...new Set([...Object.keys(m.h), ...Object.keys(mine)])].filter(t => m.h[t] !== mine[t] && (m.h[t] || '0') !== (mine[t] || '0'));
        if (!bad.length) return;
        this.lastRepair = Date.now();
        this.s.send({t: 'needdoc', a: bad});
    }
    onDoc (m) {
        if (this.paused) return;
        this.reconcile(new Doc(m.e), m.a);
        this.flush();
    }
    assetArrived () { this.flush(); }

    /* ---------------- applying what others did */

    flush () {
        if (this.paused || !this.inbox.size) return;
        this.settle();
        if (this.dirty.size) this.scan();
        const drag = wsDragging();
        const ed = vm.editingTarget && vm.editingTarget.id;
        const stage = runtime.getTargetForStage();
        const groups = new Map();
        for (const [k, v] of this.inbox) {
            const tid = tidOf(k);
            // Never pull blocks out from under someone who is holding them.
            if (drag && 'BKV'.includes(k[0]) && (tid === ed || (k[0] === 'V' && stage && tid === stage.id))) continue;
            if (!groups.has(tid)) groups.set(tid, []);
            groups.get(tid).push([k, v]);
        }
        let touched = false;
        if (groups.has('')) { this.applyGlobal(groups.get('')); groups.delete(''); }
        const order = [...groups.keys()].sort((a, b) => (stage && b === stage.id) - (stage && a === stage.id));
        for (const tid of order) {
            const t = targetById(tid);
            if (this.inbox.get(`T${tid}`) === null) { this.dropTarget(tid, t); touched = true; continue; }
            if (!t) { this.buildTarget(tid); continue; }
            touched = this.applyTarget(t, groups.get(tid)) || touched;
        }
        if (touched) { this.quiet(() => vm.emitTargetsUpdate(false)); }
        this.paint();
    }
    quiet (fn) { this.applying++; try { return fn(); } finally { this.applying--; } }
    done (k, v) { this.shadow.put(k, v); if (this.inbox.get(k) === v) this.inbox.delete(k); }

    /** Writes one variable, comment or block into the live project. */
    put (k, v, t) {
        this.quiet(() => {
            const id = subOf(k);
            if (k[0] === 'V') {
                if (v === null) { t.deleteVariable(id); return; }
                const [name, type, cloud] = JSON.parse(v);
                const cur = t.variables[id];
                if (cur && cur.type === type) {
                    if (cur.name !== name) { t.renameVariable(id, name); if (type === 'broadcast_msg') cur.value = name; }
                } else {
                    if (cur) t.deleteVariable(id);
                    t.createVariable(id, name, type, cloud);
                    if (this.inits.has(k)) { t.variables[id].value = this.inits.get(k); this.inits.delete(k); }
                }
            } else if (k[0] === 'K') {
                if (v === null) { delete t.comments[id]; return; }
                const [blockId, x, y, w, h, min, text] = JSON.parse(v);
                const c = new vm.exports.Comment(id, text, x, y, w, h, min);
                c.blockId = blockId;
                t.comments[id] = c;
            } else if (k[0] === 'B') {
                const bl = t.blocks;
                const i = bl._scripts.indexOf(id);
                if (v === null) {
                    if (i >= 0) bl._scripts.splice(i, 1);
                    delete bl._blocks[id];
                    return;
                }
                const b = unpackBlock(id, JSON.parse(v));
                bl._blocks[id] = b;
                if (b.topLevel) { if (i < 0) bl._scripts.push(id); } else if (i >= 0) bl._scripts.splice(i, 1);
            }
        });
    }
    applyTarget (t, list) {
        const tid = t.id;
        const shown = vm.editingTarget && (vm.editingTarget.id === tid);
        let blocks = false;
        let touched = false;
        const assets = {C: false, S: false};
        for (const kind of 'VKB') {
            for (const [k, v] of list) {
                if (k[0] !== kind) continue;
                const old = this.shadow.get(k);
                this.put(k, v, t);
                this.done(k, v);
                blocks = true;
                if (kind === 'V') { if (shown || t.isStage) this.wsVars = true; }
                else if (shown && kind === 'B') this.wsBlocks.add(subOf(k));
                else if (shown && kind === 'K') {
                    for (const c of [old, v]) if (c) { const b = JSON.parse(c)[0]; if (b) this.wsBlocks.add(b); }
                    this.wsBlocks.add(`#${subOf(k)}`);
                }
            }
        }
        if (blocks) {
            t.blocks.resetCache();
            touched = true;
            if (t.isStage && list.some(([k, v]) => k[0] === 'K' && v)) this.quiet(() => { try { runtime.parseProjectOptions(); } catch (e) { /* not a settings comment */ } });
        }
        for (const [k, v] of list) {
            if (k[0] === 'C' || k[0] === 'S') assets[k[0]] = true;
            else if (k[0] === 'P') { this.applyProps(t, this.shadow.get(k), v); this.done(k, v); touched = true; }
            else if (k[0] === 'T') {
                const [, name] = JSON.parse(v);
                if (!t.isStage) t.sprite.name = name;
                this.done(k, v);
                this.sortTargets();
                touched = true;
            }
        }
        for (const kind of 'CS') if (assets[kind]) this.applyAssets(tid, kind);
        return touched;
    }
    applyProps (t, prev, next) {
        if (!next) return;
        const a = prev ? JSON.parse(prev) : {};
        const b = JSON.parse(next);
        this.quiet(() => {
            const d = {};
            for (const k of Object.keys(b)) if (a[k] !== b[k]) d[k] = b[k];
            if (Object.keys(d).length) t.postSpriteInfo({...d, force: true});
        });
    }
    sortTargets () {
        const ord = t => { const v = this.shadow.get(`T${t.id}`); return v ? orderOf(v) : 1e12; };
        const orig = originals();
        const sorted = orig.slice().sort((a, b) => (b.isStage - a.isStage) || (ord(a) - ord(b)));
        if (sorted.some((t, i) => t !== orig[i])) runtime.targets = sorted.concat(runtime.targets.filter(t => !t.isOriginal));
    }
    dropTarget (tid, t) {
        if (t && !t.isStage) {
            this.quiet(() => {
                try { vm.deleteSprite(tid); } catch (e) { warn('Could not remove sprite', e); }
            });
            this.wsBlocks.clear();
        }
        for (const q of [...this.inbox.keys()]) if (tidOf(q) === tid) this.inbox.delete(q);
        this.shadow.purge(tid);
    }
    need (ids) {
        const now = Date.now();
        const ask = ids.filter(i => now - (this.asked.get(i) || 0) > 4000);
        for (const i of ask) this.asked.set(i, now);
        if (ask.length) this.s.send({t: 'need', a: ask});
    }
    async loadAsset (k, v, bank) {
        const a = JSON.parse(v);
        const costume = k[0] === 'C';
        const md5 = a[1];
        const dot = md5.lastIndexOf('.');
        const T = runtime.storage.AssetType;
        const o = {name: a[0], md5, assetId: md5.slice(0, dot), dataFormat: md5.slice(dot + 1).toLowerCase()};
        if (costume) {
            Object.assign(o, {rotationCenterX: a[2], rotationCenterY: a[3], bitmapResolution: a[4], skinId: null});
            o.asset = Assets.toAsset(md5, o.dataFormat === 'svg' ? T.ImageVector : T.ImageBitmap);
            await vm.exports.loadCostume(md5, o, runtime);
        } else {
            o.format = a[2];
            o.asset = Assets.toAsset(md5, T.Sound);
            await vm.exports.loadSound(o, runtime, bank);
        }
        o.name = a[0];
        this.remember(k, v, o);
        return o;
    }
    remember (k, v, o) {
        objIds.set(o, subOf(k));
        SIGS.delete(o);
        const live = (k[0] === 'C' ? packCostume : packSound)(o, 0);
        const decl = JSON.parse(v).slice(0, -1);
        if (live !== stable([...decl, 0])) SIGS.set(o, {live, decl});
    }
    async applyAssets (tid, kind) {
        const tag = kind + tid;
        if (this.busy.has(tag)) return;
        const epoch = this.epoch;
        this.busy.add(tag);
        try {
            const list = [...this.inbox].filter(([k]) => k[0] === kind && tidOf(k) === tid);
            const missing = list.filter(([, v]) => v !== null && !Assets.get(md5Of(v)));
            if (missing.length) this.need([...new Set(missing.map(([, v]) => md5Of(v)))]);
            const ready = list.filter(([, v]) => v === null || Assets.get(md5Of(v)));
            let t = targetById(tid);
            if (!ready.length || !t) return;
            const arr = () => (kind === 'C' ? t.sprite.costumes_ : t.sprite.sounds);
            const loaded = new Map();
            for (const [k, v] of ready) {
                if (v === null) continue;
                const cur = arr().find(o => idFor(o) === subOf(k));
                const old = cur && this.shadow.get(k);
                const strip = x => stable(JSON.parse(x).slice(1, -1));
                if (cur && old && strip(old) === strip(v)) loaded.set(k, cur);
                else loaded.set(k, await this.loadAsset(k, v, t.sprite.soundBank));
            }
            t = targetById(tid);
            if (epoch !== this.epoch || !t) return;
            this.quiet(() => {
                const a = arr();
                const swapped = [];
                for (const [k, v] of ready) {
                    if (v !== null) {
                        const o = loaded.get(k);
                        o.name = JSON.parse(v)[0];
                        this.remember(k, v, o);
                        const i = a.findIndex(x => idFor(x) === subOf(k));
                        if (i < 0) a.push(o); else if (a[i] !== o) { swapped.push([a[i], o]); a[i] = o; }
                    } else if (a.length > 1 || kind === 'S') {
                        const i = a.findIndex(x => idFor(x) === subOf(k));
                        if (i >= 0) a.splice(i, 1);
                    }
                    this.done(k, v);
                }
                if (kind === 'C') {
                    const shownNow = t.sprite.clones.map(c => a[c.currentCostume]);
                    this.sortAssets(t, a, kind);
                    t.sprite.clones.forEach((c, i) => {
                        const at = a.indexOf(shownNow[i]);
                        c.setCostume(at < 0 ? Math.min(c.currentCostume, a.length - 1) : at);
                    });
                    for (const [was] of swapped) if (was.skinId !== null && was.skinId !== undefined) setTimeout(() => { try { runtime.renderer.destroySkin(was.skinId); } catch (e) { /* still in use */ } }, 1000);
                } else this.sortAssets(t, a, kind);
                vm.emitTargetsUpdate(false);
            });
        } catch (e) { warn('Could not apply an asset', e); } finally {
            this.busy.delete(tag);
            if (epoch === this.epoch && [...this.inbox].some(([k, v]) => k[0] === kind && tidOf(k) === tid && (v === null || Assets.get(md5Of(v))))) setTimeout(() => this.applyAssets(tid, kind), 0);
        }
    }
    sortAssets (t, a, kind) {
        const ord = o => { const v = this.shadow.get(key(kind, t.id, idFor(o))); return v ? orderOf(v) : 1e12; };
        a.sort((x, y) => ord(x) - ord(y));
    }
    async buildTarget (tid) {
        const tag = `T${tid}`;
        if (this.busy.has(tag) || !this.inbox.get(tag)) return;
        const mine = kind => [...this.inbox].filter(([k, v]) => k[0] === kind && v !== null && tidOf(k) === tid).sort((a, b) => orderOf(a[1]) - orderOf(b[1]));
        const cs = mine('C');
        const ss = mine('S');
        if (!cs.length) return;
        const missing = [...cs, ...ss].map(([, v]) => md5Of(v)).filter(i => !Assets.get(i));
        if (missing.length) return this.need([...new Set(missing)]);
        const epoch = this.epoch;
        this.busy.add(tag);
        try {
            const E = vm.exports;
            const sprite = new E.Sprite(new E.Blocks(runtime), runtime);
            const costumes = await Promise.all(cs.map(([k, v]) => this.loadAsset(k, v)));
            const sounds = await Promise.all(ss.map(([k, v]) => this.loadAsset(k, v, sprite.soundBank)));
            if (epoch !== this.epoch || !this.inbox.get(tag) || targetById(tid)) return;
            this.quiet(() => {
                const [stage, name] = JSON.parse(this.inbox.get(tag));
                sprite.name = name;
                sprite.costumes_ = costumes;
                sprite.sounds = sounds;
                const t = sprite.createClone(stage ? E.StageLayering.BACKGROUND_LAYER : E.StageLayering.SPRITE_LAYER);
                t.id = tid;
                t.isStage = stage;
                for (const [k, v] of [...cs, ...ss]) this.done(k, v);
                this.done(tag, this.inbox.get(tag));
                const p = this.inbox.get(`P${tid}`);
                if (p) { const d = JSON.parse(p); Object.assign(t, {x: d.x, y: d.y, size: d.size, direction: d.direction, rotationStyle: d.rotationStyle, visible: d.visible, draggable: d.draggable}); this.done(`P${tid}`, p); }
                runtime.addTarget(t);
                this.applyTarget(t, [...this.inbox].filter(([k]) => tidOf(k) === tid));
                t.updateAllDrawableProperties();
                this.sortTargets();
                vm.emitTargetsUpdate(false);
            });
        } catch (e) { warn('Could not add a sprite', e); } finally { this.busy.delete(tag); }
    }
    applyGlobal (list) {
        for (const [k, v] of list) {
            if (k[0] === 'X') { this.applyExtension(k, v); continue; }
            if (k === 'Gtitle' && v) Store.setTitle(JSON.parse(v));
            if (k === 'Gopts' && v) {
                const o = JSON.parse(v);
                this.quiet(() => {
                    if (o.fps !== runtime.frameLoop.framerate) vm.setFramerate(o.fps);
                    if (o.interp !== !!runtime.interpolationEnabled) vm.setInterpolation(o.interp);
                    if (o.w !== runtime.stageWidth || o.h !== runtime.stageHeight) vm.setStageSize(o.w, o.h);
                    vm.setRuntimeOptions(o.ro || {});
                });
            }
            if (k === 'Gfonts' && v && v !== readFonts()) {
                const fonts = JSON.parse(v) || [];
                const files = fonts.map(f => f.md5ext).filter(Boolean);
                const missing = files.filter(f => !Assets.get(f));
                if (missing.length) { this.need(missing); continue; }
                const zip = new vm.exports.JSZip();
                for (const f of files) zip.file(f, Assets.get(f));
                this.busy.add('G');
                runtime.fontManager.deserialize(fonts, zip, false).catch(e => warn(e)).finally(() => { this.busy.delete('G'); this.done(k, v); });
                continue;
            }
            this.done(k, v);
        }
    }
    async applyExtension (k, v) {
        const id = k.slice(1);
        if (id === EXT_ID) return this.done(k, v);
        if (this.busy.has(k)) return;
        this.busy.add(k);
        const epoch = this.epoch;
        try {
            if (v === null) {
                if (extMgr.isExtensionLoaded(id)) { this.sawDelete.add('*'); internal(() => extMgr.removeExtension(id)); }
            } else if (!extMgr.isExtensionLoaded(id)) {
                const ok = await loadRoomExtension(id, v);
                if (epoch !== this.epoch) return;
                if (!ok) { this.declined.add(k); this.s.toast(`The "${id}" extension was not loaded, so its blocks will not show here.`, 'warn'); }
                this.wsFull = true;
            }
            this.done(k, v);
        } catch (e) { warn('Extension failed', id, e); this.declined.add(k); this.done(k, v); } finally { this.busy.delete(k); }
    }

    /* ---------------- redrawing only the scripts that changed */

    fullRefresh () {
        const now = vm.editingTarget && vm.editingTarget.blocks;
        // Two people can briefly attach stacks to each other. The host is already untangling it, so wait for that.
        if (now && now._scripts.some(id => this.hasLoop(now._blocks, id))) { this.wsFull = true; return; }
        this.wsFull = false;
        this.wsVars = false;
        this.wsBlocks.clear();
        if (!vm.editingTarget || !runtime.getTargetForStage()) return;
        this.quiet(() => { try { vm.emitWorkspaceUpdate(); } catch (e) { warn('Redraw failed', e); } });
    }
    paint () {
        if (!this.wsFull && !this.wsVars && !this.wsBlocks.size) return;
        const ws = mainWs();
        const B = SB();
        if (!ws || !B || !vm.editingTarget) return;
        if (wsDragging()) return;
        this.settle();
        this.checkAt = Date.now() + 500;
        if (!ws.isVisible()) { this.wsFull = this.wsVars = false; this.wsBlocks.clear(); return; } // the tab redraws itself when shown
        const busy = editingBlock();
        if (this.wsFull) { if (!busy) this.fullRefresh(); return; }
        const t = vm.editingTarget;
        if (this.wsVars) {
            this.wsVars = false;
            this.syncWorkspaceVars(ws, B, t);
        }
        if (!this.wsBlocks.size) return;
        const ids = this.wsBlocks;
        const total = Object.keys(t.blocks._blocks).length;
        if (ids.size > 250 && ids.size > total * 0.4) { if (!busy) this.fullRefresh(); return; }
        const vmRoot = id => {
            const seen = new Set();
            let b = t.blocks._blocks[id];
            while (b && b.parent && t.blocks._blocks[b.parent] && !seen.has(b.id)) { seen.add(b.id); b = t.blocks._blocks[b.parent]; }
            return b && !seen.has(b.id) ? b.id : null;
        };
        // Work out which drawn scripts to throw away and which to draw again.
        const oldRoots = new Set();
        const newRoots = new Set();
        const queue = [...ids].filter(i => i[0] !== '#' || t.blocks._blocks[i]);
        const seen = new Set(queue);
        while (queue.length) {
            const id = queue.pop();
            const r = vmRoot(id);
            if (r) { newRoots.add(r); if (!seen.has(r)) { seen.add(r); queue.push(r); } }
            const drawn = ws.getBlockById(id);
            if (drawn) {
                const root = drawn.getRootBlock();
                if (!oldRoots.has(root)) {
                    oldRoots.add(root);
                    for (const d of root.getDescendants(false)) if (!seen.has(d.id)) { seen.add(d.id); queue.push(d.id); }
                }
            }
        }
        if (busy && oldRoots.has(busy.getRootBlock())) return; // wait until they finish typing
        this.wsBlocks = new Set();
        let procs = false;
        B.Events.disable();
        try {
            for (const r of oldRoots) {
                if (!procs && r.getDescendants(false).some(b => b.type.startsWith('procedures_def'))) procs = true;
                r.dispose(false, false);
            }
            for (const i of ids) {
                if (i[0] !== '#') continue;
                const id = i.slice(1);
                const c = ws.getCommentById(id);
                if (c) c.dispose();
                const live = t.comments[id];
                if (live && !live.blockId) B.WorkspaceCommentSvg.fromXml(B.Xml.textToDom(`<xml>${live.toXML()}</xml>`).firstChild, ws);
            }
            for (const r of newRoots) {
                if (this.hasLoop(t.blocks._blocks, r)) { this.wsFull = true; continue; }
                const xml = t.blocks.blockToXML(r, t.comments);
                if (xml) B.Xml.domToWorkspace(B.Xml.textToDom(`<xml xmlns="http://www.w3.org/1999/xhtml">${xml}</xml>`), ws);
                if (!procs && xml.includes('type="procedures_def')) procs = true;
            }
        } catch (e) {
            // An unknown block type stops one script from drawing. The data itself is safe.
            warn('Could not redraw a script', e);
        } finally { B.Events.enable(); }
        this.alignArguments(ws, t);
        if (procs) { try { ws.refreshToolboxSelection_(); } catch (e) { /* toolbox is rebuilding */ } }
    }
    /** Blockly gives a custom block's argument chips new ids on every draw. Use the project's ids instead. */
    alignArguments (ws, t) {
        const db = ws.blockDB_;
        if (!db || !t) return;
        for (const b of ws.getAllBlocks()) {
            if (b.type !== 'procedures_prototype') continue;
            const v = t.blocks._blocks[b.id];
            if (!v) continue;
            for (const i of b.inputList) {
                const chip = i.connection && i.connection.targetBlock();
                const id = v.inputs[i.name] && v.inputs[i.name].block;
                if (!chip || !id || chip.id === id || !t.blocks._blocks[id] || db[id]) continue;
                delete db[chip.id];
                chip.id = id;
                db[id] = chip;
                if (chip.getSvgRoot && chip.getSvgRoot()) chip.getSvgRoot().setAttribute('data-id', id);
            }
        }
    }
    /** Once things are quiet, make sure the workspace shows exactly what the project holds. */
    checkDrawing () {
        const ws = mainWs();
        const t = vm.editingTarget;
        if (!ws || !t || !ws.isVisible() || wsDragging() || editingBlock() || this.dirty.size || this.inbox.size || this.wsBlocks.size) return;
        this.checkAt = 0;
        const blocks = t.blocks._blocks;
        const covered = new Set();
        const cover = id => { const b = blocks[id]; if (!b || covered.has(id)) return; covered.add(id); for (const n in b.inputs) { cover(b.inputs[n].block); cover(b.inputs[n].shadow); } };
        for (const id in blocks) for (const n in blocks[id].inputs) { const i = blocks[id].inputs[n]; if (i.shadow && i.shadow !== i.block) cover(i.shadow); }
        const drawn = new Map(ws.getAllBlocks().map(b => [b.id, b]));
        for (const id in blocks) {
            const d = drawn.get(id);
            const p = d && d.getParent();
            if (covered.has(id) ? false : !d || (p ? p.id : null) !== (blocks[id].parent || null)) this.wsBlocks.add(id);
        }
        for (const id of drawn.keys()) if (!blocks[id]) this.wsBlocks.add(id);
        if (!this.wsBlocks.size) { this.checks = 0; return; }
        // Blocks from an extension that was not loaded can never be drawn, so do not try forever.
        if (++this.checks > 3) { this.wsBlocks.clear(); if (this.checks === 4) this.wsFull = true; }
    }
    hasLoop (blocks, root) {
        const seen = new Set();
        const st = [root];
        while (st.length) {
            const id = st.pop();
            if (!id || !blocks[id]) continue;
            if (seen.has(id)) return true;
            seen.add(id);
            const b = blocks[id];
            st.push(b.next);
            for (const n in b.inputs) { const i = b.inputs[n]; st.push(i.block); if (i.shadow !== i.block) st.push(i.shadow); }
        }
        return false;
    }
    syncWorkspaceVars (ws, B, t) {
        const stage = runtime.getTargetForStage();
        const want = new Map();
        for (const src of t.isStage ? [stage] : [stage, t]) for (const id in src.variables) if (isPlainVar(src.variables[id])) want.set(id, [src.variables[id], src !== stage]);
        B.Events.disable();
        try {
            const map = ws.getVariableMap ? ws.getVariableMap() : ws.variableMap_;
            const before = ws.toolboxRefreshEnabled_;
            ws.toolboxRefreshEnabled_ = false;
            for (const v of ws.getAllVariables()) {
                if (want.has(v.getId()) || !['', 'list', 'broadcast_msg'].includes(v.type)) continue;
                const list = map.variableMap_[v.type];
                const i = list.indexOf(v);
                if (i >= 0) list.splice(i, 1);
            }
            for (const [id, [v, local]] of want) {
                const m = ws.getVariableById(id);
                if (!m) ws.createVariable(v.name, v.type, id, local, !!v.isCloud);
                else if (m.name !== v.name) { m.name = v.name; for (const b of ws.getAllBlocks()) b.updateVarName(m); }
            }
            ws.toolboxRefreshEnabled_ = before;
        } catch (e) { warn('Variable list redraw failed', e); this.wsFull = true; } finally { B.Events.enable(); }
        try { ws.refreshToolboxSelection_(); } catch (e) { /* toolbox is rebuilding */ }
    }
}

/* ------------------------------------------------------------------ The room itself

   Runs in the owner's browser. Everyone else only sends requests. Roles, locks and settings are
   checked here, so editing the page in devtools does not get a viewer's change into the project.

   While the owner is away, and only if they allowed it, one editor's browser runs a relay copy. It
   enforces the last rules the owner signed and cannot change them.
*/

const displayName = p => (p.username ? (p.alias ? `@${p.username} (${p.alias})` : `@${p.username}`) : p.alias);
const cleanProfile = p => {
    const username = p && typeof p.username === 'string' && /^[\w.-]{1,40}$/.test(p.username) ? p.username : null;
    const alias = p && typeof p.alias === 'string' && ALIAS_RE.test(p.alias) ? p.alias : null;
    const color = p && PFP_COLORS.includes(p.color) ? p.color : PFP_COLORS[0];
    return username || alias ? {username, alias, color} : null;
};
const unused = (name, taken) => {
    if (!taken.has(name)) return name;
    const base = name.replace(/\d+$/, '');
    let i = 2;
    while (taken.has(base + i)) i++;
    return base + i;
};
const signedText = charter => `charter|${stable(charter)}`;
const verifyCharter = async (charter, sig, pub, fp) => (await Keys.uidOf(pub)) === fp && Keys.verify(pub, sig, signedText(charter));

const validValue = (k, v) => {
    // Returns the entry in its one canonical spelling, or null when it is malformed.
    try {
        const a = JSON.parse(v);
        switch (k[0]) {
        case 'B': {
            if (typeof a[0] !== 'string' || !Array.isArray(a[6]) || !Array.isArray(a[7]) || typeof a[3] !== 'number') return null;
            if (a[8] && (typeof a[8] !== 'object' || !Array.isArray(a[8].children))) return null;
            return packBlock(unpackBlock(subOf(k), a));
        }
        case 'T': return Array.isArray(a) && typeof a[1] === 'string' && a[1].length <= 500 && Number.isFinite(a[2]) ? stable([!!a[0], a[1], a[2]]) : null;
        case 'V': return Array.isArray(a) && typeof a[0] === 'string' && isPlainVar({type: a[1]}) ? stable([a[0], a[1], !!a[2]]) : null;
        case 'K': return Array.isArray(a) && a.length === 7 && typeof a[6] === 'string' ? stable(a) : null;
        case 'C': return Array.isArray(a) && a.length === 6 && typeof a[0] === 'string' && MD5_RE.test(a[1]) && Number.isFinite(a[5]) ? stable(a) : null;
        case 'S': return Array.isArray(a) && a.length === 4 && typeof a[0] === 'string' && MD5_RE.test(a[1]) && Number.isFinite(a[3]) ? stable(a) : null;
        case 'P': return a && ['x', 'y', 'size', 'direction'].every(n => Number.isFinite(a[n])) ? stable(a) : null;
        default: return stable(a);
        }
    } catch (e) { return k[0] === 'X' && (v === '' || /^(https?:|data:)/.test(v)) ? v : null; }
};

class Authority {
    constructor ({session, room, charter, csig, ownerPub, key, entries, relay, pv}) {
        this.s = session;
        this.room = room;
        this.charter = charter;
        this.csig = csig;
        this.signed = JSON.parse(JSON.stringify(charter)); // the exact rules csig belongs to
        this.ownerPub = ownerPub;
        this.key = key;
        // Checks passcodes. It works like the passcode itself, so only people already inside ever receive it.
        this.pv = pv || null;
        this.relay = !!relay;
        this.doc = new Doc(entries);
        this.seq = 1;
        this.epoch = rid(8);
        this.peers = new Map();
        this.locks = new Map();
        this.wants = new Map();
        this.chat = [];
        this.edits = 0;
        this.fails = 0;
        this.ready = false;
        this.closed = false;
        this.hashed = 0;
        this.timer = setInterval(() => {
            this.fails = Math.max(0, this.fails - 0.2);
            if (this.hashed !== this.seq) { this.hashed = this.seq; this.cast({t: 'hash', q: this.seq, h: this.doc.hashes()}); }
        }, 3000);
    }
    get settings () { return this.charter.settings; }
    get owner () { return this.charter.owner.uid; }
    cast (m, except) { for (const p of this.peers.values()) if (p !== except) p.link.send(m); }
    roleOf (uid) { return uid === this.owner ? 'owner' : (this.charter.roles[uid] || {}).role === 'editor' ? 'editor' : 'viewer'; }
    userList () {
        return [...this.peers.values()].map(p => ({
            sid: p.sid, uid: p.uid, name: p.name, username: p.prof.username, alias: p.prof.alias, color: p.prof.color, role: this.roleOf(p.uid), view: p.view, at: p.at
        }));
    }
    sendUsers () { this.cast({t: 'users', u: this.userList()}); }
    async sign () {
        this.charter.rev++;
        const c = JSON.parse(JSON.stringify(this.charter));
        const sig = await Keys.sign(this.key, signedText(c));
        if (c.rev > this.signed.rev) { this.signed = c; this.csig = sig; }
    }
    async saveCharter () {
        if (this.relay) return;
        await this.sign();
        this.cast({t: 'charter', c: this.signed, s: this.csig, pv: this.pv});
        this.sendUsers();
        await this.s.ownerSaved(this.signed, this.csig, this.pv);
    }

    /* ---------------- letting people in */

    async accept (link) {
        try {
            const hello = await link.wait('hello', 15000);
            if (hello.probe) return this.answerProbe(link);
            if (hello.v !== PROTO) return this.deny(link, 'version', 'The two of you are using different versions of Collab.');
            if (!this.ready || this.closed) return this.deny(link, 'busy', 'The collab is still starting.');
            if (this.peers.size >= CONFIG.MAX_PEERS) return this.deny(link, 'full', 'This collab is full.');
            const n = rid(18);
            const pass = this.settings.pass;
            const got = link.wait('auth', 180000);
            got.catch(() => {});
            link.send({
                t: 'chal', n, pub: this.key.pub, sig: await Keys.sign(this.key, `host|${this.room.pid}|${str(hello.n)}|${str(hello.pub)}`),
                relay: this.relay, pass: pass ? {salt: pass.salt, iter: pass.iter} : null
            });
            const a = await got;
            const uid = await Keys.uidOf(str(hello.pub));
            if (!(await Keys.verify(hello.pub, str(a.sig), `guest|${this.room.pid}|${n}|${this.key.pub}`))) return this.deny(link, 'auth', 'Your identity could not be confirmed.');
            const ban = this.charter.bans[uid];
            if (ban) return this.deny(link, 'kicked', ban.reason);
            if (pass && uid !== this.owner) {
                if (this.fails > 5) await sleep(Math.min(8000, this.fails * 400));
                const want = await passProof(this.pv, n);
                if (str(a.proof) !== want) { this.fails++; return this.deny(link, a.proof ? 'pass-wrong' : 'pass', 'That passcode is not right.'); }
            }
            const prof = cleanProfile(a.prof);
            if (!prof) return this.deny(link, 'name', 'Set an alias of 3 to 25 characters without spaces first.');
            if (link.closed || this.closed) return;
            await this.admit(link, uid, prof, a);
        } catch (e) {
            if (e && e.message && !link.closed) warn('join failed:', e.message);
            link.close();
        }
    }
    answerProbe (link) {
        link.send({t: 'probe', open: this.ready && !this.closed, n: this.peers.size, relay: this.relay});
        setTimeout(() => link.close(), 1500);
    }
    deny (link, code, reason) {
        link.send({t: 'denied', code, reason});
        setTimeout(() => link.close(), 800);
    }
    /** "User", "User (2)", "User (3)". */
    freeName (prof) {
        const base = displayName(prof);
        const taken = new Set([...this.peers.values()].map(p => p.name.toLowerCase()));
        if (!taken.has(base.toLowerCase())) return base;
        let i = 2;
        while (taken.has(`${base} (${i})`.toLowerCase())) i++;
        return `${base} (${i})`;
    }
    async admit (link, uid, prof, a) {
        const sid = rid(6);
        const p = {sid, uid, prof, link, name: this.freeName(prof), view: null, at: Date.now(), live: false, has: new Set(), chatT: [], opT: 0};
        this.peers.set(sid, p);
        if (!this.relay && uid !== this.owner) {
            const r = this.charter.roles[uid] || {role: 'viewer'};
            this.charter.roles[uid] = {role: r.role, name: displayName(prof), color: prof.color, username: prof.username, seen: Date.now()};
            await this.sign();
        }
        link.on('close', () => this.gone(p));
        link.on('msg', m => { try { this.onMsg(p, m); } catch (e) { warn('bad message', e); } });
        link.on('fast', m => { if (Array.isArray(m) && m.length < 8) for (const o of this.peers.values()) if (o !== p) o.link.sendFast([sid, ...m]); });
        link.on('bulk', (it, b) => this.onBulk(p, it, b));
        const known = a.have === this.epoch;
        link.send({
            t: 'welcome', sid, uid, name: p.name, epoch: this.epoch, q: this.seq, relay: this.relay, edits: this.edits,
            c: this.signed, cs: this.csig, opub: this.ownerPub, pv: this.pv,
            u: this.userList(), l: [...this.locks], chat: this.settings.chat ? this.chat.slice() : [], sync: link.local ? 'none' : known ? 'doc' : 'snap'
        });
        if (link.local) p.live = true;
        else if (known) { p.live = true; link.send({t: 'doc', q: this.seq, a: null, e: this.doc.entries()}); } else if (!a.peek) await this.sendSnapshot(p);
        if (!this.peers.has(sid)) return;
        this.sendUsers();
        if (!link.local) this.system(`${p.name} joined`);
        if (!this.relay && uid !== this.owner) await this.saveCharter();
    }
    async sendSnapshot (p) {
        p.live = true; // from this moment on every edit is sent, and the snapshot below holds everything before it
        const q = this.seq;
        const json = internal(() => vm.toJSON(null, {allowOptimization: false}));
        const entries = this.doc.entries();
        const ids = new Set();
        const o = JSON.parse(json);
        for (const t of o.targets) for (const c of [...t.costumes, ...t.sounds]) if (c.md5ext) ids.add(c.md5ext);
        for (const f of o.customFonts || []) if (f.md5ext) ids.add(f.md5ext);
        for (const [k, v] of entries) if (k[0] === 'C' || k[0] === 'S') ids.add(md5Of(v));
        const files = [];
        for (const id of ids) { const d = Assets.get(id); if (d) files.push(['asset', id, d]); }
        const zip = vm._projectZip;
        for (const n of Object.keys(zip && zip.files || {})) if (n.startsWith('extraAssets/') && !zip.files[n].dir) files.push(['file', n, await zip.files[n].async('uint8array')]);
        const body = await gzip(enc.encode(JSON.stringify({q, epoch: this.epoch, json, e: entries})));
        if (p.link.closed) return;
        p.link.sendBulk({k: 'snap', n: files.length, total: body.length + files.reduce((s, f) => s + f[2].byteLength, 0)}, body);
        for (const [k, id, d] of files) { p.has.add(id); p.link.sendBulk({k, id}, d); }
    }
    gone (p) {
        if (!this.peers.delete(p.sid)) return;
        for (const [k, sid] of [...this.locks]) if (sid === p.sid) this.locks.delete(k);
        this.cast({t: 'locks', l: [...this.locks]});
        this.sendUsers();
        if (!this.closed) this.system(p.kicked ? `${p.name} was removed` : `${p.name} left`);
    }

    /* ---------------- requests */

    onMsg (p, m) {
        const role = this.roleOf(p.uid);
        const owner = role === 'owner' && !this.relay;
        const editor = role !== 'viewer';
        switch (m.t) {
        case 'op': return this.onOp(p, m, role);
        case 'need': return Array.isArray(m.a) && m.a.slice(0, 500).forEach(id => this.give(p, str(id)));
        case 'needdoc': {
            if (!Array.isArray(m.a)) return;
            const tids = m.a.slice(0, 2000).map(String);
            return p.link.send({t: 'doc', q: this.seq, a: tids, e: tids.flatMap(t => [...this.doc.keys(t)].map(k => [k, this.doc.get(k)]))});
        }
        case 'lock': {
            const k = str(m.k, 600);
            if (!editor || !this.doc.has(k) || !'CS'.includes(k[0])) return;
            for (const [o, sid] of [...this.locks]) if (sid === p.sid && o !== k) this.locks.delete(o);
            if (!this.locks.has(k)) this.locks.set(k, p.sid);
            return this.cast({t: 'locks', l: [...this.locks]});
        }
        case 'unlock':
            for (const [o, sid] of [...this.locks]) if (sid === p.sid) this.locks.delete(o);
            return this.cast({t: 'locks', l: [...this.locks]});
        case 'view':
            p.view = {tab: +m.v.tab || 0, tid: str(m.v.tid)};
            return this.cast({t: 'view', sid: p.sid, v: p.view});
        case 'val':
            if (!editor || JSON.stringify(m).length > 2e6) return;
            this.edits++;
            return this.cast({t: 'val', tid: str(m.tid), vid: str(m.vid, 300), v: m.v}, p);
        case 'mon':
            if (editor) this.cast({t: 'mon', id: str(m.id, 300), on: !!m.on}, p);
            return;
        case 'chat': return this.onChat(p, m);
        case 'snapme': return this.sendSnapshot(p);
        case 'typing':
            if (this.settings.chat) this.cast({t: 'typing', sid: p.sid}, p);
            return;
        case 'react': {
            const c = this.chat.find(x => x.id === m.id);
            const e = str(m.e, 8);
            if (!c || !this.settings.chat || !REACTIONS.includes(e)) return;
            const s = new Set(c.rx[e] || []);
            if (!s.delete(p.uid)) s.add(p.uid);
            c.rx[e] = [...s];
            return this.cast({t: 'react', id: c.id, rx: c.rx});
        }
        case 'delmsg': {
            const c = this.chat.find(x => x.id === m.id);
            if (!c || (c.uid !== p.uid && !owner)) return;
            this.chat = this.chat.filter(x => x !== c);
            return this.cast({t: 'delmsg', id: c.id});
        }
        case 'handover':
            // The owner is back and has taken the relay's copy.
            if (role === 'owner' && this.relay) { this.cast({t: 'handover'}); this.s.relayDone(); }
            return;
        default:
        }
        if (!owner) return;
        switch (m.t) {
        case 'role': {
            const uid = str(m.uid);
            if (uid === this.owner || !this.charter.roles[uid]) return;
            this.charter.roles[uid].role = m.role === 'editor' ? 'editor' : 'viewer';
            if (m.role !== 'editor') for (const o of this.peers.values()) if (o.uid === uid) for (const [k, sid] of [...this.locks]) if (sid === o.sid) this.locks.delete(k);
            this.cast({t: 'locks', l: [...this.locks]});
            return this.saveCharter();
        }
        case 'kick': {
            const uid = str(m.uid);
            if (uid === this.owner) return;
            const reason = str(m.reason, 300).trim() || `You have been kicked from ${p.name}'s collab`;
            const known = this.charter.roles[uid] || {};
            this.charter.bans[uid] = {reason, at: Date.now(), name: known.name || 'Someone', color: known.color || PFP_COLORS[0]};
            delete this.charter.roles[uid];
            for (const o of [...this.peers.values()]) {
                if (o.uid !== uid) continue;
                o.kicked = true;
                o.link.send({t: 'kick', reason});
                this.gone(o);
                setTimeout(() => o.link.close(), 1500);
            }
            return this.saveCharter();
        }
        case 'unban': delete this.charter.bans[str(m.uid)]; return this.saveCharter();
        case 'forget': if (![...this.peers.values()].some(o => o.uid === m.uid)) { delete this.charter.roles[str(m.uid)]; return this.saveCharter(); } return;
        case 'set': {
            for (const k of Object.keys(DEFAULT_SETTINGS)) if (k !== 'pass' && typeof m.s[k] === 'boolean') this.settings[k] = m.s[k];
            if (has(m.s, 'pass')) {
                const n = m.s.pass;
                this.settings.pass = n && typeof n.verifier === 'string' ? {salt: str(n.salt), iter: +n.iter} : null;
                this.pv = this.settings.pass ? str(n.verifier) : null;
            }
            return this.saveCharter();
        }
        default:
        }
    }
    onChat (p, m) {
        if (!this.settings.chat) return;
        const now = Date.now();
        p.chatT = p.chatT.filter(t => now - t < 6000);
        if (p.chatT.length >= 6) return p.link.send({t: 'note', text: 'You are sending messages too quickly.'});
        const text = str(m.text, CONFIG.CHAT_LIMIT).trim();
        if (!text) return;
        p.chatT.push(now);
        const re = this.chat.find(c => c.id === m.re);
        this.pushChat({
            id: rid(6), sid: p.sid, uid: p.uid, name: p.name, username: p.prof.username, color: p.prof.color, role: this.roleOf(p.uid), text, at: now,
            re: re ? {id: re.id, name: re.name, text: str(re.text, 120)} : null, rx: {}
        });
    }
    system (text) { if (this.settings.chat) this.pushChat({id: rid(6), sys: true, text, at: Date.now(), rx: {}}); }
    pushChat (c) {
        this.chat.push(c);
        if (this.chat.length > CONFIG.CHAT_HISTORY) this.chat.shift();
        this.cast({t: 'chat', c});
    }

    /* ---------------- edits */

    refuse (p, role, k, v, made) {
        if (role === 'viewer') return 'Viewers cannot edit.';
        const kind = k[0];
        const tid = tidOf(k);
        if (kind === 'X') {
            if (k === `X${EXT_ID}`) return 'Collab cannot be changed.';
            return role === 'owner' || this.settings.allowExt ? null : 'The owner turned off importing extensions.';
        }
        if (kind === 'G') return null;
        if (kind === 'V' && subOf(k) === UID_VAR && this.doc.has(k)) return 'The project ID cannot be changed.';
        const t = this.doc.get(`T${tid}`);
        if (kind === 'T') {
            if (t && JSON.parse(t)[0] && (v === null || !JSON.parse(v)[0])) return 'The stage cannot be deleted.';
            if (!t && v !== null && JSON.parse(v)[0]) return 'There is already a stage.';
            return null;
        }
        if (!t && !made.has(tid)) return 'That sprite was deleted.';
        if (kind === 'C' || kind === 'S') {
            const by = this.locks.get(k);
            if (by && by !== p.sid) { const o = this.peers.get(by); return `${o ? o.name : 'Someone'} is editing that ${kind === 'C' ? 'costume' : 'sound'}.`; }
            if (kind === 'C' && v === null && [...this.doc.keys(tid)].filter(q => q[0] === 'C').length < 2) return 'A sprite needs at least one costume.';
        }
        return null;
    }
    onOp (p, m, role) {
        if (!Array.isArray(m.e) || m.e.length > 400000) return;
        m.e = m.e.filter(e => Array.isArray(e) && typeof e[0] === 'string' && KEY_RE.test(e[0]));
        const ok = [];
        const bad = [];
        let why = null;
        const made = new Set(m.e.filter(e => e[0][0] === 'T' && e[1]).map(e => e[0].slice(1)));
        const deletions = m.e.filter(([k, v]) => v === null && (k[0] === 'B' || k[0] === 'T')).length;
        if (role === 'editor' && (deletions >= 30 || m.e.some(([k, v]) => v === null && k[0] === 'T' && this.doc.keys(k.slice(1)).size > 20))) this.s.safetyCopy(p.name);
        for (const e of m.e) {
            const k = e[0];
            let v = e[1];
            if (v !== null) v = typeof v === 'string' && v.length < 8e6 ? validValue(k, v) : null;
            const no = e[1] !== null && v === null ? 'That change was not valid.' : this.refuse(p, role, k, v, made);
            if (no) { why = why || no; bad.push(k); continue; }
            this.doc.put(k, v);
            ok.push([k, v]);
        }
        if (bad.length) {
            const back = bad.flatMap(k => (k[0] === 'T' && this.doc.has(k) ? [...this.doc.keys(k.slice(1))] : [k]));
            p.link.send({t: 'rej', b: m.b, e: back.map(k => [k, this.doc.has(k) ? this.doc.get(k) : null]), why});
        }
        if (!ok.length) return;
        const fix = this.repair(ok);
        const i = {};
        for (const [k] of ok) if (k[0] === 'V' && m.i && has(m.i, k)) i[k] = m.i[k];
        this.seq++;
        this.edits++;
        this.cast({t: 'op', q: this.seq, by: p.sid, b: m.b, e: ok, i, f: fix.length ? fix : undefined});
        for (const [k, v] of ok) {
            if (v === null) continue;
            if (k[0] === 'C' || k[0] === 'S') { const id = md5Of(v); p.has.add(id); this.spread(id); }
            if (k === 'Gfonts') for (const f of JSON.parse(v) || []) if (f.md5ext) { p.has.add(f.md5ext); this.spread(f.md5ext); }
        }
    }
    /** Two people can each make a valid edit that is broken when combined. Fix the result here, once, for everyone. */
    repair (ok) {
        const fix = [];
        const put = (k, v) => { this.doc.put(k, v); fix.push([k, v]); };
        const code = new Set();
        for (const [k, v] of ok) {
            if (k[0] === 'B') code.add(tidOf(k));
            if (v === null || !'TCSV'.includes(k[0]) || !this.doc.has(k)) continue;
            const a = JSON.parse(this.doc.get(k));
            const at = k[0] === 'T' ? 1 : 0;
            const taken = new Set();
            const pool = k[0] === 'T' ? this.doc.targets().map(t => `T${t}`) : [...this.doc.keys(tidOf(k))].filter(q => q[0] === k[0]);
            for (const q of pool) {
                if (q === k || !this.doc.has(q)) continue;
                const b = JSON.parse(this.doc.get(q));
                if (k[0] !== 'V' || b[1] === a[1]) taken.add(b[at]);
            }
            const free = unused(a[at], taken);
            if (free !== a[at]) { a[at] = free; put(k, stable(a)); }
        }
        for (const tid of code) if (this.doc.has(`T${tid}`)) for (const [k, v] of checkBlocks(this.doc, tid)) if ((this.doc.has(k) ? this.doc.get(k) : null) !== v) put(k, v);
        return fix;
    }

    /* ---------------- assets */

    onBulk (p, it, b) {
        const role = this.roleOf(p.uid);
        if (it.k === 'asset' && role !== 'viewer') {
            const id = str(it.id);
            if (!MD5_RE.test(id)) return;
            p.has.add(id);
            Assets.put(id, b);
            this.spread(id);
        }
        if (it.k === 'proj' && role === 'editor' && this.settings.allowLoad) this.s.loadForRoom(b, p.name);
    }
    spread (id) {
        if (!Assets.get(id)) return;
        for (const p of this.peers.values()) if (p.live && !p.has.has(id)) this.give(p, id);
    }
    give (p, id) {
        const d = MD5_RE.test(id) && Assets.get(id);
        if (!d) return;
        p.has.add(id);
        p.link.sendBulk({k: 'asset', id}, d);
    }

    /** The owner opened a different project: everyone gets a fresh copy. */
    async reseed (entries) {
        this.doc = new Doc(entries);
        this.epoch = rid(8);
        this.seq++;
        this.locks.clear();
        this.cast({t: 'locks', l: []});
        for (const p of [...this.peers.values()]) {
            if (p.link.local) { p.link.send({t: 'reseeded', epoch: this.epoch, q: this.seq}); continue; }
            p.link.send({t: 'reset'});
            await this.sendSnapshot(p);
        }
    }
    close (why) {
        if (this.closed) return;
        if (why) this.cast({t: 'closing', why});
        this.closed = true;
        clearInterval(this.timer);
        const links = [...this.peers.values()].map(p => p.link);
        setTimeout(() => links.forEach(l => l.close()), why ? 700 : 0);
    }
}

/* ------------------------------------------------------------------ Backups */

const Backups = {
    async capture () {
        const files = internal(() => vm.saveProjectSb3DontZip());
        const zip = new vm.exports.JSZip();
        for (const n of Object.keys(files)) zip.file(n, files[n], {compression: /\.(json|svg|wav)$/.test(n) ? 'DEFLATE' : 'STORE'});
        const extra = vm._projectZip && vm._projectZip.files || {};
        for (const n of Object.keys(extra)) if (n.startsWith('extraAssets/')) zip.files[n] = extra[n];
        return zip.generateAsync({type: 'blob', mimeType: 'application/x.scratch.sb3', compressionOptions: {level: 3}});
    },
    async save (kind, note) {
        const pid = projectId();
        const title = Store.title();
        const blob = await this.capture();
        const rec = {id: `${Date.now().toString(36)}-${rid(4)}`, pid, title, kind, note: note || '', at: Date.now(), size: blob.size, blob};
        await DB.put('backups', rec.id, rec);
        await this.prune(pid);
        return rec;
    },
    /** Stores a downloaded snapshot as a project file without opening it. */
    async keep (snap, note) {
        const zip = new vm.exports.JSZip();
        zip.file('project.json', JSON.stringify(snap.json), {compression: 'DEFLATE'});
        for (const [n, d] of snap.files) zip.file(n, d);
        const blob = await zip.generateAsync({type: 'blob', mimeType: 'application/x.scratch.sb3'});
        const rec = {id: `${Date.now().toString(36)}-${rid(4)}`, pid: projectId(), title: Store.title(), kind: 'before', note, at: Date.now(), size: blob.size, blob};
        await DB.put('backups', rec.id, rec);
    },
    async list (pid) { return (await DB.all('backups')).map(([, v]) => v).filter(b => b.pid === pid).sort((a, b) => b.at - a.at); },
    async prune (pid) {
        const all = await this.list(pid);
        const over = (kinds, max) => all.filter(b => kinds.includes(b.kind)).slice(max);
        for (const b of [...over(['auto', 'safety'], CONFIG.MAX_AUTO_BACKUPS), ...over(['manual', 'before'], CONFIG.MAX_MANUAL_BACKUPS)]) await DB.del('backups', b.id);
    },
    async wipe (pid) { for (const b of await this.list(pid)) await DB.del('backups', b.id); }
};

/* ------------------------------------------------------------------ Project ID and whole-project loads */

const projectId = () => {
    const s = runtime.getTargetForStage();
    const v = s && s.variables[UID_VAR];
    return v && PID_RE.test(v.value) ? v.value : null;
};
/** Keeps the project's permanent ID in a stage variable, so it is saved with the file. */
const ensureProjectId = force => {
    const s = runtime.getTargetForStage();
    if (!s) return null;
    const cur = projectId();
    if (cur && (!force || cur === force)) return cur;
    const id = force || newProjectId();
    if (!s.variables[UID_VAR]) {
        s.createVariable(UID_VAR, UID_VAR_NAME, '', false);
        const ws = mainWs();
        const B = SB();
        if (ws && B) { B.Events.disable(); try { ws.createVariable(UID_VAR_NAME, '', UID_VAR, false, false); } catch (e) { /* drawn on the next refresh */ } finally { B.Events.enable(); } }
    }
    s.variables[UID_VAR].value = id;
    return id;
};

const EMPTY_SVG = '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="2" height="2" viewBox="-1 -1 2 2"></svg>';
const blankProject = () => {
    const T = runtime.storage;
    const a = T.createAsset(T.AssetType.ImageVector, 'svg', enc.encode(EMPTY_SVG), null, true);
    const zip = new vm.exports.JSZip();
    zip.file(`${a.assetId}.svg`, a.data);
    const look = name => ({assetId: a.assetId, name, md5ext: `${a.assetId}.svg`, dataFormat: 'svg', bitmapResolution: 1, rotationCenterX: 1, rotationCenterY: 1});
    const base = {variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0, sounds: [], volume: 100};
    return [{
        targets: [
            {...base, isStage: true, name: 'Stage', costumes: [look('backdrop1')], layerOrder: 0},
            {...base, isStage: false, name: 'Sprite1', costumes: [look('costume1')], layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'}
        ],
        monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}, projectVersion: 3
    }, zip];
};
/** Replaces the open project from json plus a zip of its assets. */
const installProject = async (json, zip) => {
    json.projectVersion = 3;
    vm.stopAll();
    await internal(() => vm.deserializeProject(json, zip));
    vm._projectZip = zip;
    runtime.emitProjectLoaded();
    if (vm.renderer) vm.renderer.draw();
};
const hasContent = () => originals().length > 2 || originals().some(t => Object.keys(t.blocks._blocks).length > 0 || Object.keys(t.comments).length > 0);

/* ------------------------------------------------------------------ One person's side of a collab */

class Session extends Emitter {
    constructor () {
        super();
        this.sync = new Sync(this);
        this.clear();
    }
    clear () {
        this.state = 'idle';
        this.room = null;
        this.charter = null;
        this.sid = null;
        this.uid = null;
        this.name = '';
        this.seq = 0;
        this.epoch = null;
        this.users = [];
        this.locks = new Map();
        this.chat = [];
        this.link = null;
        this.auth = null;
        this.peer = null;
        this.roomPeer = null;
        this.relayMode = false;
        this.viaRelay = false;
        this.hold = null;
        this.given = new Set();
        this.dirtyBackup = false;
        this.tainted = false;
        this.progress = null;
        this.run = (this.run || 0) + 1;
    }
    set (state, extra) { this.state = state; this.detail = extra || ''; this.emit('change'); applyRestrictions(); }

    /* ---------------- who may do what */

    get inRoom () { return this.state !== 'idle'; }
    get isOwner () { return !!this.room && this.room.role === 'owner'; }
    get settings () { return this.charter ? this.charter.settings : DEFAULT_SETTINGS; }
    get role () {
        if (!this.room) return 'owner';
        if (this.isOwner) return 'owner';
        const r = this.charter && this.charter.roles[this.uid];
        return r && r.role === 'editor' ? 'editor' : 'viewer';
    }
    canEdit () { return !this.inRoom || (this.state === 'live' && this.role !== 'viewer'); }
    can (what) {
        if (!this.inRoom || this.isOwner) return true;
        const s = this.settings;
        const ed = this.role === 'editor' && this.state === 'live';
        switch (what) {
        case 'edit': return ed;
        case 'save': return !!s.allowSave;
        case 'load': return ed && !!s.allowLoad;
        case 'ext': return ed && !!s.allowExt;
        case 'upload': return ed && !!s.allowImport;
        default: return false;
        }
    }
    whyNot (k) {
        if (!this.canEdit()) return this.state === 'live' ? 'You are a viewer here, so you can play the project but not change it.' : 'Editing is paused until the owner is back online.';
        if (k[0] === 'X' && !this.can('ext')) return 'The owner turned off importing extensions.';
        if ((k[0] === 'C' || k[0] === 'S') && this.lockedBy(k)) return `${this.lockedBy(k)} is editing that ${k[0] === 'C' ? 'costume' : 'sound'}.`;
        return null;
    }
    lockedBy (k) {
        const sid = this.locks.get(k);
        if (!sid || sid === this.sid) return null;
        const u = this.users.find(x => x.sid === sid);
        return u ? u.name : 'Someone';
    }
    denied (why) { if (this.state !== 'live' && this.state !== 'lost') return; if (Date.now() - (this.deniedAt || 0) > 3000) { this.deniedAt = Date.now(); this.toast(why, 'warn'); } }
    toast (text, kind) { UI.toast(text, kind); }
    changed () { this.dirtyBackup = true; }

    send (m) { if (this.link && !this.link.closed) this.link.send(m); }
    offerAsset (id) {
        if (this.given.has(id)) return;
        const d = Assets.get(id);
        if (!d) return;
        this.given.add(id);
        Assets.put(id, d);
        if (this.link && !this.link.local) this.link.sendBulk({k: 'asset', id}, d);
    }
    profile () { return {username: Store.username(), alias: prefs.get('alias') || null, color: myColor()}; }

    /* ---------------- hosting */

    async create () {
        const pid = ensureProjectId();
        const own = (await Rooms.list()).find(r => r.pid === pid && r.role === 'owner');
        if (own) return this.host(own);
        const key = await Keys.make();
        const room = {pid, key: rid(16), fp: key.uid, role: 'owner', title: Store.title(), seen: Date.now(), host: displayName(this.profile())};
        await DB.put('kv', `key:${pid}:${key.uid}`, key);
        room.charter = {v: 1, pid, rev: 1, owner: {uid: key.uid, name: room.host}, settings: {...DEFAULT_SETTINGS}, roles: {}, bans: {}};
        room.csig = await Keys.sign(key, signedText(room.charter));
        await Rooms.save(room);
        return this.host(room);
    }
    async host (room) {
        this.clear();
        const run = this.run;
        const alive = () => { if (this.run !== run) throw new Error('Stopped.'); };
        this.room = room;
        this.charter = room.charter;
        try {
            this.set('connecting', 'Opening your collab');
            this.key = await Keys.forRoom(room.pid, room.fp);
            if (this.key.uid !== room.fp) throw new Error('This browser no longer has the owner key for that collab.');
            this.uid = this.key.uid;
            const hostId = await peerIdFor(room, 'host');
            for (let i = 0; !this.roomPeer; i++) {
                try { this.roomPeer = await openPeer(hostId); } catch (e) {
                    alive();
                    // A page that was just reloaded can hold its old address for a few seconds.
                    if (e.type !== 'unavailable-id' || i > 5) throw e.type === 'unavailable-id' ? new Error('This collab is already open in another tab or window.') : e;
                    await sleep(1500);
                }
            }
            alive();
            const auth = this.auth = new Authority({
                session: this, room, charter: room.charter, csig: room.csig, ownerPub: this.key.pub, key: this.key, entries: [], relay: false, pv: room.pv
            });
            this.roomPeer.on('connection', c => auth.accept(new Link(c)));
            if (room.used && this.settings.offlineEdit) await this.takeBack(alive);
            alive();
            if (this.sync.paused || !this.sync.shadow.m.size) { ensureProjectId(room.pid); this.sync.startFromLive(); }
            auth.doc = new Doc(this.sync.shadow.entries());
            const [mine, theirs] = loopback();
            this.attach(mine);
            await auth.admit(theirs, this.uid, cleanProfile(this.profile()), {});
            await sleep(0);
            auth.ready = true;
            room.used = true;
            room.title = Store.title();
            room.seen = Date.now();
            await Rooms.save(room);
            this.set('live');
        } catch (e) {
            if (this.run === run) { this.teardown(); this.clear(); this.set('idle'); }
            throw e;
        }
    }
    /** If the team kept working while the owner was away, offer their copy. */
    async takeBack (alive) {
        let link;
        try {
            this.set('connecting', 'Checking for work done while you were away');
            const p = await openPeer();
            this.peer = p;
            link = await dial(p, await peerIdFor(this.room, 'relay'), 6000);
            const w = await this.handshake(link, {peek: true});
            alive();
            if (w.edits > 0) {
                const theirs = await UI.confirm({
                    title: 'Your team kept working', ok: 'Use their version', cancel: 'Keep mine',
                    body: `${w.edits} change${w.edits === 1 ? ' was' : 's were'} made while you were offline. The version you do not pick is kept in Backups.`
                });
                link.send({t: 'snapme'});
                const snap = await this.receiveSnapshot(link);
                alive();
                if (theirs) {
                    await Backups.save('before', 'Your version, before using the team\'s').catch(e => warn(e));
                    await this.applySnapshot(snap);
                    this.sync.adopt(snap.entries);
                    this.tainted = false;
                    for (let i = 0; i < 100 && this.sync.inbox.size; i++) await sleep(50);
                } else await Backups.keep(snap, 'The team\'s version from while you were away');
            }
            link.send({t: 'handover'});
            await sleep(300);
        } catch (e) { if (e && e.code !== 'offline') warn('no relay:', e.message || e.reason); } finally { if (link) link.close(); }
    }
    async ownerSaved (charter, csig, pv) {
        this.room.charter = charter;
        this.room.csig = csig;
        this.room.pv = pv;
        this.room.title = Store.title();
        this.room.seen = Date.now();
        await Rooms.save(this.room);
    }
    /** New secret, new address. The old link and everyone on it are cut off. */
    async resetLink () {
        const room = this.room;
        this.auth.close('reset');
        await sleep(800);
        room.key = rid(16);
        await Rooms.save(room);
        this.teardown();
        await this.host(room);
    }
    async stopHosting () {
        this.auth.close('ended');
        await sleep(800);
        this.teardown();
        this.clear();
        this.set('idle');
    }
    /** Loads a whole project into the room this browser is hosting. */
    async loadForRoom (input, by) {
        this.sync.paused = true;
        const before = {json: internal(() => vm.toJSON(null, {allowOptimization: false})), assets: new Map()};
        for (const t of originals()) for (const c of [...t.sprite.costumes, ...t.sprite.sounds]) if (c.md5) { const d = Assets.get(c.md5); if (d) before.assets.set(c.md5, d); }
        try {
            if (by) await Backups.save('safety', `Before ${by} loaded a project`).catch(e => warn(e));
            await rawLoadProject(input);
        } catch (e) {
            // A half-loaded project must never reach the room. Put the old one back.
            const zip = new vm.exports.JSZip();
            for (const [n, d] of before.assets) zip.file(n, d);
            await installProject(JSON.parse(before.json), zip);
            this.sync.adopt(this.auth.doc.entries());
            throw e;
        }
        ensureProjectId(this.room.pid);
        await this.auth.reseed(this.sync.startFromLive());
        if (by) this.toast(`${by} loaded a project into the collab.`);
        this.changed();
    }
    safetyCopy (name) {
        if (Date.now() - (this.safetyAt || 0) < 60000) return;
        this.safetyAt = Date.now();
        Backups.save('safety', `Before a large delete by ${name}`).catch(e => warn(e));
    }

    /* ---------------- joining */

    async join (code, pass) {
        const saved = await Rooms.get(code.pid, code.fp);
        if (saved && saved.role === 'owner') {
            if (projectId() !== saved.pid) throw new Error('This is your own collab. Open the project it belongs to, then choose Go live.');
            return this.host(saved);
        }
        this.clear();
        const run = this.run;
        this.room = {pid: code.pid, key: code.key, fp: code.fp, role: 'member', title: saved && saved.title || '', host: saved && saved.host || '', seen: Date.now(), pv: saved && saved.key === code.key ? saved.pv : null, rev: saved && saved.rev || 0};
        this.pass = pass || null;
        try {
            this.set('connecting', 'Finding the owner');
            this.key = await Keys.forRoom(code.pid, code.fp);
            this.uid = this.key.uid;
            await this.connect(run);
        } catch (e) {
            if (this.run === run) { this.teardown(); this.clear(); this.set('idle'); }
            throw e;
        }
    }
    async connect (run) {
        const alive = () => { if (this.run !== run) throw new Error('Stopped.'); };
        if (!this.peer || this.peer.destroyed) this.peer = await openPeer();
        alive();
        const {link, relay} = await this.reach();
        if (this.run !== run) { link.close(); throw new Error('Stopped.'); }
        this.hold = [];
        const w = await this.handshake(link, {have: this.epoch && !this.tainted && this.sync.shadow.m.size ? this.epoch : null, relay}).catch(e => { link.close(); throw e; });
        if (this.run !== run) { link.close(); throw new Error('Stopped.'); }
        this.attach(link);
        this.welcome(w);
        if (w.sync === 'snap') {
            const first = !this.epoch;
            this.set('joining', 'Downloading the project');
            const snap = await this.receiveSnapshot(link);
            alive();
            await this.applySnapshot(snap, first);
            alive();
            this.sync.adopt(snap.entries);
            this.tainted = false;
            this.seq = snap.q;
            this.epoch = snap.epoch;
        } else {
            this.sync.paused = false;
            link.unhold();
        }
        const held = this.hold;
        this.hold = null;
        for (const m of held) if (!(m.t === 'op' && m.q <= this.seq)) this.onMsg(m);
        this.viaRelay = w.relay;
        this.room.title = Store.title();
        await Rooms.save(this.room);
        this.set('live');
        applyRestrictions();
    }
    /**
     * Calls the owner and a possible stand-in at the same time, because the service needs several seconds to
     * confirm that nobody is at an address. The owner is preferred whenever both answer.
     */
    async reach () {
        const drop = p => p.then(l => l.close(), () => {});
        const host = dial(this.peer, await peerIdFor(this.room, 'host'));
        const relay = dial(this.peer, await peerIdFor(this.room, 'relay'), 9000);
        relay.catch(() => {});
        host.catch(() => {});
        const standIn = relay.then(async l => { await sleep(1200); return l; });
        standIn.catch(() => {});
        try {
            const first = await Promise.race([host.then(l => ({link: l, relay: false})), standIn.then(l => ({link: l, relay: true}), () => new Promise(() => {}))]);
            drop(first.relay ? host : relay);
            return first;
        } catch (e) {
            if (e.code === 'offline') { try { return {link: await relay, relay: true}; } catch (_) { throw e; } }
            drop(relay);
            throw e;
        }
    }
    async handshake (link, {have, peek, relay} = {}) {
        const n = rid(18);
        link.send({t: 'hello', v: PROTO, pub: this.key.pub, n});
        const c = await link.wait('chal');
        if (!(await Keys.verify(str(c.pub), str(c.sig), `host|${this.room.pid}|${n}|${this.key.pub}`))) throw new Error('The host could not prove who they are.');
        const who = await Keys.uidOf(c.pub);
        // The link names the owner's key, so nobody else can answer in their place.
        if (!c.relay && who !== this.room.fp) throw new Error('Someone other than the owner answered. The connection was refused.');
        let proof = null;
        if (c.pass && !this.isOwner) {
            if (this.pass) this.room.pv = await passVerifier(this.pass, c.pass.salt, clamp(+c.pass.iter, 1000, 1e6));
            if (this.room.pv) proof = await passProof(this.room.pv, c.n);
        }
        link.send({t: 'auth', sig: await Keys.sign(this.key, `guest|${this.room.pid}|${c.n}|${c.pub}`), proof, prof: this.profile(), have, peek});
        const w = await link.wait('welcome', 25000);
        if (!w.c || w.c.pid !== this.room.pid || !(await verifyCharter(w.c, w.cs, w.opub, this.room.fp))) throw new Error('The room rules were not signed by the owner.');
        if (c.relay && !this.isOwner) {
            if (!w.c.settings.offlineEdit || (w.c.roles[who] || {}).role !== 'editor') throw new Error('That stand-in host is not allowed by the owner.');
            if (w.c.rev < (this.room.rev || 0)) throw new Error('That stand-in host is using old rules.');
        }
        return w;
    }
    welcome (w) {
        this.sid = w.sid;
        this.name = w.name;
        this.setCharter(w.c, w.cs, w.opub, w.pv);
        this.users = w.u;
        this.locks = new Map(w.l);
        this.chat = w.chat.slice();
        this.room.host = w.c.owner.name;
        this.emit('change');
        this.emit('chat');
    }
    setCharter (c, cs, opub, pv) {
        const was = this.role;
        const old = this.charter;
        this.charter = c;
        this.csig = cs;
        if (opub) this.ownerPub = opub;
        this.pv = pv || null;
        if (!this.isOwner) {
            this.room.rev = c.rev;
            this.room.pv = pv || null;
            this.room.savedRole = this.role;
            Rooms.save(this.room).catch(() => {});
            if (old && this.state === 'live' && was !== this.role) {
                this.toast(this.role === 'editor' ? 'You are now an editor.' : 'You are now a viewer. You can still play the project.', this.role === 'editor' ? 'ok' : 'warn');
                this.sync.wsFull = true;
            }
        }
        applyRestrictions();
        this.emit('change');
    }
    receiveSnapshot (link) {
        return new Promise((resolve, reject) => {
            let snap = null;
            let left = 0;
            let got = 0;
            let total = 0;
            const files = [];
            const early = [];
            const end = (f, v) => { a(); b(); c(); clearInterval(t); this.progress = null; f(v); };
            const finish = async () => {
                try {
                    const o = JSON.parse(dec.decode(await gunzip(snap)));
                    end(resolve, {q: o.q, epoch: o.epoch, json: JSON.parse(o.json), entries: o.e, files});
                } catch (e) { end(reject, new Error('The project arrived damaged. Try again.')); }
            };
            let last = Date.now();
            const a = link.on('bulk', (it, bytes) => {
                last = Date.now();
                if (it.k === 'snap') { snap = bytes; left = it.n; total = it.total; } else if (it.k === 'asset') {
                    Assets.put(it.id, bytes);
                    if (snap) { files.push([it.id, bytes]); left--; } else early.push(it.id);
                } else if (it.k === 'file' && snap) { files.push([it.id, bytes]); left--; }
                if (snap && left <= 0) finish();
            });
            const b = link.on('progress', (it, n) => { last = Date.now(); got += n; this.progress = total ? Math.min(1, got / total) : 0; this.emit('progress'); });
            const c = link.on('close', () => end(reject, new Error('The connection closed during the download.')));
            const t = setInterval(() => { if (Date.now() - last > 45000) end(reject, new Error('The download stalled.')); }, 2000);
            queueMicrotask(() => link.unhold());
        });
    }
    async applySnapshot (snap, first) {
        const stage = snap.json && Array.isArray(snap.json.targets) && snap.json.targets.find(t => t.isStage);
        if (!stage || !stage.costumes.length) throw new Error('The project arrived incomplete, so your editor was left as it was.');
        this.sync.paused = true;
        this.tainted = true;
        if (first && !this.isOwner && hasContent()) await Backups.save('before', 'Your project before joining a collab').catch(e => warn(e));
        // Extensions first: anything the room does not use goes, anything it needs is offered to the user.
        const wanted = new Map(snap.entries.filter(([k]) => k[0] === 'X').map(([k, v]) => [k.slice(1), v]));
        const extra = [...extMgr._loadedExtensions.keys()].filter(id => id !== EXT_ID && !wanted.has(id));
        for (const id of extra) internal(() => extMgr.removeExtension(id));
        if (extra.length) this.toast(`Removed ${extra.length === 1 ? `the "${extra[0]}" extension` : `${extra.length} extensions`} this collab does not use.`);
        for (const [id, url] of wanted) {
            if (extMgr.isExtensionLoaded(id)) continue;
            this.set('joining', `Loading the ${id} extension`);
            if (!(await loadRoomExtension(id, url))) throw new Error(`This collab uses the "${id}" extension. Allow it to join.`);
        }
        this.set('joining', 'Opening the project');
        const zip = new vm.exports.JSZip();
        for (const [n, d] of snap.files) zip.file(n, d);
        const was = vm.editingTarget && vm.editingTarget.id;
        await installProject(snap.json, zip);
        if (was && targetById(was)) vm.setEditingTarget(was);
    }
    attach (link) {
        this.link = link;
        link.on('msg', m => { if (this.link === link) { if (this.hold && m.t !== 'closing' && m.t !== 'kick') this.hold.push(m); else this.onMsg(m); } });
        link.on('fast', m => { if (this.link === link) this.emit('cursor', m); });
        link.on('bulk', (it, b) => {
            if (it.k !== 'asset') return;
            Assets.put(str(it.id), b);
            this.given.add(it.id);
            this.sync.assetArrived();
        });
        link.on('close', () => { if (this.link === link) this.lost(); });
    }

    /* ---------------- messages */

    onMsg (m) {
        switch (m.t) {
        case 'welcome': this.welcome(m); this.epoch = m.epoch; this.seq = m.q; return; // only the host's own loopback
        case 'op': this.seq = m.q; this.sync.onOp(m); return;
        case 'rej': this.sync.onReject(m); if (m.why) this.denied(m.why); return;
        case 'hash': this.sync.onHashes(m); return;
        case 'doc': if (m.a === null) this.seq = m.q; this.sync.onDoc(m); return;
        case 'users': this.users = m.u; this.emit('change'); return;
        case 'charter':
            verifyCharter(m.c, m.s, this.ownerPub, this.room.fp).then(ok => { if (ok && this.room && m.c.rev >= (this.charter.rev || 0)) this.setCharter(m.c, m.s, null, m.pv); });
            return;
        case 'locks': this.locks = new Map(m.l); this.emit('locks'); return;
        case 'view': { const u = this.users.find(x => x.sid === m.sid); if (u) { u.view = m.v; this.emit('change'); } return; }
        case 'val': {
            const t = targetById(m.tid);
            const v = t && t.variables[m.vid];
            if (v) { v.value = m.v; }
            return;
        }
        case 'mon': this.sync.quiet(() => { try { runtime.monitorBlocks.changeBlock({id: m.id, element: 'checkbox', value: m.on}, runtime); } catch (e) { /* not listed in this toolbox */ } }); return;
        case 'chat': this.chat.push(m.c); if (this.chat.length > CONFIG.CHAT_HISTORY) this.chat.shift(); this.emit('chat', m.c); return;
        case 'react': { const c = this.chat.find(x => x.id === m.id); if (c) { c.rx = m.rx; this.emit('chat'); } return; }
        case 'delmsg': this.chat = this.chat.filter(x => x.id !== m.id); this.emit('chat'); return;
        case 'typing': this.emit('typing', m.sid); return;
        case 'note': this.toast(m.text, 'warn'); return;
        case 'reset': this.reload(); return;
        case 'reseeded': this.epoch = m.epoch; this.seq = m.q; return;
        case 'handover': this.dropLink(); this.lost(200); return;
        case 'closing': this.ended(m.why); return;
        case 'kick': this.kicked(str(m.reason, 300)); return;
        default:
        }
    }
    /** The owner opened another project; a new snapshot follows. */
    async reload () {
        const link = this.link;
        this.hold = [];
        this.set('joining', 'The project was replaced');
        try {
            const snap = await this.receiveSnapshot(link);
            if (this.link !== link) return;
            await this.applySnapshot(snap);
            this.sync.adopt(snap.entries);
            this.tainted = false;
            this.seq = snap.q;
            this.epoch = snap.epoch;
            const held = this.hold;
            this.hold = null;
            for (const m of held) if (!(m.t === 'op' && m.q <= this.seq)) this.onMsg(m);
            this.set('live');
        } catch (e) { warn(e); if (this.link === link) link.close(); }
    }

    /* ---------------- losing and regaining the host */

    dropLink () { const l = this.link; this.link = null; if (l) l.close(); }
    async lost (wait = 600) {
        if (!this.room || this.isOwner || this.state === 'idle' || this.retrying) return;
        this.link = null;
        this.users = this.users.filter(u => u.sid === this.sid);
        this.locks = new Map();
        const run = this.run;
        const had = !!this.epoch;
        if (!had) return; // the first join reports its own error
        this.retrying = true;
        this.set('lost', 'The owner is offline');
        let misses = 0;
        // Edits that were on their way when the line dropped are sent again after reconnecting.
        const unsent = [...this.sync.pending.keys()].map(k => [k, this.sync.shadow.has(k) ? this.sync.shadow.get(k) : null]);
        this.sync.pending.clear();
        try {
            while (this.run === run && this.room) {
                await sleep(wait + Math.random() * 500);
                if (this.run !== run) return;
                try {
                    this.sync.paused = true;
                    await this.connect(run);
                    if (unsent.length && this.canEdit()) this.sync.resend(unsent);
                    this.toast(this.viaRelay ? 'The owner is away. The team is still connected.' : 'Reconnected.', 'ok');
                    return;
                } catch (e) {
                    if (this.run !== run) return;
                    if (e.code === 'kicked' || e.code === 'pass' || e.code === 'pass-wrong' || e.code === 'version') { this.refused(e); return; }
                    this.hold = null;
                    this.link = null;
                    this.sync.paused = this.tainted;
                    this.set('lost', 'The owner is offline');
                    if (e.code === 'offline' && ++misses >= 1 && this.role === 'editor' && this.settings.offlineEdit && await this.becomeRelay(run)) return;
                }
                wait = Math.min(wait * 1.6 + 400, 8000);
            }
        } finally { this.retrying = false; }
    }
    refused (e) {
        if (e.code === 'kicked') return this.kicked(e.reason);
        this.leaveNow();
        UI.alert({title: 'Could not rejoin', body: e.reason || 'The owner changed how this collab works. Join again with the current link and passcode.'});
    }
    async becomeRelay (run) {
        let p;
        try { p = await openPeer(await peerIdFor(this.room, 'relay')); } catch (e) { return false; } // another editor was faster
        if (this.run !== run) { p.destroy(); return true; }
        this.roomPeer = p;
        this.relayMode = this.viaRelay = true;
        const auth = this.auth = new Authority({
            session: this, room: this.room, charter: this.charter, csig: this.csig, ownerPub: this.ownerPub, key: this.key, entries: this.sync.shadow.entries(), relay: true, pv: this.pv
        });
        auth.epoch = this.epoch;
        auth.seq = this.seq + 1;
        const [mine, theirs] = loopback();
        this.attach(mine);
        await auth.admit(theirs, this.uid, cleanProfile(this.profile()), {});
        await sleep(0);
        p.on('connection', c => auth.accept(new Link(c)));
        auth.ready = true;
        this.sync.pending.clear();
        this.sync.paused = false;
        this.set('live');
        this.toast('The owner is away. You can keep editing, and they can pick up your work when they return.', 'ok');
        // Step aside as soon as the owner is reachable again.
        this.probe = setInterval(async () => {
            if (this.run !== run || !this.relayMode) return clearInterval(this.probe);
            try {
                const l = await dial(this.peer && !this.peer.destroyed ? this.peer : this.peer = await openPeer(), await peerIdFor(this.room, 'host'), 5000);
                l.send({t: 'hello', probe: true});
                const r = await l.wait('probe', 4000);
                l.close();
                if (r.open && this.relayMode) { auth.cast({t: 'handover'}); this.relayDone(); }
            } catch (e) { /* still away */ }
        }, 10000);
        return true;
    }
    relayDone () {
        if (!this.relayMode) return;
        this.relayMode = false;
        clearInterval(this.probe);
        const auth = this.auth;
        const p = this.roomPeer;
        this.auth = this.roomPeer = null;
        setTimeout(() => { auth.close(); p.destroy(); }, 600);
        this.link = null;
        this.epoch = 'relay-ended';
        this.lost(900);
    }

    /* ---------------- leaving */

    teardown () {
        clearInterval(this.probe);
        const l = this.link;
        this.link = null;
        if (l) l.close();
        if (this.auth) this.auth.close();
        for (const p of [this.peer, this.roomPeer]) if (p) { try { p.destroy(); } catch (e) { /* gone */ } }
        this.sync.paused = true;
        this.sync.reset();
        UI.cursors.clear();
    }
    /** Ends this side. When saving is off, the project does not stay behind. */
    leaveNow () {
        const wipe = this.epoch && !this.isOwner && !this.settings.allowSave;
        this.teardown();
        this.clear();
        clearInviteFromUrl();
        const done = wipe ? wipeEditor() : Promise.resolve();
        this.set('idle');
        return done;
    }
    async forget () { const r = this.room; if (r) await Rooms.remove(r); }
    async kicked (reason) {
        const r = this.room;
        const mine = this.isOwner;
        this.teardown();
        this.clear();
        clearInviteFromUrl();
        this.set('idle');
        if (!mine) { await wipeEditor(); if (r) { await Rooms.remove(r); await Backups.wipe(r.pid).catch(() => {}); } }
        UI.kicked(reason || 'You have been kicked from this collab');
    }
    async ended (why) {
        const r = this.room;
        const host = this.charter ? this.charter.owner.name : 'The owner';
        const wiped = !this.settings.allowSave;
        if (why === 'reset' && r) await Rooms.remove(r);
        await this.leaveNow();
        UI.alert({
            title: why === 'reset' ? 'The invite link was reset' : 'The collab ended',
            body: `${why === 'reset' ? `${host} made a new link. Ask them for it to come back.` : `${host} closed the collab.`}${wiped ? ' Your editor was cleared because saving was turned off.' : ''}`
        });
    }
}

/** Empties the editor completely. Used when someone is removed. Other projects' restore points are left alone. */
const wipeEditor = async () => {
    try {
        for (const id of [...extMgr._loadedExtensions.keys()]) if (id !== EXT_ID) internal(() => extMgr.removeExtension(id));
        const [json, zip] = blankProject();
        await installProject(json, zip);
        const ws = mainWs();
        if (ws) ws.clearUndo();
        Assets.clear();
        vm._projectZip = new vm.exports.JSZip();
        Store.setTitle('Project');
        Store.dispatch({type: 'scratch-gui/restore-deletion/RESTORE_UPDATE', state: {restoreFun: null, deletedItem: ''}});
        Store.dispatch({type: 'scratch-gui/project-changed/SET_PROJECT_CHANGED', changed: false});
        Store.dispatch({type: 'scratch-gui/navigation/ACTIVATE_TAB', activeTabIndex: 0});
        ensureProjectId();
    } catch (e) { warn('Could not clear the editor', e); location.replace(location.pathname); }
};
const clearInviteFromUrl = () => {
    try {
        const u = new URL(location.href);
        if (!u.searchParams.has('collabId')) return;
        u.searchParams.delete('collabId');
        history.replaceState(history.state, '', u);
    } catch (e) { /* not allowed here */ }
};
const myColor = () => {
    let c = prefs.get('color');
    if (!PFP_COLORS.includes(c)) { c = PFP_COLORS[randBytes(1)[0] % PFP_COLORS.length]; prefs.set('color', c); }
    return c;
};

/* ------------------------------------------------------------------ Editor guards

   These shape what the editor offers and stop accidents and casual tampering. The rules that matter
   (roles, locks, settings) are checked again by the host, which a guest's devtools cannot reach.
*/

let session = null;
let bypass = 0;
let installing = 0;
/** Runs one of our own editor calls without the guards below. Covers the synchronous part of `fn`. */
const internal = fn => { bypass++; try { return fn(); } finally { bypass--; } };

/**
 * Wraps a method so the wrapper cannot be removed. Other extensions and addons may still replace the
 * method: their version is slotted in underneath and keeps working.
 */
const guard = (obj, name, wrap) => {
    const own = Object.getOwnPropertyDescriptor(obj, name);
    if (own && !own.configurable) return;
    const make = inner => function (...args) { return wrap.call(this, inner.bind(this), args, this); };
    let cur = make(obj[name]);
    Object.defineProperty(obj, name, {
        configurable: false, enumerable: own ? own.enumerable : false,
        get: () => cur,
        set: fn => { if (typeof fn === 'function' && fn !== cur) cur = make(fn); }
    });
};
/**
 * Guards a method on an object and on its class. Addons sometimes put their own version straight on the
 * object, which would otherwise hide a guard that only sits on the class.
 */
const guardBoth = (inst, name, wrap) => {
    const proto = Object.getPrototypeOf(inst);
    const own = Object.getOwnPropertyDescriptor(inst, name);
    guard(proto, name, wrap);
    if (own) guard(inst, name, wrap);
    else Object.defineProperty(inst, name, {configurable: false, enumerable: false, get: () => proto[name], set: fn => { proto[name] = fn; }});
};
const blocked = what => session && !bypass && !session.can(what);
const say = text => { if (session) session.denied(text); };
const MSG = {
    save: 'The owner turned off saving for this collab.',
    load: 'The owner turned off loading projects in this collab. Leave the collab to open another project.',
    ext: 'The owner turned off importing extensions.',
    upload: 'Only the owner can upload files in this collab.',
    edit: 'You are a viewer here, so you can play the project but not change it.'
};
const editMsg = () => (session.state === 'live' ? MSG.edit : 'Editing is paused until the owner is back online.');

const rawLoadProject = async input => {
    installing++;
    try { return await internal(() => vm.loadProject(input)); } finally { installing--; }
};
const loadRoomExtension = async (id, url) => {
    if (extMgr.isExtensionLoaded(id)) return true;
    if (url === '') {
        if (!extMgr.isBuiltinExtension(id)) return false;
        internal(() => extMgr.loadExtensionIdSync(id));
        return true;
    }
    if (!/^(https?|data):/.test(url)) return false;
    // PenguinMod asks the user before running someone else's extension. That prompt always stays.
    const ok = await UI.yieldTo(vm.securityManager.canLoadExtensionFromProject(url));
    if (!ok) return false;
    await internal(() => extMgr.loadExtensionURL(url));
    for (let i = 0; i < 40 && !extMgr.isExtensionLoaded(id); i++) await sleep(50);
    return extMgr.isExtensionLoaded(id);
};

const toBytes = input => {
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return enc.encode(typeof input === 'string' ? input : JSON.stringify(input));
};

/** A teammate may have deleted the block this one is being attached to. Then it simply stays loose. */
const safeMove = (e, blocks) => {
    const oldOk = e.oldParentId === undefined || (blocks[e.oldParentId] && (e.oldInputName === undefined || blocks[e.oldParentId].inputs[e.oldInputName]));
    const newOk = e.newParentId === undefined || blocks[e.newParentId];
    if (oldOk && newOk) return e;
    const m = {type: 'move', blockId: e.blockId, newCoordinate: e.newCoordinate, isFromExpandable: e.isFromExpandable};
    if (oldOk) { m.oldParentId = e.oldParentId; m.oldInputName = e.oldInputName; }
    if (newOk) { m.newParentId = e.newParentId; m.newInputName = e.newInputName; } else {
        const b = mainWs() && mainWs().getBlockById(e.blockId);
        m.newCoordinate = m.newCoordinate || (b ? b.getRelativeToSurfaceXY() : {x: 60, y: 60});
        session.sync.checkAt = Date.now() + 200;
    }
    return m;
};

const restorable = new WeakSet(); // sprites removed by "delete" that "Restore Sprite" may add again

const installVmGuards = () => {
    /* Saving. The backup, restore point, packager and share buttons all go through these. */
    for (const n of ['saveProjectSb3', 'exportSprite']) {
        guardBoth(vm, n, (inner, args) => {
            if (blocked('save')) { say(MSG.save); return Promise.reject(new Error(MSG.save)); }
            const out = inner(...args);
            if (n === 'exportSprite' && bypass) out.then(b => { if (b && typeof b === 'object') restorable.add(b); }, () => {});
            return out;
        });
    }
    for (const n of ['saveProjectSb3Stream', '_saveProjectZip', 'saveProjectSb3DontZip', 'toJSON', 'serializeAssets', 'exportStandaloneBlocks']) {
        guardBoth(vm, n, (inner, args) => { if (!blocked('save')) return inner(...args); say(MSG.save); throw new Error(MSG.save); });
    }

    /* Loading. A refused load resolves without doing anything, because the editor treats a rejection as a crash. */
    guardBoth(vm, 'loadProject', (inner, args) => {
        if (bypass || !session.inRoom) return inner(...args);
        if (session.isOwner || (session.relayMode && session.can('load'))) return session.loadForRoom(args[0]);
        if (session.can('load')) { session.link.sendBulk({k: 'proj'}, toBytes(args[0])); session.toast('Sending your project to the collab.'); return Promise.resolve(); }
        say(MSG.load);
        return Promise.resolve();
    });
    guardBoth(vm, 'deserializeProject', (inner, args) => {
        if (bypass || installing || !session.inRoom || session.isOwner) return inner(...args);
        say(MSG.load);
        return Promise.resolve();
    });

    /* Edits. */
    const none = () => undefined;
    const nothing = () => Promise.resolve();
    const edits = {
        duplicateSprite: nothing, duplicateCostume: nothing, duplicateSound: nothing, addCostumeFromLibrary: nothing, addBackdrop: nothing, shareBlocksToTarget: nothing,
        shareCostumeToTarget: nothing, shareSoundToTarget: nothing, renameSprite: none, renameCostume: none, renameSound: none, reorderTarget: () => false,
        reorderCostume: () => false, reorderSound: () => false, deleteCostume: () => null, deleteSound: () => null, updateSvg: none, updateBitmap: none, updateSoundBuffer: none
    };
    const assetOf = {renameCostume: 'C', deleteCostume: 'C', updateSvg: 'C', updateBitmap: 'C', renameSound: 'S', deleteSound: 'S', updateSoundBuffer: 'S'};
    for (const n of Object.keys(edits)) {
        if (typeof vm[n] !== 'function') continue;
        guardBoth(vm, n, (inner, args) => {
            if (bypass || installing || session.sync.applying) return inner(...args);
            if (blocked('edit')) { say(editMsg()); return edits[n](); }
            const kind = assetOf[n];
            if (kind && session.inRoom && vm.editingTarget) {
                const o = (kind === 'C' ? vm.editingTarget.sprite.costumes : vm.editingTarget.sprite.sounds)[args[0]];
                const who = o && session.lockedBy(key(kind, vm.editingTarget.id, idFor(o)));
                if (who) { say(`${who} is editing that ${kind === 'C' ? 'costume' : 'sound'}.`); return edits[n](); }
            }
            const out = inner(...args);
            session.sync.touch('*');
            if (out && typeof out.then === 'function') out.then(() => session.sync.touch('*'), () => {});
            return out;
        });
    }
    guardBoth(vm, 'deleteSprite', (inner, args) => {
        if (blocked('edit') && !session.sync.applying) { say(editMsg()); return () => Promise.resolve(); }
        if (!session.sync.applying) session.sync.removed.add(args[0]);
        // Deleting also exports the sprite so it can be restored, which is not the user saving it.
        const restore = internal(() => inner(...args));
        session.sync.touch('*');
        return restore;
    });
    guardBoth(vm, 'addSprite', (inner, args) => {
        const file = args[0] instanceof ArrayBuffer || ArrayBuffer.isView(args[0]);
        if (blocked('edit')) { say(editMsg()); return Promise.resolve(); }
        if (file && !restorable.has(args[0]) && blocked('upload')) { say(MSG.upload); return Promise.resolve(); }
        return inner(...args).then(r => { session.sync.touch('*'); return r; });
    });
    let recorderAt = 0;
    for (const n of ['addCostume', 'addSound']) {
        guardBoth(vm, n, (inner, args) => {
            const g = Store.gui();
            if (g && g.modals && g.modals.soundRecorder) recorderAt = Date.now();
            if (blocked('edit')) { say(editMsg()); return Promise.resolve(); }
            const file = args[n === 'addCostume' ? 1 : 0];
            if (file && file.asset && !(n === 'addSound' && Date.now() - recorderAt < 5000) && blocked('upload')) { say(MSG.upload); return Promise.resolve(); }
            return inner(...args).then(r => { session.sync.touch('*'); return r; });
        });
    }
    guardBoth(vm, 'postSpriteInfo', (inner, args) => {
        const t = vm._dragTarget || vm.editingTarget;
        if (blocked('edit') && !(t && t.draggable && vm._dragTarget)) { say(editMsg()); return undefined; }
        const out = inner(...args);
        if (t) session.sync.props.add(t.id);
        return out;
    });
    guardBoth(vm, 'setVariableValue', (inner, args) => {
        const out = inner(...args);
        if (out && session.inRoom && !bypass && session.canEdit()) queueValue(args[0], args[1], args[2]);
        return out;
    });
    for (const n of ['setFramerate', 'setInterpolation', 'setRuntimeOptions', 'setStageSize']) {
        guardBoth(vm, n, (inner, args) => { const out = inner(...args); if (session.inRoom && !session.sync.applying) session.sync.props.add('*opts'); return out; });
    }

    // Redrawing the workspace normally replays every block to the VM a moment later. In a collab that replay
    // could overwrite an edit that arrived in between, and the VM already holds the right blocks anyway.
    guardBoth(vm, 'emitWorkspaceUpdate', (inner, args) => {
        const B = SB();
        if (!session.inRoom || !B) return inner(...args);
        B.Events.disable();
        try { return inner(...args); } finally {
            B.Events.enable();
            const ws = mainWs();
            if (ws) { session.sync.alignArguments(ws, vm.editingTarget); session.sync.checkAt = Date.now() + 500; }
        }
    });

    /* Block edits from the workspace. */
    guard(vm.exports.Blocks.prototype, 'blocklyListen', (inner, args, self) => {
        const e = args[0];
        if (!e || self === runtime.flyoutBlocks) return inner(...args);
        if (self === runtime.monitorBlocks) {
            const out = inner(...args);
            if (e.element === 'checkbox' && session.inRoom && session.canEdit()) session.send({t: 'mon', id: e.blockId, on: !!e.newValue});
            return out;
        }
        const ui = e.type === 'ui' || e.type === 'dragOutside' || e.type === 'endDrag';
        if (!ui && blocked('edit') && e.recordUndo === false) return undefined; // a redraw, not something the user did
        if (!ui && blocked('edit')) { say(editMsg()); session.sync.wsFull = true; return undefined; }
        let out;
        if (!session.inRoom) out = inner(...args);
        else { try { out = inner(e.type === 'move' ? safeMove(e, self._blocks) : e); } catch (x) { warn('Skipped a block event', x.message); session.sync.checkAt = Date.now() + 300; } }
        if (!ui) {
            if (e.type === 'delete') for (const t of originals()) if (t.blocks === self) session.sync.sawDelete.add(t.id);
            if (/^var_/.test(e.type)) session.sync.touch('*');
            else { const t = vm.editingTarget; if (t) session.sync.touch(t.id); for (const o of originals()) if (o.blocks === self) session.sync.touch(o.id); }
        }
        return out;
    });

    /* Extensions, including keeping this one in place. */
    const refuseExt = () => { say(MSG.ext); return Promise.resolve([]); };
    guardBoth(extMgr, 'loadExtensionURL', (inner, args) => {
        if (blocked('ext')) return refuseExt();
        return inner(...args).then(r => { session.sync.touch('*meta'); return r; });
    });
    guardBoth(extMgr, 'loadExtensionIdSync', (inner, args) => { if (blocked('ext')) { say(MSG.ext); return undefined; } return inner(...args); });
    guardBoth(extMgr, 'removeExtension', (inner, args) => {
        if (args[0] === EXT_ID) { UI.toast('Collab stays with this project and cannot be removed.', 'warn'); return undefined; }
        if (blocked('ext')) { say(MSG.ext); return undefined; }
        session.sync.sawDelete.add('*');
        session.sync.touch('*');
        return inner(...args);
    });
    guardBoth(extMgr, 'prepareSwap', (inner, args) => {
        if (args[0] === EXT_ID) { UI.toast('Collab stays with this project and cannot be replaced.', 'warn'); return undefined; }
        return inner(...args);
    });
    guardBoth(extMgr, '_registerExtensionInfo', (inner, args) => (args[1] && args[1].id === EXT_ID && registered ? undefined : inner(...args)));
    guardBoth(extMgr, '_failedLoadingExtensionScript', (inner, args) => inner(...args));
    guardBoth(runtime, '_removeExtensionPrimitive', (inner, args) => (args[0] === EXT_ID ? undefined : inner(...args)));
    const svc = vm.exports.centralDispatch && vm.exports.centralDispatch.services && vm.exports.centralDispatch.services.runtime;
    if (svc) guard(svc, '_removeExtensionPrimitive', (inner, args) => (args[0] === EXT_ID ? undefined : inner(...args)));
};

let registered = false;
/** Called once the editor has finished registering us: pins our entry so nothing can take it out. */
const pinExtension = instance => {
    const map = extMgr._loadedExtensions;
    const service = map.get(EXT_ID);
    if (registered || !service) return;
    registered = true;
    const pin = (o, k, value) => { try { Object.defineProperty(o, k, {value, writable: false, configurable: false, enumerable: false}); } catch (e) { warn('pin', k, e); } };
    const M = Map.prototype;
    pin(map, 'delete', k => (k === EXT_ID ? false : M.delete.call(map, k)));
    pin(map, 'clear', () => { for (const k of [...map.keys()]) if (k !== EXT_ID) M.delete.call(map, k); });
    pin(map, 'set', (k, v) => { if (k !== EXT_ID) M.set.call(map, k, v); return map; });
    pin(extMgr, '_loadedExtensions', map);
    try { Object.defineProperty(runtime, `ext_${EXT_ID}`, {configurable: false, enumerable: true, get: () => instance, set: () => {}}); } catch (e) { warn(e); }
    const info = runtime._blockInfo.find(c => c.id === EXT_ID);
    // If something edits the category list directly, put our category back.
    setInterval(() => {
        if (info && !runtime._blockInfo.includes(info)) {
            const i = runtime._blockInfo.findIndex(c => c.id === EXT_ID);
            if (i >= 0) runtime._blockInfo[i] = info; else { runtime._blockInfo.push(info); runtime.emit('EXTENSION_ADDED', info); }
        }
    }, 1500);
};

const valueQueue = new Map();
const queueValue = (tid, vid, v) => {
    if (!valueQueue.size) setTimeout(() => { for (const m of valueQueue.values()) session.send(m); valueQueue.clear(); }, 40);
    const t = runtime.getTargetById(tid);
    const owner = t && t.variables[vid] ? tid : (runtime.getTargetForStage() || {}).id;
    valueQueue.set(vid, {t: 'val', tid: owner, vid, v});
};

/* ------------------------------------------------------------------ Browser-level portals */

const isFileInput = el => el && el.tagName === 'INPUT' && el.type === 'file';
/** Project pickers follow the "load" rule, every other file picker the "upload" rule. */
const inputBlocked = el => session.inRoom && !session.isOwner && !(/\.(sb3?|pmp?)/.test(el.accept || '') ? session.can('load') : session.can('upload'));
const abort = () => Promise.reject(new DOMException('Blocked by Collab', 'AbortError'));
const stop = e => { e.preventDefault(); e.stopImmediatePropagation(); };

const installPortalGuards = () => {
    guard(HTMLInputElement.prototype, 'click', (inner, args, el) => {
        if (isFileInput(el) && inputBlocked(el)) { say(MSG.upload); return undefined; }
        return inner(...args);
    });
    if (HTMLInputElement.prototype.showPicker) guard(HTMLInputElement.prototype, 'showPicker', (inner, args, el) => {
        if (isFileInput(el) && inputBlocked(el)) { say(MSG.upload); return undefined; }
        return inner(...args);
    });
    guard(HTMLAnchorElement.prototype, 'click', (inner, args, el) => {
        if (el.hasAttribute('download') && blocked('save')) { say(MSG.save); return undefined; }
        return inner(...args);
    });
    if (window.showOpenFilePicker) guard(window, 'showOpenFilePicker', (inner, args) => { if (blocked('load') && blocked('upload')) { say(MSG.load); return abort(); } return inner(...args); });
    if (window.showSaveFilePicker) guard(window, 'showSaveFilePicker', (inner, args) => { if (blocked('save')) { say(MSG.save); return abort(); } return inner(...args); });
    if (window.showDirectoryPicker) guard(window, 'showDirectoryPicker', (inner, args) => { if (blocked('save') || blocked('load')) { say(MSG.save); return abort(); } return inner(...args); });
    const on = (type, f) => window.addEventListener(type, f, true);
    on('click', e => {
        const el = e.composedPath()[0];
        if (!(el instanceof Element) || !session.inRoom || session.isOwner) return;
        if (isFileInput(el) && inputBlocked(el)) { say(MSG.upload); stop(e); return; }
        const a = el.closest('a[download]');
        if (a && blocked('save')) { say(MSG.save); stop(e); return; }
        const item = el.closest('[data-pmc-hide]');
        if (item) stop(e);
    });
    on('change', e => { const el = e.target; if (isFileInput(el) && el.files && el.files.length && inputBlocked(el)) { try { el.value = ''; } catch (_) { /* read only */ } say(MSG.upload); stop(e); } });
    for (const t of ['dragover', 'drop']) on(t, e => {
        if (e.dataTransfer && [...e.dataTransfer.types].includes('Files') && session.inRoom && !session.isOwner && !session.can('upload')) {
            stop(e);
            e.dataTransfer.dropEffect = 'none';
            if (t === 'drop') say(MSG.upload);
        }
    });
    on('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && blocked('save')) { stop(e); say(MSG.save); }
    });
    // Right-clicking a category offers remove and replace. Ours has neither.
    for (const t of ['contextmenu', 'mousedown', 'pointerdown']) on(t, e => {
        if (t !== 'contextmenu' && e.button !== 2) return;
        const cat = e.target instanceof Element && e.target.closest('.scratchCategoryMenuItem');
        if (!cat) return;
        const ours = cat.classList.contains(`scratchCategoryId-${EXT_ID}`);
        if (!ours && !blocked('ext')) return;
        stop(e);
        if (t === 'contextmenu') UI.toast(ours ? 'Collab stays with this project and cannot be removed.' : MSG.ext, 'warn');
    });
    window.addEventListener('pagehide', () => {
        if (session.link && !session.link.local) session.send({t: 'bye'});
        if (session.auth) session.auth.cast({t: 'bye'});
        for (const p of [session.peer, session.roomPeer]) if (p) { try { p.destroy(); } catch (_) { /* closing anyway */ } }
    });
};

/* ------------------------------------------------------------------ Hiding what is not allowed */

const fiberOf = el => { for (const k in el) if (k.startsWith('__reactInternalInstance$') || k.startsWith('__reactFiber$')) return el[k]; return null; };
/** Translation ids used inside an element, so menu items are recognised in every language. */
const messageIds = el => {
    const out = [];
    const walk = (f, d) => {
        for (; f && d < 14; f = f.sibling) {
            const p = f.memoizedProps;
            if (p && typeof p === 'object' && typeof p.id === 'string' && p.defaultMessage !== undefined) out.push(p.id);
            if (f.child) walk(f.child, d + 1);
        }
    };
    const f = fiberOf(el);
    if (f) walk(f.child, 0);
    return out;
};
const localText = (id, fallback) => { try { return ReduxStore.getState().locales.messages[id] || fallback; } catch (e) { return fallback; } };
const LOAD_IDS = ['gui.menuBar.new', 'pm.menuBar.loadFromFolder'];
const SAVE_IDS = ['gui.menuBar.saveNow', 'gui.menuBar.saveAsCopy', 'gui.menuBar.remix', 'gui.menuBar.downloadToComputer', 'tw.saveTo', 'tw.saveAs', 'tw.downloadAs', 'tw.menuBar.package', 'pm.menuBar.ExportToFolder'];
const EDIT_IDS = ['gui.spriteSelectorItem.contextMenuDuplicate', 'gui.spriteSelectorItem.contextMenuDelete', 'tw.spriteSelectorItem.rename'];

const classify = el => {
    const text = el.textContent.trim();
    const ids = messageIds(el);
    const any = list => ids.some(i => list.includes(i));
    if (any(LOAD_IDS) || text === localText('gui.sharedMessages.loadFromComputerTitle', 'Load from your computer')) return 'load';
    if (any(['tw.menuBar.restorePoints'])) return 'restore';
    if (any(['gui.spriteSelectorItem.contextMenuExport'])) return 'save';
    if (any(EDIT_IDS)) return el.closest('[class*="react-contextmenu"],nav') ? 'edit' : null;
    if (any(SAVE_IDS)) return 'save';
    // Anything else in the menu that mentions saving, whatever it ends up being called.
    if (ids.some(i => /save|download(?!Logs)|export/i.test(i))) return 'save';
    return null;
};
// Menu entries, the Upload button, the header's save shortcut and the File menu itself.
const MENU_ITEMS = 'li[class*="menu_menu-item"], [class*="context-menu_menu-item"], [class*="share-button_"], [class*="save-status_"], [class*="menu-bar_menu-bar-item"]';
const tagMenus = root => {
    if (!session || !(root instanceof Element)) return;
    const items = [...root.querySelectorAll(MENU_ITEMS)];
    if (root.matches(MENU_ITEMS)) items.push(root);
    for (const el of items) {
        const c = String(el.className);
        const kind = /share-button_|save-status_/.test(c) ? 'save' : c.includes('menu-bar-item') ? (messageIds(el).includes('gui.menuBar.file') ? 'file' : null) : classify(el);
        const hide = !kind ? false : kind === 'file' ? !session.can('save') && !session.can('load') : kind === 'restore' ? !session.can('save') || !session.can('load') : !session.can(kind);
        if (hide) el.setAttribute('data-pmc-hide', ''); else if (el.hasAttribute('data-pmc-hide')) el.removeAttribute('data-pmc-hide');
    }
};
const applyRestrictions = () => {
    if (!session) return;
    const c = document.body.classList;
    const before = c.value;
    const inRoom = session.inRoom;
    c.toggle('pmc-ro', inRoom && !session.can('edit'));
    c.toggle('pmc-nosave', inRoom && !session.can('save'));
    c.toggle('pmc-noext', inRoom && !session.can('ext'));
    c.toggle('pmc-noup', inRoom && !session.can('upload'));
    if (c.value !== before) setTimeout(() => window.dispatchEvent(new Event('resize')), 50); // the workspace fills the space of hidden panels
    const ws = mainWs();
    if (ws) ws.options.readOnly = inRoom && !session.can('edit');
    tagMenus(document.body);
    enforceStore();
};
let enforcing = false;
const enforceStore = () => {
    // This listens to the store and also changes it, so without this check it would call itself without end.
    if (enforcing) return;
    enforcing = true;
    try { enforceRules(); } finally { enforcing = false; }
};
const enforceRules = () => {
    const g = Store.gui();
    if (!g || !session || !g.modals) return;
    const m = g.modals;
    const close = [];
    if (m.customExtensionModal && m.extensionModalSwapId === EXT_ID) close.push('customExtensionModal');
    if (session.inRoom) {
        if (!session.can('ext')) close.push('extensionLibrary', 'customExtensionModal');
        if (!session.can('save') || !session.can('load')) close.push('restorePointModal');
        if (!session.can('edit')) close.push('backdropLibrary', 'costumeLibrary', 'soundLibrary', 'spriteLibrary', 'soundRecorder', 'fontsModal');
        if (!session.can('save') && g.alerts && g.alerts.alertsList.some(a => /^tw(RestorePointError|CreatingRestorePoint)$/.test(a.alertId))) {
            for (const alertId of ['twRestorePointError', 'twCreatingRestorePoint']) Store.dispatch({type: 'scratch-gui/alerts/CLOSE_ALERTS_WITH_ID', alertId});
        }
    }
    for (const n of close) if (m[n]) { setTimeout(() => Store.closeModal(n), 0); if (/xtension/.test(n)) say(MSG.ext); }
};

const patchBlockly = () => {
    const B = SB();
    if (!B || B.__pmc) return;
    Object.defineProperty(B, '__pmc', {value: true});
    const ro = () => session && session.inRoom && !session.can('edit');
    guard(B.Gesture.prototype, 'updateIsDraggingBlock_', (inner, args) => {
        if (ro()) { say(editMsg()); return false; }
        return inner(...args);
    });
    // The project ID lives in a stage variable. Every palette and dropdown lists variables through this one
    // function, so leaving it out here keeps anyone from picking and overwriting it by accident.
    guard(B.VariableMap.prototype, 'getVariablesOfType', (inner, args) => inner(...args).filter(v => v.getId() !== UID_VAR));
    guard(B.Variables, 'createVariable', (inner, args) => { if (ro()) { say(editMsg()); return undefined; } return inner(...args); });
    guard(B.Procedures, 'createProcedureDefCallback_', (inner, args) => { if (ro()) { say(editMsg()); return undefined; } return inner(...args); });
};

/* ------------------------------------------------------------------ Styles */

const PAGE_CSS = `
@property --pmc-a { syntax: '<angle>'; inherits: false; initial-value: 0deg; }
[data-pmc-hide] { display: none !important; }
.pmc-noext [class*="gui_extension-button-container"] { display: none !important; }
.pmc-noup [class*="action-menu_more-buttons_"] > div:has(input[type="file"]) { display: none !important; }
.pmc-nosave [class*="backpack_backpack-container"] { display: none !important; }
.pmc-ro [class*="action-menu_menu-container"], .pmc-ro [class*="delete-button_"], .pmc-ro [class*="asset-panel_wrapper"] [class*="selector_new-buttons"] { display: none !important; }
.pmc-ro [class*="sprite-info_sprite-info"] { pointer-events: none; opacity: .75; }
.pmc-lock { position: absolute; inset: 0; z-index: 60; display: grid; place-items: center; cursor: not-allowed; background: repeating-linear-gradient(135deg, rgba(0,230,255,.05) 0 12px, transparent 12px 24px); animation: pmc-fade .25s ease; }
.pmc-lock > div { display: flex; align-items: center; gap: 10px; max-width: 80%; padding: 10px 16px; border-radius: 12px; color: #E8FAFF; font: 600 13px/1.35 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; background: rgba(6,12,24,.88); border: 1px solid rgba(0,230,255,.45); box-shadow: 0 8px 30px rgba(0,0,0,.45), 0 0 18px rgba(0,230,255,.22); }
@keyframes pmc-fade { from { opacity: 0; } }
`;

const CSS = `
:host { all: initial; --c: ${ACCENT}; --ink: #E8FAFF; --dim: #93B4C6; --line: rgba(0,230,255,.2); --bad: #FF4D7D; --ok: #00FF99; --warn: #FFB020; --ease: cubic-bezier(.2,.8,.2,1);
  font: 14px/1.45 "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif; color: var(--ink); }
*, *::before, *::after { box-sizing: border-box; }
button, input, textarea { font: inherit; color: inherit; }
button { cursor: pointer; background: none; border: 0; padding: 0; }
button:disabled { opacity: .45; cursor: not-allowed; }
:focus-visible { outline: 2px solid var(--c); outline-offset: 2px; }
::selection { background: rgba(0,230,255,.35); }
.mono { font-family: "Cascadia Code", ui-monospace, Consolas, Menlo, monospace; font-variant-ligatures: none; }
.dim { color: var(--dim); }
.sm { font-size: 12.5px; }
.grow { flex: 1; min-width: 0; }
.row { display: flex; align-items: center; gap: 10px; }
.cut { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
svg.i { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }

/* window */
.veil { position: fixed; inset: 0; z-index: 9000; display: grid; place-items: center; padding: 16px; background: rgba(2,5,14,.5); animation: fade .25s ease; }
.veil.out { animation: fade .18s ease reverse forwards; }
.veil.out .win { animation: rise .18s ease reverse forwards; }
.veil.hide { visibility: hidden; }
.win { position: relative; display: flex; flex-direction: column; width: min(880px, 100%); height: min(620px, calc(100vh - 32px)); border-radius: 20px; overflow: hidden; isolation: isolate;
  background: linear-gradient(150deg, rgba(12,26,46,.74), rgba(7,11,26,.86) 60%); backdrop-filter: blur(26px) saturate(170%); -webkit-backdrop-filter: blur(26px) saturate(170%);
  box-shadow: 0 30px 90px rgba(0,0,0,.6), 0 0 60px rgba(0,230,255,.13), inset 0 1px 0 rgba(255,255,255,.1); animation: rise .45s var(--ease); }
.win:focus, .win:focus-visible { outline: 0; }
.win::before { content: ""; position: absolute; inset: 0; border-radius: inherit; padding: 1.5px; z-index: 5; pointer-events: none;
  background: conic-gradient(from var(--pmc-a), rgba(0,230,255,.95), rgba(0,230,255,.14) 22%, rgba(238,0,255,.5) 48%, rgba(0,230,255,.14) 74%, rgba(0,230,255,.95));
  -webkit-mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); animation: orbit 9s linear infinite; }
.win::after { content: ""; position: absolute; inset: -68px; z-index: -1; pointer-events: none;
  background: radial-gradient(620px 340px at 14% 2%, rgba(0,230,255,.26), transparent 70%), radial-gradient(580px 380px at 98% 98%, rgba(238,0,255,.17), transparent 70%),
    linear-gradient(rgba(0,230,255,.055) 1px, transparent 1px) 0 0 / 100% 34px, linear-gradient(90deg, rgba(0,230,255,.055) 1px, transparent 1px) 0 0 / 34px 100%; animation: drift 16s ease-in-out infinite alternate; }
@keyframes orbit { to { --pmc-a: 360deg; } }
@keyframes drift { to { transform: translate(34px, 34px); } }
@keyframes fade { from { opacity: 0; } }
@keyframes rise { from { opacity: 0; transform: translateY(26px) scale(.965); } }
@keyframes item { from { opacity: 0; transform: translateY(10px); } }
@keyframes spin { to { transform: rotate(1turn); } }
@keyframes pulse { 50% { opacity: .35; } }

header { display: flex; align-items: center; gap: 12px; padding: 16px 18px 14px 22px; border-bottom: 1px solid var(--line); }
.logo { width: 34px; height: 34px; flex: none; filter: drop-shadow(0 0 9px rgba(0,230,255,.65)); }
h1 { margin: 0; font-size: 19px; font-weight: 650; letter-spacing: .01em; text-shadow: 0 0 20px rgba(0,230,255,.55); }
h2 { margin: 0 0 10px; font-size: 15px; font-weight: 650; }
.chip { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 6px 0 12px; border-radius: 10px; background: rgba(0,230,255,.08); border: 1px solid var(--line); font-size: 13px; white-space: nowrap; }
.ico { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 10px; color: var(--dim); transition: background .2s, color .2s, box-shadow .2s, transform .2s var(--ease); }
.chip .ico { width: 26px; height: 26px; border-radius: 7px; }
.ico:hover { background: rgba(0,230,255,.14); color: var(--c); box-shadow: 0 0 14px rgba(0,230,255,.25); }
.ico:active { transform: scale(.92); }
.ico.x:hover { background: rgba(255,77,125,.16); color: var(--bad); box-shadow: 0 0 14px rgba(255,77,125,.3); }
.ico.did { color: var(--ok); }

.main { flex: 1; min-height: 0; display: flex; }
nav { width: 176px; flex: none; display: flex; flex-direction: column; gap: 4px; padding: 14px 10px; border-right: 1px solid var(--line); }
nav button { position: relative; display: flex; align-items: center; gap: 10px; height: 38px; padding: 0 12px; border-radius: 10px; color: var(--dim); text-align: left; transition: color .2s, background .2s; }
nav button:hover { color: var(--ink); background: rgba(255,255,255,.05); }
nav button[aria-current="true"] { color: var(--c); background: rgba(0,230,255,.11); text-shadow: 0 0 14px rgba(0,230,255,.6); }
nav button[aria-current="true"]::before { content: ""; position: absolute; left: -10px; top: 8px; bottom: 8px; width: 3px; border-radius: 3px; background: var(--c); box-shadow: 0 0 12px var(--c); animation: fade .3s; }
nav .count { margin-left: auto; font-size: 12px; color: var(--dim); }
.body { flex: 1; min-width: 0; overflow-y: auto; padding: 20px 22px 24px; scrollbar-width: thin; scrollbar-color: rgba(0,230,255,.35) transparent; }
.body.enter > * { animation: item .4s var(--ease) backwards; }
.body.enter > *:nth-child(2) { animation-delay: .05s; } .body.enter > *:nth-child(3) { animation-delay: .1s; } .body.enter > *:nth-child(4) { animation-delay: .15s; } .body.enter > *:nth-child(n+5) { animation-delay: .2s; }
section + section { margin-top: 24px; }

.card { border-radius: 14px; border: 1px solid var(--line); background: rgba(255,255,255,.035); }
.pad { padding: 14px 16px; }
.duo { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.act { position: relative; display: block; width: 100%; padding: 18px; text-align: left; overflow: hidden; transition: transform .3s var(--ease), border-color .3s, box-shadow .3s, background .3s; }
.act svg.i { width: 26px; height: 26px; color: var(--c); filter: drop-shadow(0 0 8px rgba(0,230,255,.7)); }
.act b { display: block; margin: 12px 0 2px; font-size: 16px; font-weight: 650; }
.act:hover:not(:disabled) { transform: translateY(-3px); border-color: rgba(0,230,255,.7); background: rgba(0,230,255,.08); box-shadow: 0 14px 34px rgba(0,0,0,.35), 0 0 26px rgba(0,230,255,.2); }
.act::after { content: ""; position: absolute; inset: 0; background: linear-gradient(105deg, transparent 35%, rgba(255,255,255,.14) 50%, transparent 65%); transform: translateX(-110%); transition: transform .7s var(--ease); }
.act:hover:not(:disabled)::after { transform: translateX(110%); }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 36px; padding: 0 16px; border-radius: 10px; font-weight: 600; white-space: nowrap; border: 1px solid var(--line); background: rgba(255,255,255,.05); transition: background .2s, box-shadow .25s, border-color .2s, transform .2s var(--ease); }
.btn:hover:not(:disabled) { border-color: rgba(0,230,255,.6); background: rgba(0,230,255,.12); box-shadow: 0 0 18px rgba(0,230,255,.2); }
.btn:active:not(:disabled) { transform: scale(.97); }
.btn.pri { color: #00141A; background: linear-gradient(180deg, #5CF0FF, var(--c)); border-color: transparent; box-shadow: 0 0 20px rgba(0,230,255,.4); }
.btn.pri:hover:not(:disabled) { background: linear-gradient(180deg, #8BF5FF, #22EAFF); box-shadow: 0 0 30px rgba(0,230,255,.65); }
.btn.bad { color: #FFD9E3; background: rgba(255,77,125,.14); border-color: rgba(255,77,125,.5); }
.btn.bad:hover:not(:disabled) { background: rgba(255,77,125,.28); border-color: var(--bad); box-shadow: 0 0 20px rgba(255,77,125,.35); }
.btn.tiny { height: 28px; padding: 0 10px; font-size: 12.5px; border-radius: 8px; }

input.f, textarea.f { width: 100%; height: 38px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--line); background: rgba(0,8,18,.5); transition: border-color .2s, box-shadow .2s; }
textarea.f { height: auto; padding: 9px 12px; resize: none; }
input.f::placeholder, textarea.f::placeholder { color: #7391A3; }
input.f:focus, textarea.f:focus { outline: 0; border-color: var(--c); box-shadow: 0 0 0 3px rgba(0,230,255,.15), 0 0 18px rgba(0,230,255,.18); }
label.fl { display: block; margin: 0 0 6px; font-weight: 600; font-size: 13px; }
.err { min-height: 18px; margin-top: 6px; font-size: 12.5px; color: #FF8FAE; }

.list { display: flex; flex-direction: column; }
.li { display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 9px 14px; }
.li + .li { border-top: 1px solid rgba(0,230,255,.1); }
.li .t { font-weight: 600; }
.badge { flex: none; height: 22px; padding: 0 9px; border-radius: 7px; font-size: 12px; font-weight: 600; line-height: 20px; border: 1px solid var(--line); color: var(--dim); }
.badge.owner { color: #FFE27A; border-color: rgba(255,226,122,.45); background: rgba(255,226,122,.09); }
.badge.editor { color: var(--c); border-color: rgba(0,230,255,.45); background: rgba(0,230,255,.09); }
.dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: #5B7483; }
.dot.on { background: var(--ok); box-shadow: 0 0 10px var(--ok); }
.dot.wait { background: var(--warn); box-shadow: 0 0 10px var(--warn); animation: pulse 1.1s infinite; }
.empty { padding: 22px; text-align: center; color: var(--dim); }

.seg { position: relative; display: grid; grid-template-columns: 1fr 1fr; width: 150px; height: 32px; flex: none; padding: 3px; border-radius: 10px; background: rgba(0,8,18,.55); border: 1px solid var(--line); }
.seg button { z-index: 1; font-size: 12.5px; font-weight: 600; color: var(--dim); transition: color .2s; }
.seg button[aria-pressed="true"] { color: #00141A; }
.seg::before { content: ""; position: absolute; top: 3px; bottom: 3px; left: 3px; width: calc(50% - 3px); border-radius: 7px; background: var(--c); box-shadow: 0 0 14px rgba(0,230,255,.55); transition: transform .32s var(--ease); }
.seg.r::before { transform: translateX(100%); }

.sw { position: relative; width: 46px; height: 26px; flex: none; border-radius: 13px; background: rgba(0,8,18,.6); border: 1px solid rgba(147,180,198,.4); transition: background .25s, border-color .25s, box-shadow .25s; }
.sw::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #93B4C6; transition: transform .3s var(--ease), background .25s; }
.sw[aria-checked="true"] { background: rgba(0,230,255,.3); border-color: var(--c); box-shadow: 0 0 16px rgba(0,230,255,.4); }
.sw[aria-checked="true"]::after { transform: translateX(20px); background: #fff; }

.av { position: relative; display: grid; place-items: center; flex: none; border-radius: 50%; border: 2px solid #000; color: #000; font-weight: 700; overflow: hidden; user-select: none; }
.av img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; background: #0B1626; }

.busy { display: grid; place-items: center; align-content: center; gap: 16px; height: 100%; text-align: center; }
.ring { width: 58px; height: 58px; border-radius: 50%; border: 3px solid rgba(0,230,255,.16); border-top-color: var(--c); filter: drop-shadow(0 0 10px rgba(0,230,255,.7)); animation: spin 1s linear infinite; }
.bar { width: 280px; height: 6px; border-radius: 3px; background: rgba(0,230,255,.14); overflow: hidden; }
.bar i { display: block; height: 100%; width: 100%; background: linear-gradient(90deg, var(--c), #EE00FF); box-shadow: 0 0 14px var(--c); transform-origin: left; transform: scaleX(0); transition: transform .25s ease-out; }

/* dialogs */
.dlg { width: min(430px, 100%); height: auto; max-height: calc(100vh - 32px); padding: 22px; gap: 14px; }
.dlg h2 { margin: 0; font-size: 18px; }
.dlg p { margin: 0; color: #C3DCE8; overflow-wrap: anywhere; }
.dlg .foot { display: flex; justify-content: flex-end; gap: 10px; margin-top: 4px; }
.dlg.red { box-shadow: 0 30px 90px rgba(0,0,0,.65), 0 0 70px rgba(255,77,125,.28); }
.dlg.red::before { background: conic-gradient(from var(--pmc-a), #FF4D7D, rgba(255,77,125,.15) 30%, rgba(255,77,125,.7) 55%, rgba(255,77,125,.15) 80%, #FF4D7D); }
.dlg.red::after { background: radial-gradient(460px 260px at 50% 12%, rgba(255,77,125,.4), transparent 72%); animation: none; }
.dlg.red h2 { text-shadow: 0 0 22px rgba(255,77,125,.8); }
.check { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; color: #C3DCE8; cursor: pointer; }
.check input { width: 17px; height: 17px; margin: 1px 0 0; accent-color: ${ACCENT}; flex: none; }

/* toasts */
.toasts { position: fixed; z-index: 9400; left: 50%; bottom: 26px; display: flex; flex-direction: column; align-items: center; gap: 8px; transform: translateX(-50%); pointer-events: none; }
.toast { display: flex; align-items: center; gap: 10px; max-width: min(520px, calc(100vw - 32px)); padding: 10px 16px; border-radius: 12px; font-weight: 550; background: rgba(8,16,32,.88); backdrop-filter: blur(16px); border: 1px solid var(--line); box-shadow: 0 10px 34px rgba(0,0,0,.45), 0 0 18px rgba(0,230,255,.16); animation: rise .35s var(--ease); transition: opacity .3s, transform .3s; }
.toast::before { content: ""; width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--c); box-shadow: 0 0 10px var(--c); }
.toast.warn::before { background: var(--warn); box-shadow: 0 0 10px var(--warn); } .toast.ok::before { background: var(--ok); box-shadow: 0 0 10px var(--ok); }
.toast.out { opacity: 0; transform: translateY(8px); }

/* header bar */
.hud { display: flex; align-items: center; gap: 8px; height: 100%; padding: 0 8px; }
.stack { display: flex; align-items: center; }
.who { position: relative; margin-left: -7px; border-radius: 50%; transition: transform .25s var(--ease), margin .25s var(--ease); }
.stack .who:first-child { margin-left: 0; }
.who:hover { transform: translateY(-2px) scale(1.1); z-index: 3; }
.who .av { box-shadow: 0 0 0 1.5px var(--ring, transparent), 0 0 10px rgba(0,0,0,.35); }
.tip { position: absolute; top: calc(100% + 9px); left: 50%; transform: translate(-50%, -4px); padding: 5px 10px; border-radius: 8px; font-size: 12.5px; font-weight: 600; white-space: nowrap; color: var(--ink); background: rgba(6,12,24,.95); border: 1px solid rgba(0,230,255,.45); box-shadow: 0 6px 20px rgba(0,0,0,.45); opacity: 0; pointer-events: none; transition: opacity .15s, transform .15s; z-index: 5; }
.who:hover .tip, .who:focus-visible .tip, .hb:hover .tip { opacity: 1; transform: translate(-50%, 0); }
.more { margin-left: 6px; font-size: 12.5px; font-weight: 700; color: #fff; white-space: nowrap; }
.hb { position: relative; display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 11px; border-radius: 9px; font-weight: 650; font-size: 13px; color: #fff; white-space: nowrap; background: rgba(4,12,26,.42); border: 1px solid rgba(255,255,255,.22); transition: background .2s, box-shadow .2s; }
.hb:hover { background: rgba(4,12,26,.62); box-shadow: 0 0 14px rgba(0,230,255,.5); }
.pip { position: absolute; top: -6px; right: -6px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; font-size: 11px; line-height: 18px; text-align: center; font-weight: 700; color: #fff; background: #FF0040; box-shadow: 0 0 10px rgba(255,0,64,.8); }

/* chat */
.chat { position: fixed; z-index: 8800; right: 18px; bottom: 18px; display: flex; flex-direction: column; width: 340px; height: min(470px, calc(100vh - 90px)); border-radius: 18px; overflow: hidden; background: linear-gradient(160deg, rgba(12,26,46,.8), rgba(7,11,26,.9)); backdrop-filter: blur(22px) saturate(160%); -webkit-backdrop-filter: blur(22px) saturate(160%); border: 1px solid rgba(0,230,255,.32); box-shadow: 0 20px 60px rgba(0,0,0,.55), 0 0 34px rgba(0,230,255,.14); animation: rise .35s var(--ease); }
.chat > .top { display: flex; align-items: center; gap: 8px; padding: 9px 8px 9px 14px; border-bottom: 1px solid var(--line); cursor: grab; user-select: none; touch-action: none; }
.msgs { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 2px; scrollbar-width: thin; scrollbar-color: rgba(0,230,255,.35) transparent; }
.m { position: relative; display: flex; gap: 9px; padding: 4px 6px; border-radius: 10px; }
.m.first { margin-top: 8px; }
.m:hover { background: rgba(0,230,255,.06); }
.m.me-at { background: rgba(255,226,122,.08); box-shadow: inset 2px 0 0 #FFE27A; }
.m .gut { width: 28px; flex: none; }
.m .n { font-weight: 650; font-size: 13px; }
.m .at { font-size: 11.5px; color: var(--dim); margin-left: 6px; }
.m .tx { overflow-wrap: anywhere; white-space: pre-wrap; }
.m .tx code { padding: 1px 5px; border-radius: 5px; background: rgba(0,230,255,.12); font-family: "Cascadia Code", ui-monospace, Consolas, monospace; font-size: 12.5px; }
.m .tx a { color: var(--c); }
.m .tx .at-me { color: #00141A; background: var(--c); border-radius: 5px; padding: 0 4px; font-weight: 600; }
.m .re { display: block; width: 100%; padding: 3px 8px; margin: 2px 0; border-left: 2px solid rgba(0,230,255,.5); font-size: 12.5px; color: var(--dim); }
.m .tools { position: absolute; top: -12px; right: 6px; display: none; padding: 2px; border-radius: 9px; background: rgba(8,16,32,.97); border: 1px solid var(--line); }
.m:hover .tools, .m:focus-within .tools { display: flex; }
.m .tools button { min-width: 25px; height: 25px; border-radius: 6px; font-size: 14px; display: grid; place-items: center; }
.m .tools button:hover { background: rgba(0,230,255,.16); }
.rx { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 4px; }
.rx button { height: 23px; padding: 0 8px; border-radius: 8px; font-size: 12.5px; background: rgba(0,230,255,.08); border: 1px solid var(--line); }
.rx button.mine { border-color: var(--c); background: rgba(0,230,255,.2); }
.sys { padding: 5px; text-align: center; font-size: 12.5px; color: var(--dim); }
.typing { height: 18px; padding: 0 14px; font-size: 12px; color: var(--dim); }
.write { padding: 6px 10px 10px; }
.write .in { position: relative; }
.write textarea { padding-right: 78px; max-height: 110px; }
.write .bt { position: absolute; right: 5px; bottom: 5px; display: flex; }
.write .bt .ico { width: 30px; height: 30px; }
.emo { position: absolute; right: 0; bottom: 48px; display: grid; grid-template-columns: repeat(8, 1fr); gap: 2px; padding: 8px; border-radius: 12px; background: rgba(8,16,32,.97); border: 1px solid var(--line); box-shadow: 0 10px 30px rgba(0,0,0,.5); animation: rise .2s var(--ease); }
.emo button { width: 30px; height: 30px; font-size: 18px; border-radius: 7px; } .emo button:hover { background: rgba(0,230,255,.16); }

/* cursors */
.cur { position: fixed; left: 0; top: 0; z-index: 8000; pointer-events: none; will-change: transform; transition: opacity .25s; }
.cur svg { display: block; width: 20px; height: 22px; filter: drop-shadow(0 2px 4px rgba(0,0,0,.4)); }
.cur span { position: absolute; left: 15px; top: 17px; padding: 2px 8px; border-radius: 3px 9px 9px 9px; font-size: 12px; font-weight: 700; white-space: nowrap; color: #000; }

@media (max-width: 720px) { nav { width: 54px; } nav button span, nav .count { display: none; } .duo { grid-template-columns: 1fr; } .chip .lbl { display: none; } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; } }
`;

const ICONS = {
    x: '<path d="M4 4l8 8M12 4l-8 8"/>',
    copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M3.5 10.5A1.5 1.5 0 0 1 2.500 9V4A1.500 1.500 0 0 1 4 2.500h5a1.500 1.500 0 0 1 1.500 1"/>',
    ok: '<path d="M3 8.500l3.500 3.500L13 4.500"/>',
    people: '<circle cx="6" cy="5.500" r="2.500"/><path d="M1.500 13.500c.4-2.600 2.200-4 4.500-4s4.100 1.400 4.500 4M10.500 3.300a2.500 2.500 0 0 1 0 4.400M12.300 9.900c1.300.6 2 1.800 2.200 3.600"/>',
    gear: '<path d="M2 4.500h6M12 4.500h2M2 11.500h2M8 11.500h6"/><circle cx="10" cy="4.500" r="1.800"/><circle cx="6" cy="11.500" r="1.800"/>',
    save: '<path d="M8 2v8M4.800 7L8 10.200 11.200 7M2.500 11.500v2h11v-2"/>',
    list: '<rect x="2" y="2.500" width="12" height="4.500" rx="1.500"/><rect x="2" y="9" width="12" height="4.500" rx="1.500"/>',
    plus: '<circle cx="8" cy="8" r="6"/><path d="M8 5.200v5.600M5.200 8h5.600"/>',
    enter: '<path d="M9.500 2.500H12A1.500 1.500 0 0 1 13.500 4v8a1.500 1.500 0 0 1-1.500 1.500H9.500M2.500 8h7M7 5l3 3-3 3"/>',
    chat: '<path d="M2.500 4A1.500 1.500 0 0 1 4 2.500h8A1.500 1.500 0 0 1 13.500 4v5A1.500 1.500 0 0 1 12 10.500H7L4 13.300v-2.800A1.500 1.500 0 0 1 2.500 9z"/>',
    send: '<path d="M14 2L7 9M14 2L9.500 14 7 9 2 6.500z"/>',
    smile: '<circle cx="8" cy="8" r="6"/><path d="M5.500 9.500c1.300 1.700 3.700 1.700 5 0M6 6.200v.1M10 6.200v.1"/>',
    reply: '<path d="M6 3.500L2.500 7 6 10.500M2.500 7H9c3 0 4.500 1.700 4.500 5"/>',
    bin: '<path d="M2.500 4.500h11M6 4.500V3h4v1.500M4 4.500l.7 9h6.600l.7-9"/>',
    down: '<path d="M8 2v8M4.800 7L8 10.200 11.200 7M3 13.500h10"/>',
    out: '<path d="M6.500 2.500H4A1.500 1.500 0 0 0 2.500 4v8A1.500 1.500 0 0 0 4 13.500h2.500M6 8h7.500M11 5l3 3-3 3"/>',
    user: '<circle cx="8" cy="5.500" r="2.800"/><path d="M2.800 13.800c.5-3 2.500-4.500 5.200-4.500s4.700 1.500 5.200 4.500"/>'
};

/* ------------------------------------------------------------------ Interface */

const REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '🐧'];
const EMOJI = ['😀', '😂', '😊', '😍', '😎', '🤔', '😅', '😭', '😡', '🥳', '😴', '🤯', '👍', '👎', '👏', '🙏', '💪', '👀', '🔥', '✨', '🎉', '❤️', '💙', '⭐', '✅', '❌', '❓', '❗', '🐧', '🐛', '🎮', '🚀'];

/** Small element builder. Text is always added as text, never as HTML. */
const h = (tag, props, ...kids) => {
    const [name, ...cls] = tag.split('.');
    const el = document.createElement(name || 'div');
    if (cls.length) el.className = cls.join(' ');
    for (const k of Object.keys(props || {})) {
        const v = props[k];
        if (v === undefined || v === null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'style') Object.assign(el.style, v);
        else if (k in el && typeof v !== 'string') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(3)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
};
const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = ICONS[n]; return s; };
const LOGO = '<svg viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="#00E6FF" stroke-width="2.600" stroke-linejoin="round"><path d="M14 6l9 5.200v10.600L14 27l-9-5.200V11.200z" fill="rgba(0,230,255,.2)"/><path d="M26 13l9 5.200v10.600L26 34l-9-5.200V18.200z" fill="rgba(0,230,255,.32)" stroke="#fff"/></svg>';
const logo = () => { const d = h('div.logo'); d.innerHTML = LOGO; return d; };
const iconBtn = (n, label, onclick, cls = '') => h(`button.ico${cls}`, {type: 'button', title: label, 'aria-label': label, onclick}, icon(n));
const btn = (label, onclick, cls = '', props) => h(`button.btn${cls}`, {type: 'button', onclick, ...props}, label);

const avatar = (u, size = 32) => {
    const color = PFP_COLORS.includes(u.color) ? u.color : PFP_COLORS[4];
    const letter = (u.username || u.alias || u.name || '?').replace(/^@/, '')[0] || '?';
    const el = h('div.av', {'aria-hidden': 'true', style: {width: `${size}px`, height: `${size}px`, background: color, fontSize: `${Math.round(size * 0.44)}px`}}, letter.toUpperCase());
    if (u.username) {
        const img = h('img', {alt: '', draggable: false, referrerpolicy: 'no-referrer', src: PFP_URL + encodeURIComponent(u.username)});
        img.addEventListener('error', () => img.remove());
        el.append(img);
    }
    return el;
};
const copyText = async (text, button) => {
    let ok = true;
    try { await navigator.clipboard.writeText(text); } catch (e) {
        const t = h('textarea', {style: {position: 'fixed', opacity: '0'}});
        t.value = text;
        document.body.append(t);
        t.select();
        try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
        t.remove();
    }
    if (button && ok) { button.classList.add('did'); button.replaceChildren(icon('ok')); setTimeout(() => { button.classList.remove('did'); button.replaceChildren(icon('copy')); }, 1400); }
    return ok;
};
const ROLE = {owner: 'Owner', editor: 'Editor', viewer: 'Viewer'};
const TRUSTED = ['https://extensions.penguinmod.com/', 'https://extensions.turbowarp.org/', 'https://penguinmod-extensions-gallery.vercel.app/', 'http://localhost:8000', 'http://localhost:5173', 'http://localhost:5174'];
const extensionAddress = () => {
    const loaded = extMgr.getExtensionURLs()[EXT_ID];
    return /^https?:/.test(loaded || '') ? loaded : prefs.get('address') || CONFIG.HOSTED_URL || null;
};
const editorAddress = () => (/(^|\.)penguinmod\.com$/.test(location.hostname) ? `${location.origin}${location.pathname}` : CONFIG.EDITOR_URL);
const inviteLink = room => {
    const u = new URL(editorAddress());
    const a = extensionAddress();
    if (a) u.searchParams.set('extension', a);
    u.searchParams.set('collabId', makeCode(room));
    return u.href;
};

const UI = {
    open: false,
    view: 'home',
    online: new Map(),
    init () {
        document.head.append(h('style', {id: 'pmc-style'}, PAGE_CSS));
        this.host = h('div', {id: 'pmc-root'});
        this.root = this.host.attachShadow({mode: 'open'});
        this.root.append(h('style', null, CSS));
        this.toasts = h('div.toasts', {role: 'status', 'aria-live': 'polite'});
        this.layer = h('div');
        this.dialogs = h('div');
        this.curLayer = h('div', {'aria-hidden': 'true'});
        this.root.append(this.curLayer, this.layer, this.dialogs, this.toasts);
        document.body.append(this.host);
        // Typing here must not reach the editor's shortcuts, or Backspace would delete the selected block.
        for (const t of ['keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut', 'wheel']) this.host.addEventListener(t, e => e.stopPropagation());
        window.addEventListener('keydown', e => {
            if (e.key !== 'Escape' || !this.open || this.dialogs.childElementCount || (this.chat.box && e.composedPath().includes(this.chat.box))) return;
            if (session.state === 'connecting' || session.state === 'joining') return;
            stop(e);
            this.close();
        }, true);
        session.on('change', () => { this.refresh(); this.hud(); this.locks(); });
        session.on('locks', () => this.locks());
        session.on('progress', () => { const b = this.root.querySelector('.bar i'); if (b) b.style.transform = `scaleX(${session.progress || 0})`; });
        this.chat.init();
        this.cursors.init();
        setInterval(() => { this.hud(); this.locks(); }, 700);
    },

    /* ---------------- window */

    show (view) {
        this.view = view || (session.inRoom ? 'people' : 'home');
        if (this.open) return this.refresh(true);
        this.open = true;
        this.veil = h('div.veil', {onpointerdown: e => { if (e.target === this.veil && session.state !== 'connecting' && session.state !== 'joining') this.close(); }});
        this.win = h('div.win', {role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Collab', tabindex: '-1'});
        this.veil.append(this.win);
        this.layer.append(this.veil);
        this.refresh(true);
        this.win.focus({preventScroll: true});
        this.loadRooms();
        return undefined;
    },
    close () {
        if (!this.open) return;
        this.open = false;
        const v = this.veil;
        v.classList.add('out');
        setTimeout(() => v.remove(), 190);
    },
    refresh (enter) {
        if (!this.open) return;
        if (!enter) {
            const a = this.root.activeElement;
            if (a && /INPUT|TEXTAREA/.test(a.tagName) && a.type !== 'checkbox' && this.win.contains(a)) { this.stale = true; return; }
            if (this.queued) return;
            this.queued = true;
            requestAnimationFrame(() => { this.queued = false; this.draw(false); });
            return;
        }
        this.draw(true);
    },
    draw (enter) {
        if (!this.open) return;
        this.stale = false;
        const s = session;
        const working = s.state === 'connecting' || s.state === 'joining';
        if (s.inRoom && this.view === 'home') { this.view = 'people'; enter = true; }
        if (!s.inRoom && this.view !== 'home') { this.view = 'home'; enter = true; }
        const old = this.win.querySelector('.body');
        const top = old && !enter ? old.scrollTop : 0;
        const body = h(`div.body${enter ? '.enter' : ''}`);
        if (working) body.append(this.vBusy());
        else body.append(...({home: () => this.vHome(), people: () => this.vPeople(), settings: () => this.vSettings(), backups: () => this.vBackups(), rooms: () => [this.vRooms()]}[this.view]()));
        const focus = this.root.activeElement && this.win.contains(this.root.activeElement) ? this.root.activeElement.dataset.f : null;
        this.win.replaceChildren(this.vHeader(), h('div.main', null, s.inRoom && !working ? this.vNav() : null, body));
        body.scrollTop = top;
        if (focus) { const f = this.win.querySelector(`[data-f="${CSS_escape(focus)}"]`); if (f) f.focus({preventScroll: true}); }
        this.win.onfocusout = () => { if (this.stale) setTimeout(() => this.refresh(), 0); };
    },
    vHeader () {
        const s = session;
        const pid = s.room ? s.room.pid : projectId() || ensureProjectId() || '';
        const status = {
            idle: 'Not in a collab', connecting: 'Connecting', joining: 'Joining', lost: 'Waiting for the owner',
            live: s.isOwner ? 'You are hosting' : s.relayMode ? 'Keeping the collab open while the owner is away' : s.viaRelay ? 'Connected. The owner is away' : `Connected to ${s.room && s.room.host}`
        }[s.state];
        const c = iconBtn('copy', 'Copy project ID', async e => { const b = e.currentTarget; if (await copyText(pid, b)) this.toast('Project ID copied.', 'ok'); });
        c.dataset.f = 'copyid';
        return h('header', null, logo(),
            h('div.grow', null, h('h1', null, 'Collab'),
                h('div.row.dim.sm', {style: {gap: '7px'}}, h(`span.dot${s.state === 'live' ? '.on' : s.inRoom ? '.wait' : ''}`), h('span.cut', null, status, s.link && s.link.rtt ? ` · ${s.link.rtt} ms` : ''))),
            h('div.chip', null, h('span.dim.lbl', null, 'Project ID'), h('span.mono', {'data-pid': ''}, pid), c),
            iconBtn('x', 'Close', () => this.close(), '.x'));
    },
    vNav () {
        const items = [['people', 'people', 'People', session.users.length], ['settings', 'gear', 'Settings'], ['backups', 'save', 'Backups'], ['rooms', 'list', 'My collabs']];
        return h('nav', null, items.map(([v, i, t, n]) => h('button', {type: 'button', 'data-f': `nav-${v}`, 'aria-label': t, 'aria-current': String(this.view === v), onclick: () => { this.view = v; this.draw(true); if (v === 'rooms') this.loadRooms(); }}, icon(i), h('span', null, t), n ? h('span.count', null, n) : null)));
    },
    vBusy () {
        const loading = session.state === 'joining';
        return h('div.busy', null, h('div.ring'), h('div', null, h('h2', {style: {margin: '0 0 4px'}}, session.detail || 'Connecting'), h('div.dim.sm', null, loading ? 'Keep this tab open.' : 'This can take a few seconds.')),
            loading ? h('div.bar', null, h('i', {style: {transform: `scaleX(${session.progress || 0})`}})) : null,
            btn('Cancel', () => { const had = session.epoch; if (had) session.leaveNow(); else { session.teardown(); session.clear(); session.set('idle'); } }));
    },

    /* ---------------- start screen */

    vIdentity () {
        const user = Store.username();
        const alias = prefs.get('alias') || '';
        const p = {username: user, alias, color: myColor()};
        const err = h('div.err', {role: 'alert'});
        const input = h('input.f', {id: 'pmc-alias', 'data-f': 'alias', maxlength: '25', placeholder: user ? 'Optional, shown next to your username' : '3 to 25 characters, no spaces', autocomplete: 'off', spellcheck: 'false'});
        input.value = alias;
        const save = () => {
            const v = input.value.trim();
            if (v === alias) return true;
            if (!v && user) prefs.set('alias', null);
            else if (!ALIAS_RE.test(v)) { err.textContent = /\s/.test(v) ? 'An alias cannot contain spaces.' : 'Use 3 to 25 characters.'; return false; } else prefs.set('alias', v);
            err.textContent = '';
            this.toast('Alias saved.', 'ok');
            input.blur();
            this.refresh(false);
            return true;
        };
        this.saveAlias = save;
        input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
        return h('section.card.pad', null, h('div.row', {style: {gap: '14px', alignItems: 'flex-start'}}, avatar(p, 46),
            h('div.grow', null, h('div', {style: {fontWeight: '650', fontSize: '15px'}}, user || alias ? displayName(p) : 'Choose an alias'),
                h('div.dim.sm', {style: {marginBottom: '10px'}}, user ? 'Signed in to PenguinMod. An alias is a good idea so teammates recognise you.' : 'You are not signed in to PenguinMod, so you need an alias to collaborate.'),
                h('label.fl', {for: 'pmc-alias'}, 'Alias'), h('div.row', null, input, btn('Save', save)), err)));
    },
    needName () {
        if (this.saveAlias && this.view === 'home' && this.open && !this.saveAlias()) return true;
        if (cleanProfile(session.profile())) return false;
        const i = this.root.getElementById('pmc-alias');
        this.toast('Set an alias first.', 'warn');
        if (i) i.focus();
        return true;
    },
    vHome () {
        const own = (this.rooms || []).find(r => r.role === 'owner' && r.pid === projectId());
        return [
            this.vIdentity(),
            h('section.duo', null,
                h('button.card.act', {type: 'button', 'data-f': 'create', onclick: () => this.goLive()}, icon('plus'), h('b', null, own ? 'Go live' : 'Create a collab'), h('span.dim', null, own ? 'Reopen this project\'s collab. Your invite link still works.' : 'Host this project and invite your team.')),
                h('button.card.act', {type: 'button', 'data-f': 'join', onclick: () => this.askJoin()}, icon('enter'), h('b', null, 'Join a collab'), h('span.dim', null, 'Paste an invite link or join code.'))),
            this.vRooms()
        ];
    },
    async goLive (room) {
        if (this.needName()) return;
        try { await (room ? session.host(room) : session.create()); this.view = 'people'; this.show('people'); this.toast('Your collab is open.', 'ok'); } catch (e) { this.fail('Could not open the collab', e); }
    },
    async askJoin () {
        if (this.needName()) return;
        const text = await this.prompt({title: 'Join a collab', label: 'Invite link or join code', placeholder: 'Paste it here', ok: 'Join', check: v => (parseCode(v) ? null : PID_RE.test(v.trim().toUpperCase()) ? 'That is only the project ID. Ask the owner for the invite link or join code.' : 'That does not look like an invite link or join code.')});
        if (text) this.join(parseCode(text));
    },
    async join (code, pass) {
        if (!code) return;
        if (!cleanProfile(session.profile())) {
            const alias = await this.prompt({title: 'Choose an alias', body: 'This is the name your teammates will see.', label: 'Alias', placeholder: '3 to 25 characters, no spaces', ok: 'Continue', max: 25, check: v => (ALIAS_RE.test(v) ? null : 'Use 3 to 25 characters without spaces.')});
            if (!alias) return;
            prefs.set('alias', alias);
        }
        if (!pass && !session.inRoom && hasContent() && !(await this.confirm({title: 'Replace the open project?', body: 'Joining opens the collab\'s project in this editor. A backup of what you have open is saved first, in Backups.', ok: 'Join', cancel: 'Cancel'}))) return;
        this.show('home');
        try {
            await session.join(code, pass);
            this.view = 'people';
            this.close();
            this.toast(session.role === 'viewer' ? 'You joined as a viewer. The owner can make you an editor.' : `You joined as ${session.role === 'owner' ? 'the owner' : 'an editor'}.`, 'ok');
        } catch (e) {
            if (e.message === 'Stopped.') return;
            if (e.code === 'pass' || e.code === 'pass-wrong') {
                const v = await this.prompt({title: 'Passcode needed', body: e.code === 'pass-wrong' ? 'That passcode was not right. Try again.' : 'The owner protects this collab with a passcode.', label: 'Passcode', type: 'password', ok: 'Join', max: 100, check: x => (x ? null : 'Enter the passcode.')});
                if (v) this.join(code, v);
                return;
            }
            if (e.code === 'kicked') { await Rooms.remove({pid: code.pid, fp: code.fp}); this.close(); this.kicked(e.reason); return; }
            if (e.code === 'offline') {
                if (await this.confirm({title: 'The owner is not online', body: 'A collab needs its owner, or an editor they allowed to carry on without them, to be connected. Try again when they are online.', ok: 'Try again', cancel: 'Close'})) this.join(code, pass);
                return;
            }
            this.fail('Could not join', e);
        }
    },
    fail (title, e) { warn(title, e); if (e && e.message === 'Stopped.') return; this.alert({title, body: e && (e.reason || e.message) || 'Something went wrong. Try again.'}); },
    async loadRooms () {
        this.rooms = await Rooms.list().catch(() => []);
        this.refresh();
        // Ask each collab whether someone is hosting it right now.
        if (this.probing || !this.rooms.length) return;
        this.probing = true;
        let peer;
        try {
            peer = await openPeer();
            await Promise.all(this.rooms.slice(0, 10).map(async r => {
                if (session.room && session.room.pid === r.pid && session.room.fp === r.fp) return;
                const id = Rooms.id(r);
                let on = false;
                try {
                    const l = await dial(peer, await peerIdFor(r, 'host'), 7000);
                    l.send({t: 'hello', probe: true});
                    const a = await l.wait('probe', 4000);
                    on = !!a.open;
                    l.close();
                } catch (e) { /* offline */ }
                this.online.set(id, on);
                this.refresh();
            }));
        } catch (e) { /* the list still works without live status */ } finally { this.probing = false; if (peer) setTimeout(() => peer.destroy(), 500); }
    },
    vRooms () {
        const list = this.rooms || [];
        return h('section', null, h('h2', null, 'My collabs'),
            list.length ? h('div.card.list', {'data-rooms': ''}, list.map(r => {
                const here = session.room && session.room.pid === r.pid && session.room.fp === r.fp;
                const on = here ? session.state === 'live' : this.online.get(Rooms.id(r));
                const role = r.role === 'owner' ? 'owner' : r.savedRole || 'viewer';
                return h('div.li', null, h(`span.dot${on ? '.on' : ''}`, {title: on ? 'Online' : 'Offline'}),
                    h('div.grow', null, h('div.t.cut', null, r.title || 'Untitled project'), h('div.dim.sm.cut', null, h('span.mono', null, r.pid), ` · ${here ? 'You are here' : on === undefined ? 'Checking' : on ? 'Online' : 'Offline'} · ${r.role === 'owner' ? 'yours' : r.host || 'unknown owner'} · ${ago(r.seen)}`)),
                    h(`span.badge.${role}`, null, ROLE[role]),
                    here ? null : btn(r.role === 'owner' ? 'Go live' : 'Join', () => this.reopen(r), '.tiny', {disabled: session.inRoom, title: session.inRoom ? 'Leave this collab first' : null}),
                    here ? null : iconBtn('bin', 'Remove from list', async () => {
                        if (r.role === 'owner' && !(await this.confirm({title: 'Remove your collab?', body: 'This deletes the owner key from this browser. The invite link stops working for good.', ok: 'Remove', danger: true}))) return;
                        await Rooms.remove(r);
                        this.loadRooms();
                    }));
            })) : h('div.card.empty', null, 'Collabs you create or join are listed here.'));
    },
    async reopen (r) {
        if (r.role !== 'owner') return this.join({pid: r.pid, key: r.key, fp: r.fp});
        if (projectId() === r.pid) return this.goLive(r);
        const b = (await Backups.list(r.pid))[0];
        if (!b) return this.alert({title: 'Open the project first', body: `"${r.title}" is not the project that is open. Open its file, then choose Go live.`});
        if (await this.confirm({title: 'Open the latest backup?', body: `"${r.title}" is not open right now. Its newest backup is from ${ago(b.at)}. The project you have open is replaced.`, ok: 'Open and go live'})) {
            try { await rawLoadProject(await b.blob.arrayBuffer()); ensureProjectId(r.pid); Store.setTitle(b.title); await this.goLive(r); } catch (e) { this.fail('Could not open the backup', e); }
        }
        return undefined;
    },

    /* ---------------- people */

    vInvite () {
        const link = inviteLink(session.room);
        const a = extensionAddress();
        const field = h('input.f.mono', {readonly: true, 'aria-label': 'Invite link', 'data-f': 'link', style: {fontSize: '12.5px'}, onfocus: e => e.target.select()});
        field.value = link;
        const trusted = a && TRUSTED.some(t => a.startsWith(t));
        return h('section', null, h('h2', null, 'Invite link'),
            h('div.row', null, field, h('button.btn.pri', {type: 'button', 'data-f': 'copylink', onclick: async () => { if (await copyText(link)) this.toast('Invite link copied.', 'ok'); }}, 'Copy link'),
                h('button.btn.tiny', {type: 'button', 'data-f': 'reset', onclick: () => this.askReset()}, 'Reset link')),
            trusted ? null : h('div.card.pad.sm', {style: {marginTop: '10px'}},
                h('div', null, a ? 'PenguinMod runs extensions from links only when they come from a site it trusts, such as extensions.penguinmod.com. Until this file is hosted there, friends need to add Collab themselves, then choose Join and paste the link.' :
                    'This copy of Collab was loaded from a file, so the link cannot add it for your friends. They can add the same file themselves, then choose Join and paste the link.'),
                /^data:|^blob:|^$/.test(extMgr.getExtensionURLs()[EXT_ID] || '') ? h('div', {style: {marginTop: '10px'}}, btn(a ? 'Change extension address' : 'Add extension address', () => this.askAddress(), '.tiny')) : null));
    },
    async askAddress () {
        const v = await this.prompt({title: 'Extension address', body: 'The public https address where you host this file. Invite links use it to add Collab automatically.', label: 'Address', placeholder: 'https://', value: prefs.get('address') || '', ok: 'Save', max: 500, check: x => (!x || /^https:\/\/\S+\.\S+/.test(x) ? null : 'Enter a full https address.')});
        if (v !== null) { prefs.set('address', v || null); this.refresh(true); }
    },
    async askReset () {
        if (!(await this.confirm({title: 'Reset the invite link?', body: 'Everyone is disconnected and the old link stops working for good. Roles are kept for people who come back with the new link.', ok: 'Reset link', danger: true}))) return;
        try { await session.resetLink(); this.show('people'); this.toast('New invite link ready.', 'ok'); } catch (e) { this.fail('Could not reset the link', e); }
    },
    where (u) {
        const v = u.view;
        if (!v) return '';
        const t = targetById(v.tid);
        return `${['Code', 'Costumes', 'Sounds', 'Variables'][v.tab] || 'Code'}${t ? ` · ${t.getName()}` : ''}`;
    },
    vPeople () {
        const s = session;
        const mine = s.isOwner && !s.relayMode;
        const here = new Set(s.users.map(u => u.uid));
        const row = (u, on) => {
            const role = u.role;
            const ctl = mine && role !== 'owner' ? h(`div.seg${role === 'editor' ? '.r' : ''}`, {role: 'group', 'aria-label': `Role for ${u.name}`},
                ['viewer', 'editor'].map(r => h('button', {type: 'button', 'data-f': `${r}-${u.uid}`, 'aria-pressed': String(role === r), onclick: e => { e.currentTarget.parentNode.classList.toggle('r', r === 'editor'); s.send({t: 'role', uid: u.uid, role: r}); }}, ROLE[r]))) : h(`span.badge.${role}`, null, ROLE[role]);
            return h('div.li', {'data-user': u.name}, avatar(u, 34), h('div.grow', null, h('div.t.cut', null, u.name, u.sid && u.sid === s.sid ? h('span.dim', {style: {fontWeight: '400'}}, ' (you)') : ''), h('div.dim.sm.cut', null, on ? this.where(u) || 'Online' : `Last seen ${ago(u.seen)}`)),
                ctl, mine && role !== 'owner' ? (on ? btn('Kick', () => this.askKick(u), '.bad.tiny', {'data-f': `kick-${u.sid}`}) : iconBtn('bin', `Forget ${u.name}`, () => s.send({t: 'forget', uid: u.uid}))) : null);
        };
        const rank = {owner: 0, editor: 1, viewer: 2};
        const users = s.users.slice().sort((a, b) => rank[a.role] - rank[b.role] || a.at - b.at);
        const roles = s.charter ? s.charter.roles : {};
        const away = Object.keys(roles).filter(k => !here.has(k)).map(k => ({uid: k, name: roles[k].name, username: roles[k].username, color: roles[k].color, role: roles[k].role, seen: roles[k].seen}));
        const bans = s.charter ? s.charter.bans : {};
        return [
            s.state === 'lost' ? h('section.card.pad.row', null, h('span.dot.wait'), h('div.grow', null, h('b', null, 'The owner is offline.'), h('div.dim.sm', null, s.settings.offlineEdit ? 'Looking for the rest of the team.' : 'You can look around and play the project. Editing returns when they do.'))) : null,
            mine ? this.vInvite() : null,
            h('section', null, h('h2', null, 'In the collab now'), h('div.card.list', {'data-people': ''}, users.map(u => row(u, true)))),
            mine && away.length ? h('section', null, h('h2', null, 'Not here right now'), h('div.card.list', null, away.map(u => row(u, false)))) : null,
            mine && Object.keys(bans).length ? h('section', null, h('h2', null, 'Kicked'), h('div.card.list', null, Object.keys(bans).map(k => h('div.li', null, avatar(bans[k], 30), h('div.grow', null, h('div.t.cut', null, bans[k].name), h('div.dim.sm.cut', null, bans[k].reason)), btn('Allow back', () => s.send({t: 'unban', uid: k}), '.tiny'))))) : null,
            h('section', null, mine ? btn('End collab', async () => { if (await this.confirm({title: 'End the collab?', body: 'Everyone is disconnected. You can go live again later with the same link.', ok: 'End collab', danger: true})) { await s.stopHosting(); this.show('home'); this.loadRooms(); } }, '.bad') : btn('Leave collab', async () => {
                const wipe = !s.settings.allowSave;
                if (await this.confirm({title: 'Leave the collab?', body: wipe ? 'The owner turned saving off, so your editor is cleared when you leave. The project itself stays safe with the owner.' : 'You keep a copy of the project as it is now.', ok: 'Leave', danger: wipe})) { await s.leaveNow(); this.show('home'); this.loadRooms(); }
            }, '.bad'))
        ].filter(Boolean);
    },
    async askKick (u) {
        const def = `You have been kicked from ${session.name}'s collab`;
        const r = await this.prompt({title: `Kick ${u.name}?`, body: 'Their editor is cleared and they cannot come back unless you allow it.', label: 'Reason', placeholder: def, ok: 'Kick', danger: true, max: 300, extra: 'Also reset the invite link. This stops them returning under a new name, but everyone else needs the new link too.'});
        if (r === null) return;
        session.send({t: 'kick', uid: u.uid, reason: r.value || def});
        if (r.extra) { await sleep(900); try { await session.resetLink(); this.show('people'); } catch (e) { this.fail('Could not reset the link', e); } }
    },

    /* ---------------- settings */

    vSettings () {
        const s = session;
        const mine = s.isOwner && !s.relayMode;
        const st = s.settings;
        const sw = (k, title, text, on, flip) => h('div.li', null, h('div.grow', null, h('div.t', {id: `s-${k}`}, title), h('div.dim.sm', null, text)),
            h('button.sw', {type: 'button', role: 'switch', 'data-f': `sw-${k}`, 'aria-checked': String(!!on), 'aria-labelledby': `s-${k}`, disabled: !mine, onclick: e => { const b = e.currentTarget; const now = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(now)); (flip || (v => s.send({t: 'set', s: {[k]: v}})))(now); }}));
        return [
            mine ? null : h('section.card.pad.dim', null, 'Only the owner can change these.'),
            h('section', null, h('h2', null, 'Editors can'), h('div.card.list', null,
                sw('allowSave', 'Save the project', 'Downloads, restore points and backups. When off, the project is cleared from people\'s editors when they leave.', st.allowSave),
                sw('allowLoad', 'Load projects', 'Open a file or restore point. It replaces this project for everyone.', st.allowLoad),
                sw('allowImport', 'Upload files', 'Use the upload buttons for sprites, costumes and sounds.', st.allowImport),
                sw('allowExt', 'Import extensions', 'PenguinMod still asks each person before an unknown extension runs.', st.allowExt),
                sw('offlineEdit', 'Edit while you are offline', 'Work continues as long as one editor stays connected. You can pick it up when you return.', st.offlineEdit))),
            h('section', null, h('h2', null, 'Room'), h('div.card.list', null,
                sw('chat', 'Chat', 'Let everyone message each other.', st.chat),
                sw('pass', 'Passcode', st.pass ? 'New people must enter the passcode.' : 'Ask for a passcode before anyone can join.', st.pass, async on => {
                    if (!on) return s.send({t: 'set', s: {pass: null}});
                    const v = await this.prompt({title: 'Set a passcode', body: 'Share it separately from the invite link.', label: 'Passcode', ok: 'Turn on', max: 100, check: x => (x.length >= 4 ? null : 'Use at least 4 characters.')});
                    if (!v) return this.refresh(false);
                    const salt = b64u(randBytes(16));
                    return s.send({t: 'set', s: {pass: {salt, iter: PASS_ITER, verifier: await passVerifier(v, salt)}}});
                })))
        ].filter(Boolean);
    },

    /* ---------------- backups */

    vBackups () {
        const pid = session.room ? session.room.pid : projectId();
        const allowed = session.can('save');
        const box = h('div.card.list', {'data-backups': ''}, h('div.empty', null, 'Loading'));
        const fill = async () => {
            const list = await Backups.list(pid).catch(() => []);
            const names = {auto: 'Autosave', manual: 'Saved by you', safety: 'Safety copy', before: 'Before a change'};
            box.replaceChildren(...(list.length ? list.map(b => h('div.li', null, h('div.grow', null, h('div.t.cut', null, b.title), h('div.dim.sm.cut', null, `${b.note || names[b.kind]} · ${new Date(b.at).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'})} · ${fmtSize(b.size)}`)),
                btn('Restore', () => this.restore(b), '.tiny', {disabled: !session.can('load')}),
                iconBtn('down', 'Download', () => { const u = URL.createObjectURL(b.blob); internal(() => h('a', {href: u, download: `${b.title}.pmp`}).click()); setTimeout(() => URL.revokeObjectURL(u), 10000); }),
                iconBtn('bin', 'Delete backup', async () => { await DB.del('backups', b.id); fill(); }))) : [h('div.empty', null, 'No backups yet. Save one now, or wait for the next autosave.')]));
        };
        if (allowed) fill();
        return [
            h('section.card.pad.row', null, h('div.grow', null, h('b', null, 'Autosave runs every 5 minutes'), h('div.dim.sm', null, allowed ? `Backups are kept in this browser.${this.lastAuto ? ` Last one ${ago(this.lastAuto)}.` : ''}` : 'The owner turned saving off for this collab.')),
                btn('Save now', async e => { const b = e.currentTarget; b.disabled = true; try { await Backups.save('manual'); this.toast('Backup saved.', 'ok'); } catch (x) { this.fail('Could not save a backup', x); } b.disabled = false; fill(); }, '.pri', {disabled: !allowed, 'data-f': 'savenow'})),
            allowed ? h('section', null, h('h2', null, 'Backups of this project'), box) : null
        ].filter(Boolean);
    },
    async restore (b) {
        if (!(await this.confirm({title: 'Restore this backup?', body: `The project goes back to ${new Date(b.at).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'})}${session.inRoom ? ' for everyone in the collab' : ''}. The current version is backed up first.`, ok: 'Restore'}))) return;
        try {
            await Backups.save('before', 'Before restoring a backup');
            await vm.loadProject(await b.blob.arrayBuffer());
            this.toast('Backup restored.', 'ok');
        } catch (e) { this.fail('Could not restore the backup', e); }
    },

    /* ---------------- dialogs and toasts */

    dialog ({title, body, danger, content, foot, cancel, required}) {
        const v = h('div.veil', {style: {zIndex: '9200'}});
        const w = h(`div.win.dlg${danger ? '.red' : ''}`, {role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1'}, h('h2', null, title), body ? h('p', null, body) : null, content || null, h('div.foot', null, foot));
        v.append(w);
        const back = this.root.activeElement;
        const close = () => { v.classList.add('out'); setTimeout(() => v.remove(), 180); if (back && back.isConnected) back.focus({preventScroll: true}); };
        v.addEventListener('keydown', e => {
            if (e.key === 'Escape' && !required) { e.stopPropagation(); cancel(); }
            if (e.key === 'Tab') {
                const f = [...w.querySelectorAll('button,input,textarea')].filter(x => !x.disabled);
                const i = f.indexOf(this.root.activeElement);
                const n = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i === f.length - 1 ? 0 : i + 1);
                e.preventDefault();
                if (f[n]) f[n].focus();
            }
        });
        this.dialogs.append(v);
        const first = w.querySelector('input,textarea') || w.querySelector('.foot button:last-child');
        if (first) first.focus({preventScroll: true});
        return close;
    },
    confirm ({title, body, ok = 'OK', cancel = 'Cancel', danger}) {
        return new Promise(resolve => {
            const end = v => { close(); resolve(v); };
            const close = this.dialog({title, body, danger, cancel: () => end(false), foot: [btn(cancel, () => end(false)), btn(ok, () => end(true), danger ? '.bad' : '.pri')]});
        });
    },
    alert ({title, body, danger, required, ok = 'Close'}) {
        return new Promise(resolve => {
            const end = () => { close(); resolve(); };
            const close = this.dialog({title, body, danger, required, cancel: end, foot: [btn(ok, end, danger ? '.bad' : '.pri')]});
        });
    },
    /** Resolves with the text, or null when cancelled. With `extra`, resolves with {value, extra}. */
    prompt ({title, body, label, placeholder, value = '', type = 'text', ok = 'OK', max = 2000, check, danger, extra}) {
        return new Promise(resolve => {
            const input = h('input.f', {id: 'pmc-ask', type, placeholder, maxlength: String(max), autocomplete: 'off', spellcheck: 'false'});
            input.value = value;
            const err = h('div.err', {role: 'alert'});
            const box = extra ? h('input', {type: 'checkbox'}) : null;
            const end = v => { close(); resolve(v); };
            const go = () => {
                const v = type === 'password' ? input.value : input.value.trim();
                const bad = check && check(v);
                if (bad) { err.textContent = bad; input.focus(); return; }
                end(extra ? {value: v, extra: box.checked} : v);
            };
            input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
            input.addEventListener('input', () => { err.textContent = ''; });
            const content = h('div', null, h('label.fl', {for: 'pmc-ask'}, label), input, err, box ? h('label.check', null, box, h('span', null, extra)) : null);
            const close = this.dialog({title, body, danger, content, cancel: () => end(null), foot: [btn('Cancel', () => end(null)), btn(ok, go, danger ? '.bad' : '.pri')]});
        });
    },
    kicked (reason) {
        this.close();
        this.dialogs.replaceChildren();
        this.toasts.replaceChildren();
        return this.alert({title: 'Removed from Collaboration', body: reason, danger: true, required: true, ok: 'Close'});
    },
    toast (text, kind) {
        if (!this.toasts) return;
        const same = [...this.toasts.children].find(t => t.textContent === text && !t.classList.contains('out'));
        if (same) return;
        const t = h(`div.toast${kind ? `.${kind}` : ''}`, null, text);
        this.toasts.append(t);
        while (this.toasts.childElementCount > 3) this.toasts.firstChild.remove();
        setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, 3600 + text.length * 25);
    },
    /** Steps aside while PenguinMod shows a prompt of its own. */
    async yieldTo (p) {
        let done = false;
        const t = setTimeout(() => { if (!done && this.veil) this.veil.classList.add('hide'); }, 60);
        try { return await p; } finally { done = true; clearTimeout(t); if (this.veil) this.veil.classList.remove('hide'); }
    },

    /* ---------------- header bar */

    hud () {
        const bar = document.querySelector('[class*="menu-bar_account-info-group"]');
        if (!bar) return;
        if (!this.hudHost) {
            this.hudHost = h('div', {id: 'pmc-hud', style: {display: 'flex', height: '100%', alignItems: 'center'}});
            const r = this.hudHost.attachShadow({mode: 'open'});
            r.append(h('style', null, CSS), this.hudBox = h('div.hud'));
        }
        if (this.hudHost.parentNode !== bar) bar.prepend(this.hudHost);
        const s = session;
        const users = s.inRoom ? s.users : [];
        const sig = JSON.stringify([s.state, s.settings.chat, this.chat.unread, this.chat.shown, s.role, users.map(u => [u.sid, u.name, u.role, u.color])]);
        if (sig === this.hudSig) return;
        this.hudSig = sig;
        if (!s.inRoom) { this.hudBox.replaceChildren(); return; }
        const shown = users.slice(0, 4);
        const rest = users.length - shown.length;
        const status = s.state === 'live' ? ROLE[s.role] : s.state === 'lost' ? 'Owner offline' : 'Connecting';
        this.hudBox.replaceChildren(...[
            h('div.stack', {'data-avatars': ''}, shown.map(u => h('button.who', {type: 'button', 'aria-label': u.name, onclick: () => this.show('people')}, avatar(u, 30), h('span.tip', null, u.name)))),
            rest > 0 ? h('button.more', {type: 'button', onclick: () => this.show('people')}, `+${rest} more`) : null,
            h('button.hb', {type: 'button', 'aria-label': 'Open Collab', onclick: () => this.show()}, h(`span.dot${s.state === 'live' ? '.on' : '.wait'}`), status),
            s.settings.chat && s.state === 'live' ? h('button.hb', {type: 'button', 'aria-label': 'Chat', onclick: () => this.chat.toggle()}, icon('chat'), this.chat.unread && !this.chat.shown ? h('span.pip', null, Math.min(99, this.chat.unread)) : null) : null
        ].filter(Boolean));
    }
};
const CSS_escape = s => (window.CSS && window.CSS.escape ? window.CSS.escape(s) : s.replace(/["\\]/g, '\\$&'));

/* ------------------------------------------------------------------ One editor per costume or sound */

UI.currentAsset = () => {
    const tab = Store.tab();
    const t = vm.editingTarget;
    if (!t || (tab !== 1 && tab !== 2)) return null;
    const panel = [...document.querySelectorAll('[class*="asset-panel_wrapper"]')].find(p => p.offsetParent);
    if (!panel) return null;
    const items = [...panel.querySelectorAll('[class*="sprite-selector-item_sprite-selector-item"]')];
    const i = items.findIndex(e => /is-selected/.test(e.className));
    const list = tab === 1 ? t.sprite.costumes : t.sprite.sounds;
    const o = list[i < 0 ? 0 : i];
    return o ? {k: key(tab === 1 ? 'C' : 'S', t.id, idFor(o)), area: panel.querySelector('[class*="asset-panel_detail-area"]'), kind: tab === 1 ? 'costume' : 'sound'} : null;
};
UI.locks = () => {
    const s = session;
    const a = s.inRoom ? UI.currentAsset() : null;
    let text = null;
    if (a && !s.can('edit')) text = s.state === 'live' ? 'View only. The owner can make you an editor.' : 'View only until the owner is back online.';
    if (a && s.can('edit')) {
        const who = s.lockedBy(a.k);
        if (who) text = `View only. ${who} is editing this ${a.kind}.`;
        const idle = Date.now() - (UI.lastInput || 0) > 180000;
        if (!who && !idle && s.locks.get(a.k) !== s.sid && (UI.askedLock !== a.k || Date.now() - UI.askedAt > 1500)) { UI.askedLock = a.k; UI.askedAt = Date.now(); s.send({t: 'lock', k: a.k}); }
        if (idle && s.locks.get(a.k) === s.sid) s.send({t: 'unlock'});
    }
    if (s.inRoom && !a && [...s.locks.values()].includes(s.sid)) { UI.askedLock = null; s.send({t: 'unlock'}); }
    let el = document.querySelector('.pmc-lock');
    if (!text || !a.area) { if (el) el.remove(); UI.viewOnly = false; return; }
    UI.viewOnly = true;
    if (!el || el.parentNode !== a.area) {
        if (el) el.remove();
        el = h('div.pmc-lock', null, h('div', {role: 'status'}));
        if (getComputedStyle(a.area).position === 'static') a.area.style.position = 'relative';
        a.area.append(el);
    }
    if (el.firstChild.textContent !== text) el.firstChild.textContent = text;
};

/* ------------------------------------------------------------------ Live cursors */

UI.cursors = {
    map: new Map(),
    init () {
        this.last = 0;
        window.addEventListener('pointermove', e => { UI.lastInput = Date.now(); this.track(e); }, {capture: true, passive: true});
        window.addEventListener('pointerdown', () => { UI.lastInput = Date.now(); }, {capture: true, passive: true});
        window.addEventListener('keydown', e => {
            UI.lastInput = Date.now();
            // Paint shortcuts act on the page, not the canvas, so the view-only cover alone would not stop them.
            const el = e.composedPath()[0];
            if (UI.viewOnly && Store.tab() !== 0 && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !e.composedPath().includes(UI.host)) stop(e);
        }, true);
        document.addEventListener('pointerleave', () => this.send(['x']));
        session.on('cursor', m => {
            const [sid, zone, x, y, tid] = m;
            const u = session.users.find(q => q.sid === sid);
            if (!u || sid === session.sid) return;
            let c = this.map.get(sid);
            if (!c) {
                const p = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                p.setAttribute('viewBox', '0 0 20 22');
                p.innerHTML = '<path d="M2 1.500l15.500 9.700-7 1.500-3.700 6.800z" stroke="#000" stroke-width="1.600" stroke-linejoin="round"/>';
                c = {el: h('div.cur', {'data-cursor': u.name}, p, h('span')), x: null};
                this.map.set(sid, c);
                UI.curLayer.append(c.el);
            }
            const color = PFP_COLORS.includes(u.color) ? u.color : ACCENT;
            c.el.querySelector('path').setAttribute('fill', color);
            const tag = c.el.querySelector('span');
            tag.textContent = u.name;
            tag.style.background = color;
            Object.assign(c, {zone, tx: +x, ty: +y, tid, at: Date.now()});
            this.loop();
        });
        session.on('change', () => { for (const [sid, c] of this.map) if (!session.users.some(u => u.sid === sid)) { c.el.remove(); this.map.delete(sid); } });
    },
    clear () { for (const c of this.map.values()) c.el.remove(); this.map.clear(); },
    send (m) { if (session.link && session.state === 'live' && session.users.length > 1) session.link.sendFast(m); },
    track (e) {
        const now = performance.now();
        if (session.state !== 'live' || session.users.length < 2) return;
        clearTimeout(this.tail);
        // Always send where the pointer came to rest, even if it stopped between two updates.
        if (now - this.last < 33) { const at = {clientX: e.clientX, clientY: e.clientY}; this.tail = setTimeout(() => this.track(at), 34); return; }
        this.last = now;
        const cv = runtime.renderer && runtime.renderer.canvas;
        const r = cv && cv.getBoundingClientRect();
        if (r && r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
            this.send(['s', +((e.clientX - r.left) / r.width).toFixed(4), +((e.clientY - r.top) / r.height).toFixed(4)]);
            this.on = true;
            return;
        }
        const ws = mainWs();
        const b = ws && ws.isVisible() && ws.getParentSvg().getBoundingClientRect();
        if (b && b.width && e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom) {
            const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ws.getCanvas().getScreenCTM().inverse());
            this.send(['w', Math.round(p.x), Math.round(p.y), vm.editingTarget && vm.editingTarget.id]);
            this.on = true;
            return;
        }
        if (this.on) { this.on = false; this.send(['x']); }
    },
    place (c) {
        if (Date.now() - c.at > 20000) return null;
        if (c.zone === 's') {
            const cv = runtime.renderer && runtime.renderer.canvas;
            const r = cv && cv.getBoundingClientRect();
            return r && r.width ? [r.left + c.tx * r.width, r.top + c.ty * r.height] : null;
        }
        if (c.zone === 'w') {
            const ws = mainWs();
            if (!ws || !ws.isVisible() || !vm.editingTarget || vm.editingTarget.id !== c.tid) return null;
            const b = ws.getParentSvg().getBoundingClientRect();
            if (!b.width) return null;
            const p = new DOMPoint(c.tx, c.ty).matrixTransform(ws.getCanvas().getScreenCTM());
            return p.x < b.left || p.x > b.right || p.y < b.top || p.y > b.bottom ? null : [p.x, p.y];
        }
        return null;
    },
    loop () {
        if (this.raf) return;
        const step = () => {
            this.raf = 0;
            let any = false;
            for (const c of this.map.values()) {
                const p = this.place(c);
                c.el.style.opacity = p ? '1' : '0';
                if (!p) { c.x = null; if (Date.now() - c.at < 20000) any = true; continue; }
                any = true;
                if (c.x === null) [c.x, c.y] = p; else { c.x += (p[0] - c.x) * 0.38; c.y += (p[1] - c.y) * 0.38; }
                c.el.style.transform = `translate(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px)`;
            }
            if (any) this.raf = requestAnimationFrame(step);
        };
        this.raf = requestAnimationFrame(step);
    }
};

/* ------------------------------------------------------------------ Chat */

UI.chat = {
    shown: false, unread: 0, re: null, typing: new Map(),
    init () {
        session.on('chat', c => {
            if (c && !c.sys && c.sid !== session.sid && !this.shown) {
                this.unread++;
                if (this.mentions(c.text)) UI.toast(`${c.name} mentioned you in chat.`);
            }
            if (c && c.sid) this.typing.delete(c.sid);
            this.draw(!!c);
            UI.hud();
        });
        session.on('typing', sid => { this.typing.set(sid, Date.now()); this.drawTyping(); });
        session.on('change', () => { if (this.shown && (!session.settings.chat || session.state !== 'live')) this.toggle(false); });
        setInterval(() => { if (this.shown) this.drawTyping(); }, 1000);
    },
    mentions (text) {
        const p = session.profile();
        return [p.username, p.alias].filter(Boolean).some(n => text.toLowerCase().includes(`@${n.toLowerCase()}`));
    },
    toggle (on = !this.shown) {
        if (on === this.shown) return;
        this.shown = on;
        if (!on) { if (this.box) this.box.remove(); this.box = null; UI.hud(); return; }
        this.unread = 0;
        this.re = null;
        this.list = h('div.msgs', {role: 'log', 'aria-label': 'Messages'});
        this.note = h('div.typing');
        this.reBar = h('div');
        this.input = h('textarea.f', {rows: '1', maxlength: String(CONFIG.CHAT_LIMIT), placeholder: 'Message', 'aria-label': 'Message'});
        this.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.post(); } if (e.key === 'Escape') { if (this.re) this.reply(null); else this.toggle(false); } });
        this.input.addEventListener('input', () => {
            this.input.style.height = 'auto';
            this.input.style.height = `${this.input.scrollHeight + 2}px`;
            if (this.input.value && Date.now() - (this.told || 0) > 2000) { this.told = Date.now(); session.send({t: 'typing'}); }
        });
        const wrap = h('div.in', null, this.input, h('div.bt', null, iconBtn('smile', 'Emoji', () => this.emoji(wrap)), iconBtn('send', 'Send', () => this.post())));
        const top = h('div.top', null, icon('chat'), h('b.grow', null, 'Chat'), iconBtn('x', 'Close chat', () => this.toggle(false), '.x'));
        this.box = h('div.chat', {role: 'dialog', 'aria-label': 'Chat'}, top, this.list, this.note, h('div.write', null, this.reBar, wrap));
        if (this.pos) Object.assign(this.box.style, this.pos);
        this.drag(top);
        UI.layer.append(this.box);
        this.draw(true);
        this.input.focus({preventScroll: true});
        UI.hud();
    },
    drag (top) {
        top.addEventListener('pointerdown', e => {
            if (e.target.closest('button')) return;
            const r = this.box.getBoundingClientRect();
            const dx = e.clientX - r.left;
            const dy = e.clientY - r.top;
            top.setPointerCapture(e.pointerId);
            const move = m => {
                this.pos = {left: `${clamp(m.clientX - dx, 6, innerWidth - r.width - 6)}px`, top: `${clamp(m.clientY - dy, 6, innerHeight - r.height - 6)}px`, right: 'auto', bottom: 'auto'};
                Object.assign(this.box.style, this.pos);
            };
            top.addEventListener('pointermove', move);
            top.addEventListener('pointerup', () => top.removeEventListener('pointermove', move), {once: true});
        });
    },
    emoji (wrap) {
        const old = wrap.querySelector('.emo');
        if (old) return old.remove();
        wrap.append(h('div.emo', null, EMOJI.map(e => h('button', {type: 'button', 'aria-label': e, onclick: () => { const i = this.input; i.setRangeText(e, i.selectionStart, i.selectionEnd, 'end'); wrap.querySelector('.emo').remove(); i.focus(); }}, e))));
        return undefined;
    },
    post () {
        const text = this.input.value.trim();
        if (!text) return;
        session.send({t: 'chat', text, re: this.re && this.re.id});
        this.input.value = '';
        this.input.style.height = 'auto';
        this.reply(null);
    },
    reply (c) {
        this.re = c;
        this.reBar.replaceChildren(...(c ? [h('div.row.sm.dim', {style: {padding: '0 2px 6px'}}, icon('reply'), h('span.grow.cut', null, `${c.name}: ${c.text}`), iconBtn('x', 'Cancel reply', () => this.reply(null)))] : []));
        if (c) this.input.focus();
    },
    drawTyping () {
        if (!this.note) return;
        const now = Date.now();
        for (const [sid, t] of this.typing) if (now - t > 3500) this.typing.delete(sid);
        const names = [...this.typing.keys()].map(sid => (session.users.find(u => u.sid === sid) || {}).name).filter(Boolean);
        this.note.textContent = !names.length ? '' : names.length === 1 ? `${names[0]} is typing` : names.length === 2 ? `${names[0]} and ${names[1]} are typing` : 'Several people are typing';
    },
    /** **bold**, *italic*, ~~strike~~, `code`, links and @mentions. */
    format (text) {
        const out = [];
        const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(~~[^~\n]+~~)|(https?:\/\/[^\s<>"']+)|(@[^\s@,.!?:;]{3,40})/g;
        let at = 0;
        let m;
        while ((m = re.exec(text))) {
            if (m.index > at) out.push(text.slice(at, m.index));
            const s = m[0];
            if (m[1]) out.push(h('code', null, s.slice(1, -1)));
            else if (m[2]) out.push(h('strong', null, s.slice(2, -2)));
            else if (m[3]) out.push(h('em', null, s.slice(1, -1)));
            else if (m[4]) out.push(h('s', null, s.slice(2, -2)));
            else if (m[5]) out.push(h('a', {href: s, target: '_blank', rel: 'noopener noreferrer'}, s));
            else out.push(this.mentions(s) ? h('span.at-me', null, s) : h('strong', null, s));
            at = m.index + s.length;
        }
        if (at < text.length) out.push(text.slice(at));
        return out;
    },
    draw (stick) {
        if (!this.shown || !this.list) return;
        const near = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 80;
        let prev = null;
        this.list.replaceChildren(...(session.chat.length ? session.chat.map(c => {
            if (c.sys) { prev = null; return h('div.sys', null, c.text); }
            const first = !prev || prev.sid !== c.sid || c.at - prev.at > 300000 || c.re;
            prev = c;
            const rx = Object.keys(c.rx || {}).filter(e => c.rx[e].length);
            return h(`div.m${first ? '.first' : ''}${c.sid !== session.sid && this.mentions(c.text) ? '.me-at' : ''}`, null,
                h('div.gut', null, first ? avatar(c, 28) : null),
                h('div.grow', null, first ? h('div', null, h('span.n', {style: {color: PFP_COLORS.includes(c.color) ? c.color : ACCENT}}, c.name), h('span.at', null, new Date(c.at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}))) : null,
                    c.re ? h('span.re.cut', null, `${c.re.name}: ${c.re.text}`) : null, h('div.tx', null, this.format(c.text)),
                    rx.length ? h('div.rx', null, rx.map(e => h(`button${c.rx[e].includes(session.uid) ? '.mine' : ''}`, {type: 'button', onclick: () => session.send({t: 'react', id: c.id, e})}, `${e} ${c.rx[e].length}`))) : null),
                h('div.tools', null, REACTIONS.slice(0, 4).map(e => h('button', {type: 'button', 'aria-label': `React ${e}`, onclick: () => session.send({t: 'react', id: c.id, e})}, e)),
                    h('button', {type: 'button', 'aria-label': 'Reply', onclick: () => this.reply(c)}, icon('reply')),
                    c.uid === session.uid || session.isOwner ? h('button', {type: 'button', 'aria-label': 'Delete message', onclick: () => session.send({t: 'delmsg', id: c.id})}, icon('bin')) : null));
        }) : [h('div.empty', null, 'No messages yet. Say hello.')]));
        if (stick && near || !this.seen) { this.list.scrollTop = this.list.scrollHeight; this.seen = true; }
    }
};

/* ------------------------------------------------------------------ Start */

const ICON_URI = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#00E6FF"/><g fill="none" stroke="#fff" stroke-width="2.600" stroke-linejoin="round"><path d="M16 9l7.500 4.300v8.600L16 26.200l-7.500-4.300v-8.600z" fill="#ffffff44"/><path d="M24.500 15l7.500 4.300v8.600l-7.500 4.300-7.500-4.300v-8.600z" fill="#00141a55"/></g></svg>')}`;

class CollabExtension {
    getInfo () {
        return {
            id: EXT_ID,
            name: 'Collab',
            color1: ACCENT,
            color2: '#00C7DD',
            color3: '#0098AA',
            menuIconURI: ICON_URI,
            blocks: [{blockType: 'button', text: 'See main menu', func: 'openMenu'}]
        };
    }
    openMenu () { UI.show(); }
}

const instance = new CollabExtension();
Object.defineProperty(vm, INSTANCE, {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({extension: instance, onSecondImport: () => UI.toast('Collab is already running in this project.')})
});

session = new Session();
installVmGuards();
installPortalGuards();
UI.init();
patchBlockly();

runtime.on('PROJECT_LOADED', () => { if (!session.inRoom) ensureProjectId(); applyRestrictions(); });
runtime.on('PROJECT_CHANGED', () => {
    session.dirtyBackup = true;
    if (session.inRoom && vm.editingTarget) session.sync.touch(vm.editingTarget.id);
});
vm.on('workspaceUpdate', () => { session.sync.wsBlocks.clear(); session.sync.wsVars = false; });

// Heartbeat: sends local edits about 30 times a second and applies anything that had to wait.
setInterval(() => { if (session.inRoom) { try { session.sync.tick(); } catch (e) { console.error('[Collab]', e); } } }, 33);

let lastView = '';
setInterval(() => {
    patchBlockly();
    pinExtension(instance);
    const ws = mainWs();
    if (ws && session.inRoom && ws.options.readOnly !== !session.can('edit')) applyRestrictions();
    if (session.state === 'live') {
        const v = {tab: Store.tab(), tid: vm.editingTarget ? vm.editingTarget.id : ''};
        const sig = `${session.sid}|${v.tab}|${v.tid}`;
        if (sig !== lastView) { lastView = sig; session.send({t: 'view', v}); }
        if (projectId() !== session.room.pid) ensureProjectId(session.room.pid);
    } else if (!session.inRoom && Store.ready() && runtime.getTargetForStage() && !projectId()) ensureProjectId();
}, 250);

if (window.ReduxStore) ReduxStore.subscribe(enforceStore);
new MutationObserver(list => {
    if (!session.inRoom || session.isOwner) return;
    for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) tagMenus(n);
}).observe(document.body, {childList: true, subtree: true});

setInterval(async () => {
    if (!session.dirtyBackup || !session.can('save') || !runtime.getTargetForStage() || (session.inRoom && session.state !== 'live')) return;
    session.dirtyBackup = false;
    try { await Backups.save('auto'); UI.lastAuto = Date.now(); } catch (e) { warn('Autosave failed', e); }
}, CONFIG.AUTOSAVE_MS);

(async () => {
    // Links load the extension before the editor has finished opening its first project.
    for (let i = 0; i < 400 && !(registered && Store.ready() && runtime.getTargetForStage() && mainWs()); i++) { pinExtension(instance); await sleep(50); }
    patchBlockly();
    ensureProjectId();
    session.dirtyBackup = false;
    // Give PenguinMod a moment to report the signed-in account.
    for (let i = 0; i < 15 && !Store.username(); i++) await sleep(100);
    const code = parseCode(new URLSearchParams(location.search).get('collabId'));
    if (code) return UI.join(code);
    const rooms = await Rooms.list().catch(() => []);
    if (rooms.length) UI.show('home');
    return undefined;
})();

Scratch.extensions.register(instance);
})(Scratch);

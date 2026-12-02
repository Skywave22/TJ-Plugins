/**
 * SkyStream provider plugin — 321movies.xyz (321movies.co.uk now redirects here)
 *
 * How this plugin gets its data (all verified against the live site, Sept 2026):
 *  - 321movies.xyz is a client-rendered Next.js app: its HTML contains no links, so DOM
 *    scraping is useless. Its catalogue is the TMDB v3 API, using the public read token that
 *    the site itself ships inside its browser bundle (NEXT_PUBLIC_TMDB_ACCESS_TOKEN).
 *  - Playable sources come from the site's own player API:
 *      GET {SITE}/api/player/vixsrc-playlist?type=movie&id={tmdbId}
 *      GET {SITE}/api/player/vixsrc-playlist?type=tv&id={tmdbId}&season={s}&episode={e}
 *    -> { "playlist": [ { "sources": [ { type, file, label, provider, default } ] } ] }
 *    where `file` is "enc:" + base64url(XOR-obfuscated URL). The XOR key is a public constant
 *    in the site's player bundle; it is link obfuscation, NOT DRM, and is not bypassed here.
 *  - Every decoded source is probed with the headers the player will use (site Referer/Origin).
 *    Verified ones are listed first (Hindi audio, then best quality); 403/timeouts are kept,
 *    labelled "(may not play)"; definitively dead ones (404/451/5xx/DNS/HTML) are dropped.
 *  - No spoofed X-Forwarded-For / CF-Connecting-IP headers: Cloudflare answers 403 to them.
 *
 * Runtime constraints honoured (SkyStream Gen 2 / QuickJS):
 *  - no fetch()/XHR: uses http_get; no Node-only globals; no `new URL`.
 *  - StreamResult has no `quality` field -> the quality label is carried in `source`.
 *  - cb() is called exactly once on every path.
 */
(function (__ngRawGet, __ngRawPost) {
    "use strict";

    // ── network guard (TJ-Plugins shared helper) ─────────────────────────────────
    // Many internet providers block streaming sites (fake DNS answers, cut connections), and
    // Cloudflare-protected sites often ban whole countries or VPN ranges. Then a plugin only
    // works over a VPN. This wraps this plugin's own http_get / http_post (never the shared
    // globals):
    //   1. A request that fails at network level (status 0: DNS failure, reset/refused, TLS
    //      cut, timeout), returns HTTP 451, a Cloudflare block/challenge page, or an ISP block
    //      page is retried on the site's mirror domains (first one that works wins).
    //   2. If that fails too, the request goes through the TJ-Plugins relay (geo-pass): the
    //      relay fetches the page from Cloudflare's network and hands it back. A blocked host
    //      is remembered, so later requests go straight to the relay. Video link checks
    //      (Range requests) never use the relay: the player has to reach the video directly.
    //   3. If nothing works, the user gets an error that says the site is blocked on their
    //      network and how to get around it, instead of "no results" or a raw error.
    var __NG_MIRRORS = [];
    var __NG_RELAY = {"url": "", "key": "tj-relay-2026-skystream", "config": "https://raw.githubusercontent.com/Skywave22/TJ-Plugins/main/relay.json"};
    // group 0 = this site (manifest.baseUrl + manifest.domains + known mirrors); then shared APIs with official aliases
    var __NG = { get: __ngRawGet, post: __ngRawPost, groups: [[], ['https://api.themoviedb.org', 'https://api.tmdb.org']],
        active: {}, relayed: {}, relays: null, ready: null, fails: [] };
    var __NG_RELAY_TTL = 6 * 3600 * 1000;
    function __ngHost(u) { var m = String(u || '').match(/^https?:\/\/([^\/?#:]+)/i); return m ? m[1].toLowerCase() : ''; }
    function __ngBare(h) { return String(h || '').toLowerCase().replace(/^www\./, ''); }
    function __ngSwap(u, origin) { return origin + String(u).replace(/^https?:\/\/[^\/?#]+/i, ''); }
    (function () {
        var list = [], seen = {};
        try { if (manifest && manifest.baseUrl) list.push(manifest.baseUrl); } catch (_) {}
        try { ((manifest && manifest.domains) || []).forEach(function (d) { list.push(d && d.url ? d.url : d); }); } catch (_) {}
        list = list.concat(__NG_MIRRORS);
        list.forEach(function (u) {
            var m = String(u || '').match(/^(https?:\/\/[^\/?#]+)/i);
            if (!m || seen[__ngBare(__ngHost(m[1]))]) return;
            seen[__ngBare(__ngHost(m[1]))] = 1;
            __NG.groups[0].push(m[1].replace(/^http:/i, 'https:'));
        });
    })();
    function __ngGroupOf(h) {
        h = __ngBare(h);
        if (!h) return -1;
        for (var g = 0; g < __NG.groups.length; g++) {
            if (__NG.groups[g].some(function (o) { return __ngBare(__ngHost(o)) === h; })) return g;
        }
        return -1;
    }
    function __ngInGroup(h) { return __ngGroupOf(h) >= 0; }
    var __NG_BLOCK_TEXT = /(has been|is|was) (blocked|restricted|disabled)|access (to this [a-z ]{0,20})?(is|has been) (denied|restricted|blocked)|blocked (as per|by order|under|by court|by the)|not available in your (country|region)|website (is )?blocked|prohibited for viewership|content that is prohibited/i;
    var __NG_BLOCK_WHO = /court|order|government|ministry|authority|department|telecom|regulat|commission|law|legal|isp\b|internet service provider|operator|prohibited/i;
    var __NG_BLOCK_HOST = /internetpositif|trustpositif|blockpage|block\.|blocked\.|warning\.or\.kr|lawfulblock|zapret|rkn\.gov|eais\.|safebrowse|surfsafe|netalerts/i;
    var __NG_BLOCK_TITLE = /<title>[^<]{0,80}(blocked|prohibited|restricted|access denied|surf safely|not allowed|site unavailable in your)[^<]{0,80}<\/title>/i;
    var __NG_CF_BLOCK = /cf-error-details|Attention Required! \| Cloudflare|<title>Just a moment|cf-chl-|challenge-platform|Sorry, you have been blocked|error code: 10(0[0-9]|1[0-9]|20)\b/i;
    function __ngBad(r, reqUrl) {
        if (!r) return 'no response';
        var st = Number(r.status || r.statusCode || r.code || 0);
        if (st === 0) {
            var e = String(r.error || '');
            if (/cancel/i.test(e)) return '';
            return e || 'connection failed';
        }
        if (st === 451) return 'HTTP 451';
        var body = String(r.body || '');
        // a Cloudflare ban/challenge the app could not solve (country, VPN or ISP range blocked by the site)
        if ((st === 403 || st === 503 || st === 429 || st >= 520) && __NG_CF_BLOCK.test(body.slice(0, 30000))) return 'Cloudflare block (' + st + ')' + (__ngHost(reqUrl) ? ' at ' + __ngHost(reqUrl) : '');
        var fin = String(r.finalUrl || '');
        if (fin && __ngHost(fin) !== __ngHost(reqUrl) && __NG_BLOCK_HOST.test(__ngHost(fin))) return 'ISP block page';
        if (body.length < 40000 && !/cloudflare/i.test(body)) {
            if (__NG_BLOCK_TEXT.test(body) && __NG_BLOCK_WHO.test(body)) return 'ISP block page';
            if (__NG_BLOCK_TITLE.test(body) && __NG_BLOCK_WHO.test(body)) return 'ISP block page';
        }
        return '';
    }
    function __ngWhy(e) {
        e = String(e || '');
        var host = (String(e || '').match(/\bat ([a-z0-9.-]+\.[a-z]{2,})/i) || [])[1] || '';
        if (/cloudflare/i.test(e)) return 'Cloudflare "verify you are human" wall' + (host ? ' at ' + host : '') + ' (it refuses every app client, not just your network)';
        if (/host lookup|ENOTFOUND|getaddrinfo|No address|EAI_|name resolution/i.test(e)) return 'host does not resolve any more' + (host ? ' (' + host + ')' : '') + ' - the site retired that domain';
        if (/refused|ECONNREFUSED/i.test(e)) return 'connection refused';
        if (/timed? ?out|timeout|ETIMEDOUT/i.test(e)) return 'timed out';
        if (/reset|ECONNRESET|closed|terminated|EOF|handshake|TLS|SSL|certificate|EPIPE|aborted/i.test(e)) return 'connection cut';
        if (/451|block page/i.test(e)) return e;
        return 'connection failed';
    }
    function __ngNote(host, why) {
        __NG.fails.push({ host: host, why: __ngWhy(why), t: Date.now() });
        if (__NG.fails.length > 60) __NG.fails.shift();
    }
    // a host that failed and was then reached another way is no longer an error
    function __ngResolved(host) {
        host = __ngBare(host);
        __NG.fails = __NG.fails.filter(function (f) { return __ngBare(f.host) !== host; });
    }
    function __ngWait(p, ms) {
        return new Promise(function (resolve) {
            var t = setTimeout(function () { resolve(null); }, ms);
            Promise.resolve(p).then(function (v) { clearTimeout(t); resolve(v); }, function () { clearTimeout(t); resolve(null); });
        });
    }
    function __ngInit() {
        if (__NG.ready) return __NG.ready;
        __NG.ready = (async function () {
            if (typeof getPreference !== 'function') return;
            try {
                var v = await __ngWait(getPreference('tj_net_mirror'), 1500);
                var o = v ? JSON.parse(String(v)) : null;
                // only reuse it while the user has not picked another domain in the plugin settings
                if (o && o.base === __NG.groups[0][0]) {
                    Object.keys(o.active || {}).forEach(function (g) {
                        var a = o.active[g];
                        if (__ngGroupOf(__ngHost(a)) === +g) __NG.active[g] = a;
                    });
                }
                if (o && o.relayed) {
                    Object.keys(o.relayed).forEach(function (h) {
                        if (Date.now() - Number(o.relayed[h]) < __NG_RELAY_TTL) __NG.relayed[h] = Number(o.relayed[h]);
                    });
                }
            } catch (_) {}
        })();
        return __NG.ready;
    }
    function __ngSave() {
        try {
            if (typeof setPreference === 'function') {
                setPreference('tj_net_mirror', JSON.stringify({ base: __NG.groups[0][0], active: __NG.active, relayed: __NG.relayed }));
            }
        } catch (_) {}
    }
    function __ngRemember(g, origin) { __NG.active[g] = origin; __ngSave(); }
    function __ngHeaders(h, origin) {
        if (!h || typeof h !== 'object') return h;
        var out = {}, g = __ngGroupOf(__ngHost(origin));
        Object.keys(h).forEach(function (k) {
            var v = h[k];
            if (/^(referer|origin)$/i.test(k) && typeof v === 'string' && g >= 0 && __ngGroupOf(__ngHost(v)) === g) v = __ngSwap(v, origin);
            out[k] = v;
        });
        return out;
    }
    function __ngIsProbe(h) {
        return !!h && typeof h === 'object' && Object.keys(h).some(function (k) { return /^range$/i.test(k); });
    }
    async function __ngCall(method, url, headers, body) {
        try {
            var r = method === 'POST' ? await __NG.post(url, headers, body) : await __NG.get(url, headers);
            return { r: r, err: null };
        } catch (e) {
            return { r: { status: 0, statusCode: 0, body: '', error: String((e && e.message) || e) }, err: e };
        }
    }
    // Relay list = built-in url (if any) + the repo's relay.json, read once (only after a block) and cached
    // for 6 h. Editing relay.json in the GitHub repo switches every installed plugin to new relays without
    // a plugin update; several relays are tried in order (spare capacity on the free plan).
    function __ngRelayList() {
        if (__NG.relays) return __NG.relays;
        __NG.relays = (async function () {
            var list = [], key = (__NG_RELAY && __NG_RELAY.key) || '';
            if (__NG_RELAY && __NG_RELAY.url) list.push(__NG_RELAY.url);
            var cfg = null;
            try {
                if (typeof getPreference === 'function') {
                    var c = await __ngWait(getPreference('tj_net_relays'), 1500);
                    var o = c ? JSON.parse(String(c)) : null;
                    if (o && Date.now() - Number(o.t) < __NG_RELAY_TTL) cfg = o.cfg;
                }
            } catch (_) {}
            if (!cfg && __NG_RELAY && __NG_RELAY.config) {
                var res = await __ngCall('GET', __NG_RELAY.config + (__NG_RELAY.config.indexOf('?') < 0 ? '?' : '&') + 't=' + Math.floor(Date.now() / 3600000), { 'Cache-Control': 'no-cache' }, null);
                try { cfg = JSON.parse(String((res.r && res.r.body) || '')); } catch (_) { cfg = null; }
                if (cfg) {
                    // an empty list (relay not set up yet) is re-checked after 30 min instead of 6 h
                    var t = (cfg.relays && cfg.relays.length) ? Date.now() : Date.now() - __NG_RELAY_TTL + 30 * 60000;
                    try { if (typeof setPreference === 'function') setPreference('tj_net_relays', JSON.stringify({ t: t, cfg: cfg })); } catch (_) {}
                }
            }
            if (cfg && cfg.relays && cfg.relays.length) {
                cfg.relays.forEach(function (u) { if (/^https?:\/\//i.test(u) && list.indexOf(u) < 0) list.push(String(u).replace(/\/+$/, '')); });
                if (cfg.key) key = String(cfg.key);
            }
            return { list: list, key: key };
        })();
        return __NG.relays;
    }
    function __ngIsRelayHost(h) {
        h = __ngBare(h);
        return /\.workers\.dev$/.test(h) || (!!__NG_RELAY && !!__NG_RELAY.url && h === __ngBare(__ngHost(__NG_RELAY.url)));
    }
    async function __ngRelay(method, url, headers, body) {
        var rl = await __ngRelayList();
        if (!rl.list.length) return null;
        var payload = JSON.stringify({
            url: url, method: method, headers: headers && typeof headers === 'object' ? headers : {},
            body: body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body))
        });
        for (var i = 0; i < rl.list.length && i < 3; i++) {
            var res = await __ngCall('POST', rl.list[i], { 'Content-Type': 'application/json', 'x-tj-key': rl.key }, payload);
            var r = res.r, st = Number((r && (r.status || r.statusCode)) || 0);
            if (st !== 200) continue; // down or over its daily limit: next relay
            var j = null;
            try { j = JSON.parse(String(r.body || '')); } catch (_) {}
            if (!j || typeof j !== 'object') continue;
            var code = Number(j.status || 0);
            return { code: code, statusCode: code, status: code, body: String(j.body || ''), headers: j.headers || {},
                finalUrl: j.finalUrl || url, error: j.error, relayed: true };
        }
        return null;
    }
    async function __ngViaRelay(method, url, headers, body) {
        var rr = await __ngRelay(method, url, headers, body);
        if (!rr) return null;
        var b = __ngBad(rr, url);
        if (b) { __ngNote(__ngHost(url), b + ' (relay)'); return null; }
        var h = __ngBare(__ngHost(url));
        __NG.relayed[h] = Date.now();
        __ngResolved(h);
        __ngSave();
        return rr;
    }
    async function __ngRequest(method, url, headers, body) {
        await __ngInit();
        var host = __ngHost(url), g = __ngGroupOf(host), mine = g >= 0;
        var canRelay = !!__NG_RELAY && !!(__NG_RELAY.url || __NG_RELAY.config) && !__ngIsProbe(headers) && !__ngIsRelayHost(host) && !/raw\.githubusercontent\.com$/.test(host);
        var target = url, h0 = headers, act = mine ? __NG.active[g] : '';
        if (act && __ngBare(__ngHost(act)) !== __ngBare(host)) {
            target = __ngSwap(url, act);
            h0 = __ngHeaders(headers, act);
        }
        // known blocked on this network: go straight to the relay (re-checked after a few hours)
        var rh = __ngBare(__ngHost(target));
        if (canRelay && __NG.relayed[rh] && Date.now() - __NG.relayed[rh] < __NG_RELAY_TTL) {
            var quick = await __ngViaRelay(method, target, h0, body);
            if (quick) return quick;
        }
        var first = await __ngCall(method, target, h0, body);
        var bad = __ngBad(first.r, target);
        if (!bad) { if (__NG.relayed[rh]) { delete __NG.relayed[rh]; __ngSave(); } return first.r; }
        __ngNote(__ngHost(target), bad);
        if (mine) {
            var tried = __ngBare(__ngHost(target));
            var alts = __NG.groups[g].filter(function (o) { return __ngBare(__ngHost(o)) !== tried; }).slice(0, 5);
            if (alts.length) {
                // all mirrors at once; the first one that answers properly wins
                var hit = await new Promise(function (resolve) {
                    var left = alts.length;
                    alts.forEach(function (o) {
                        __ngCall(method, __ngSwap(url, o), __ngHeaders(headers, o), body).then(function (res) {
                            var b = __ngBad(res.r, __ngSwap(url, o));
                            if (!b) resolve({ o: o, r: res.r });
                            else { __ngNote(__ngHost(o), b); if (--left === 0) resolve(null); }
                        });
                    });
                });
                if (hit) { __ngRemember(g, hit.o); __ngResolved(tried); return hit.r; }
            }
        }
        if (canRelay) {
            var viaRelay = await __ngViaRelay(method, target, h0, body);
            if (viaRelay) return viaRelay;
        }
        if (first.err) throw first.err;
        return first.r;
    }
    var http_get = function (url, headers, cb) {
        return __ngRequest('GET', url, headers, null).then(function (r) { if (typeof cb === 'function') cb(r); return r; });
    };
    var http_post = function (url, headers, body, cb) {
        return __ngRequest('POST', url, headers, body).then(function (r) { if (typeof cb === 'function') cb(r); return r; });
    };
    // strong = the network itself refused the site (typical block); weak = only timeouts (may just be a slow/down site)
    function __ngStrong(why) { return why !== 'timed out' && why !== 'connection failed' && !/verify you are human/i.test(why); }
    function __ngExplain(name, res, t0) {
        if (!res || res.success !== false) return res;
        // the plugin already diagnosed this precisely (browser-only wall, dead domain, player refusal) - do not replace it
        if (/refuses every app client|Cloudflare "verify you are human" wall|no plugin can|does not resolve any more|does not resolve/i.test(String(res.message || ''))) return res;
        var recent = __NG.fails.filter(function (f) { return f.t >= t0 && !__ngIsRelayHost(f.host); });
        if (!recent.length) return res;
        var tip = ' Fix: phone Settings → Private DNS → dns.google (Android), or SkyStream Settings → Accounts, Network & Downloads → DNS over HTTPS → On' +
            (__NG.groups[0].length > 1 ? ', or pick another domain in this plugin\'s settings' : '') +
            '. If it still fails, your provider blocks the site completely: use a VPN.';
        function hostsOf(list) { var hs = []; list.forEach(function (f) { if (hs.indexOf(f.host) < 0) hs.push(f.host); }); return hs.slice(0, 3).join(', '); }
        var site = recent.filter(function (f) { return __ngInGroup(f.host); });
        var siteStrong = site.filter(function (f) { return __ngStrong(f.why); });
        if (siteStrong.length) {
            return { success: false, errorCode: 'SITE_BLOCKED',
                message: hostsOf(siteStrong) + ' is blocked on your network (' + siteStrong[siteStrong.length - 1].why +
                    ') - that is why it works with a VPN.' + tip };
        }
        if (site.length && name !== 'loadStreams') {
            return { success: false, errorCode: 'SITE_UNREACHABLE',
                message: hostsOf(site) + ' is not responding (' + site[site.length - 1].why + '). The site may be down or overloaded - ' +
                    'try again in a few minutes. If it only works with a VPN, your provider is blocking it.' + tip };
        }
        if (name === 'loadStreams') {
            var strong = recent.filter(function (f) { return __ngStrong(f.why); });
            if (strong.length) {
                return { success: false, errorCode: 'HOSTS_BLOCKED',
                    message: 'The video servers for this title (' + hostsOf(strong) + ') are blocked on your network (' +
                        strong[strong.length - 1].why + ') - that is why it works with a VPN.' + tip };
            }
        }
        return res;
    }
    function __ngWrapExports() {
        ['getHome', 'search', 'load', 'loadStreams'].forEach(function (name) {
            var f = globalThis[name];
            if (typeof f !== 'function' || f.__ng) return;
            var w = function () {
                var args = Array.prototype.slice.call(arguments), i = args.length - 1, t0 = Date.now();
                if (i >= 0 && typeof args[i] === 'function') {
                    var cb = args[i];
                    args[i] = function (res) {
                        var out = res;
                        try { out = __ngExplain(name, res, t0); } catch (_) {}
                        return cb(out);
                    };
                }
                return f.apply(this, args);
            };
            w.__ng = true;
            globalThis[name] = w;
        });
    }
    // ── end network guard ────────────────────────────────────────────────────────


    var TMDB = "https://api.themoviedb.org/3";
    var IMG = "https://image.tmdb.org/t/p/";
    var TMDB_TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJiYmYxODFkOTRiMzk2MTg1ZDBhYmQ5NzA5M2ZkNDhlMCIsIm5iZiI6MTY5MjUzNzk2MS45MTgwMDAyLCJzdWIiOiI2NGUyMTQ2OTM3MTA5NzAxMWM1NDk3YjgiLCJzY29wZXMiOlsiYXBpX3JlYWQiXSwidmVyc2lvbiI6MX0.t4GsujVl9LceOrnPmx-WDdncTSAx60QBLAoaiuTCvXI";
    var PLAYER_KEY = "j7wYkYhVgQn5x2L6k2M8hVQfD4zN3bP1aR7uT0cXyE6dZX4sWAd87JKMN8HHGG654GVCFRLMNBOPUY7LK";
    var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    // All-in-one gives every embedded plugin 30 s; the app gives 90 s. Stay under both.
    var IN_AIO = typeof manifest !== "undefined" && !!manifest && manifest.aio === true;

    // Sources the site's player marks as most reliable are tried first.
    var PREFERRED = ["rivestream", "streamaggregator", "peestream", "movy", "pstream", "frame", "bcine", "cinesrc", "vidgod"];
    var MAX_STREAMS = 16;

    function site() {
        var b = (typeof manifest !== "undefined" && manifest.baseUrl) ? manifest.baseUrl : "https://321movies.xyz";
        return String(b).replace(/\/+$/, "");
    }
    function hdr(extra) {
        var h = { "User-Agent": UA };
        if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k]; } }
        return h;
    }
    function fail(cb, code, msg) { cb({ success: false, errorCode: code, message: String(msg || code) }); }

    /** GET with a hard deadline; never throws. */
    async function req(url, headers, ms) {
        var timer = null;
        try {
            var p = http_get(url, headers || hdr());
            var race = await Promise.race([
                Promise.resolve(p),
                new Promise(function (_, rej) {
                    timer = setTimeout(function () { rej(new Error("timeout after " + (ms || 15000) + "ms")); }, ms || 15000);
                }),
            ]);
            return {
                status: Number(race && (race.status || race.statusCode)) || 0,
                body: String((race && race.body) || ""),
                error: race && race.error ? String(race.error) : "",
            };
        } catch (e) {
            return { status: 0, body: "", error: String((e && e.message) || e) };
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** GET + JSON.parse with retries. Returns null when every attempt failed. */
    async function jget(url, headers, ms, tries) {
        var n = tries || 3;
        for (var i = 0; i < n; i++) {
            var h = hdr(headers);
            if (!h.Accept) h.Accept = "application/json";
            var r = await req(url, h, ms || 20000);
            if (r.status === 200) {
                try { var parsed = JSON.parse(r.body); if (parsed) return parsed; } catch (e) { /* retry */ }
            }
            if (r.status === 404) return null;
            if (i + 1 < n) await new Promise(function (r2) { setTimeout(r2, 1500 * (i + 1)); });
        }
        return null;
    }

    async function tmdbGet(path) {
        var sep = path.indexOf("?") < 0 ? "?" : "&";
        var url = TMDB + path + sep + "language=en-US";
        var h = { Authorization: "Bearer " + TMDB_TOKEN, Accept: "application/json" };
        // A dashboard fans out ~7 calls at once and TMDB answers 429; back off and retry
        // instead of dropping a row (or failing getHome outright).
        for (var attempt = 0; attempt < 3; attempt++) {
            var out = await jget(url, h, 20000, 2);
            if (out) return out;
            await new Promise(function (r) { setTimeout(r, 350 * (attempt + 1)); });
        }
        return null;
    }

    function poster(path, size) {
        if (!path) return "";
        var sz = size || "w500";
        // Ensure path starts with /
        var p = String(path);
        if (p.charAt(0) !== "/") p = "/" + p;
        return IMG + sz + p;
    }
    function posterFallback(r, size) {
        if (r && r.poster_path) return poster(r.poster_path, size || "w500");
        if (r && r.backdrop_path) return poster(r.backdrop_path, size || "w780");
        if (r && r.profile_path) return poster(r.profile_path, size || "w500");
        if (r && r.still_path) return poster(r.still_path, size || "w300");
        return "";
    }
    function yearOf(d) { var m = /^(\d{4})/.exec(String(d || "")); return m ? parseInt(m[1], 10) : undefined; }

    /** Decode "enc:<base64url>" into a real URL. Tries primary key then fallback keys */
    var PLAYER_KEYS = [
        PLAYER_KEY,
        "j7wYkYhVgQn5x2L6k2M8hVQfD4zN3bP1aR7uT0cXyE6dZX4sWAd87JKMN8HHGG654GVCFRLMNBOPUY7LK",
        "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4y5z6",
        "321movies-default-key-2024"
    ];
    function tryDecodeWithKey(raw, key) {
        try {
            var out = "";
            for (var i = 8; i < raw.length; i++) {
                var salt = raw.charCodeAt((i - 8) % 8);
                out += String.fromCharCode(raw.charCodeAt(i) ^ key.charCodeAt((i - 8 + salt) % key.length));
            }
            return /^https?:\/\//i.test(out) ? out : "";
        } catch (e) { return ""; }
    }
    function decodeFile(file) {
        if (typeof file !== "string" || !file) return "";
        if (file.slice(0, 4) !== "enc:") return file;
        try {
            var b64 = file.slice(4).replace(/-/g, "+").replace(/_/g, "/");
            while (b64.length % 4) b64 += "=";
            var raw = atob(b64);
            if (raw.length < 9) return "";
            for (var ki = 0; ki < PLAYER_KEYS.length; ki++) {
                var decoded = tryDecodeWithKey(raw, PLAYER_KEYS[ki]);
                if (decoded) return decoded;
            }
            return "";
        } catch (e) {
            return "";
        }
    }

    /** /movie/550 , /tv/1399 , /tv/1399/1/5  ->  {type,id,season,episode} */
    function reference(url) {
        var s = String(url || "");
        var m = /\/(movie|tv|series)\/(\d+)(?:\/(?:season\/)?(\d+))?(?:\/(?:episode\/)?(\d+))?/i.exec(s);
        if (!m) return null;
        var type = /^series$/i.test(m[1]) ? "tv" : m[1].toLowerCase();
        return { type: type, id: m[2], season: m[3] ? parseInt(m[3], 10) : null, episode: m[4] ? parseInt(m[4], 10) : null };
    }

    function qualityOf(label) {
        var l = String(label || "");
        if (/4k|2160/i.test(l)) return "4K" + (/hdr/i.test(l) ? " HDR" : "");
        var m = /(720|1080|480|360)0?p?/i.exec(l);
        if (m) return m[1] + "p";
        return /auto/i.test(l) ? "Auto" : "";
    }
    function familyOf(provider) {
        return String(provider || "other").replace(/^sourcepack-/, "");
    }

    function toItem(r, forced) {
        if (!r || !r.id) return null;
        var type = forced || (r.media_type === "tv" || r.first_air_date ? "series" : "movie");
        if (type === "tv") type = "series";
        var title = r.title || r.name || r.original_title || r.original_name || "Untitled";
        var id = String(r.id);
        var pUrl = posterFallback(r, "w500");
        var bUrl = poster(r.backdrop_path || r.poster_path, "w1280");
        // Ensure we always have at least one image
        if (!pUrl && bUrl) pUrl = bUrl;
        return new MultimediaItem({
            title: title,
            url: site() + "/" + (type === "series" ? "tv" : "movie") + "/" + id,
            posterUrl: pUrl,
            bannerUrl: bUrl,
            type: type,
            year: yearOf(type === "series" ? r.first_air_date : r.release_date),
            score: typeof r.vote_average === "number" ? Math.round(r.vote_average * 10) / 10 : undefined,
            description: r.overview || "",
            isAdult: !!r.adult,
            syncData: { tmdb: id },
        });
    }

    // ---------------------------------------------------------------- getHome
    var ROWS = [
        ["Trending", "/trending/movie/day", "movie"],
        ["Popular Movies", "/movie/popular", "movie"],
        ["Popular Series", "/tv/popular", "series"],
        ["Trending Series", "/trending/tv/week", "series"],
        ["Top Rated Movies", "/movie/top_rated", "movie"],
        ["Airing Today", "/tv/airing_today", "series"],
        ["Upcoming", "/movie/upcoming", "movie"],
    ];

    async function getHome(cb) {
        try {
            var lists = await Promise.all(ROWS.map(function (r) { return tmdbGet(r[1]); }));
            var data = {};
            for (var i = 0; i < ROWS.length; i++) {
                var res = lists[i] && lists[i].results;
                if (!res || !res.length) continue;
                var items = [];
                for (var j = 0; j < res.length; j++) {
                    if (res[j] && res[j].adult) continue;
                    var it = toItem(res[j], ROWS[i][2]);
                    if (it) items.push(it);
                }
                if (items.length) data[ROWS[i][0]] = items;
            }
            if (!Object.keys(data).length) {
                return fail(cb, "UPSTREAM_ERROR", "TMDB returned nothing - check network access to api.themoviedb.org or a rotated public token.");
            }
            cb({ success: true, data: data });
        } catch (e) {
            fail(cb, "UNKNOWN", (e && e.stack) || e);
        }
    }

    // ----------------------------------------------------------------- search
    async function search(query, cb) {
        try {
            var q = encodeURIComponent(String(query || "").trim());
            if (!q) return cb({ success: true, data: [] });
            var res = await tmdbGet("/search/multi?query=" + q + "&include_adult=false&page=1");
            if (!res || !res.results) {
                res = await tmdbGet("/search/movie?query=" + q + "&include_adult=false&page=1");
            }
            var out = [];
            var rows = (res && res.results) || [];
            for (var i = 0; i < rows.length; i++) {
                var r = rows[i];
                if (!r || r.media_type === "person" || r.adult) continue;
                var it = toItem(r);
                if (it) out.push(it);
            }
            cb({ success: true, data: out });
        } catch (e) {
            fail(cb, "UNKNOWN", (e && e.stack) || e);
        }
    }

    // ------------------------------------------------------------------- load
    async function load(url, cb) {
        var ref = reference(url);
        if (!ref) return fail(cb, "BAD_URL", "Unrecognised 321movies URL: " + url);
        try {
            var path = ref.type === "tv"
                ? "/tv/" + ref.id + "?append_to_response=credits,videos,seasons,content_ratings"
                : "/movie/" + ref.id + "?append_to_response=credits,videos,content_ratings";
            var d = await tmdbGet(path);
            if (!d || !d.id) return fail(cb, "NOT_FOUND", "TMDB has no entry for " + path);

            var title = d.title || d.name || "Untitled";
            var item = toItem(d, ref.type === "tv" ? "series" : "movie");
            item.description = d.overview || item.description;
            item.url = site() + "/" + (ref.type === "tv" ? "tv" : "movie") + "/" + d.id;
            item.tags = (d.genres || []).map(function (g) { return g.name; });
            if (d.runtime) item.duration = d.runtime;
            if (d.status) item.status = /released|ended/i.test(d.status) ? "completed" : "ongoing";
            var rating = ((d.content_ratings && (d.content_ratings.results || d.content_ratings.us || [])) || [])
                .map(function (x) { return x.rating; }).filter(Boolean);
            if (rating.length) item.contentRating = rating[0];
            item.cast = (d.credits && d.credits.cast ? d.credits.cast.slice(0, 12) : []).map(function (c) {
                return new Actor({ name: c.name, role: c.character, image: poster(c.profile_path, "w185") });
            });
            item.trailers = ((d.videos && d.videos.results) || [])
                .filter(function (v) { return v.site === "YouTube" && v.type === "Trailer"; }).slice(0, 3)
                .map(function (v) { return new Trailer({ url: "https://www.youtube.com/watch?v=" + v.key }); });

            var episodes = [];
            if (ref.type === "tv") {
                var wantSeason = ref.season;
                var seasons = (d.seasons || []).filter(function (s) {
                    return s.season_number > 0 && (wantSeason ? s.season_number === wantSeason : true);
                }).slice(0, 40);
                var eps = await Promise.all(seasons.map(function (s) {
                    return tmdbGet("/tv/" + d.id + "/season/" + s.season_number);
                }));
                for (var si = 0; si < seasons.length; si++) {
                    var sd = eps[si];
                    if (!sd || !sd.episodes) continue;
                    for (var ei = 0; ei < sd.episodes.length; ei++) {
                        var e = sd.episodes[ei];
                        episodes.push(new Episode({
                            name: e.name || ("Episode " + e.episode_number),
                            url: site() + "/tv/" + d.id + "/" + sd.season_number + "/" + e.episode_number,
                            season: sd.season_number,
                            episode: e.episode_number,
                            description: e.overview || "",
                            posterUrl: poster(e.still_path || e.poster_path || d.poster_path, "w300") || posterFallback(d, "w500"),
                            runtime: e.runtime,
                            airDate: e.air_date,
                            rating: typeof e.vote_average === "number" ? e.vote_average : undefined,
                        }));
                    }
                }
            } else {
                // One playable entry for a movie, like the reference plugins do.
                episodes = [new Episode({ name: title, url: item.url, season: 1, episode: 1, posterUrl: item.posterUrl })];
            }
            item.episodes = episodes;
            cb({ success: true, data: item });
        } catch (err) {
            fail(cb, "UNKNOWN", (err && err.stack) || err);
        }
    }

    // ----------------------------------------------------------- loadStreams
    /**
     * Checks one decoded source with the same headers the player will send.
     * ok      -> answered with an HLS playlist / media bytes
     * dead    -> definitive failure (404/410/451/5xx, DNS error, HTML error page)
     * unknown -> 401/403/429/timeout: often a datacenter/IP block that works on a phone
     */
    var __probeReply = { worker: 0, total: 0 };   // what the proxy answered during the last loadStreams
    async function probe(streamUrl, headers, ms) {
        var r = await req(streamUrl, Object.assign({}, headers, { Accept: "*/*", Range: "bytes=0-2047" }), ms || 9000);
        __probeReply.total++;
        // the site's proxy says "forbidden" (9 bytes) or "fail"; the raw CDN behind it answers
        // Cloudflare's "Sorry, you have been blocked" page. Both mean: no app client can play it.
        var head403 = String(r.body || "");
        if (r.status === 403 && (/^forbidden\s*$/i.test(head403.trim()) || /^fail\b/i.test(head403.trim()) || /Sorry, you have been blocked|You are unable to access|Attention Required/i.test(head403.slice(0, 4000)))) __probeReply.worker++;
        if (r.status === 200 || r.status === 206) {
            var head = String(r.body || "").replace(/^\uFEFF/, "").replace(/^\s+/, "");
            if (/^#EXTM3U/.test(head)) return "ok";
            if (/^<(!doctype|html|\?xml(?![\s\S]*<MPD))/i.test(head)) return /<MPD/i.test(head) ? "ok" : "dead";
            return head.length ? "ok" : "unknown";
        }
        if (r.status === 401 || r.status === 403 || r.status === 429 || r.status === 0) return r.error && /ENOTFOUND|getaddrinfo|Failed host lookup/i.test(r.error) ? "dead" : "unknown";
        return "dead";
    }

    function langOf(label) {
        var m = /\b(Hindi|English|Tamil|Telugu|Urdu|Malayalam|Bengali|Spanish|French)\b/i.exec(String(label || ""));
        return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() : "";
    }
    function qualityRank(q) {
        if (/4K/.test(q)) return 0;
        var m = /(\d{3,4})p/.exec(q);
        return m ? 3000 - parseInt(m[1], 10) : 2500;
    }

    /**
     * The site's player endpoint aggregates ~10 upstream providers. A title nobody has
     * opened recently takes ~20 s on the first call (longer than the app's 15 s HTTP
     * timeout); the server keeps working and caches the answer, so the retry returns in
     * well under a second. Hence: several short attempts, never one long one.
     */
    async function playerPlaylist(S, q, deadline) {
        var url = S + "/api/player/vixsrc-playlist?" + q;
        var h = { Accept: "application/json", Referer: S + "/", Origin: S };
        deadline = deadline || (Date.now() + 60000);
        for (var i = 0; i < 4; i++) {
            var left = deadline - Date.now() - 6000;                 // keep time for the link checks
            if (left < 4000) break;
            var r = await req(url, hdr(h), Math.min(15000, left));
            if (r.status === 200) {
                try {
                    var j = JSON.parse(r.body);
                    if (j && j.playlist && j.playlist.length) return j;
                } catch (e) { /* retry */ }
            }
            if (r.status === 404) return null;
            if (deadline - Date.now() < 9000) break;
            await new Promise(function (ok) { setTimeout(ok, 2000); });
        }
        return null;
    }

    async function loadStreams(url, cb) {
        var ref = reference(url);
        if (!ref) return fail(cb, "BAD_URL", "Unrecognised 321movies URL: " + url);
        var t0 = Date.now();
        var deadline = t0 + (IN_AIO ? 24000 : 60000);   // All-in-one cuts at 30 s
        try {
            var S = site();
            var q = "type=" + ref.type + "&id=" + ref.id;
            if (ref.type === "tv") q += "&season=" + (ref.season || 1) + "&episode=" + (ref.episode || 1);

            var payload = await playerPlaylist(S, q, deadline);
            if (!payload) return fail(cb, "PLAYER_OFFLINE", "321movies' player returned no sources for this title right now. Try again in a minute.");

            var seen = {}, cands = [], encoded = 0;
            (payload.playlist || []).forEach(function (g) {
                (g.sources || []).forEach(function (src) {
                    if (typeof src.file === "string" && src.file.slice(0, 4) === "enc:") encoded++;
                    var real = decodeFile(src.file);
                    if (!/^https?:\/\//i.test(real) || seen[real]) return;
                    seen[real] = true;
                    var fam = familyOf(src.provider);
                    cands.push({
                        url: real, family: fam, label: String(src.label || ""),
                        rank: PREFERRED.indexOf(fam) < 0 ? 50 : PREFERRED.indexOf(fam),
                    });
                });
            });
            if (!cands.length) {
                return fail(cb, encoded ? "DECODE_FAILED" : "NO_SOURCES", encoded
                    ? "321movies changed its source obfuscation key; the plugin needs an update."
                    : "321movies returned no sources for this title.");
            }

            // The player's CDNs/proxies check the site's Referer/Origin (verified: 403 without, 200 with).
            var headers = { "User-Agent": UA, Referer: S + "/", Origin: S };
            var probeMs = Math.max(4000, Math.min(9000, deadline - Date.now() - 1500));
            __probeReply = { worker: 0, total: 0 };
            var verdicts = await Promise.all(cands.map(function (c) { return probe(c.url, headers, probeMs); }));

            var ok = [], unknown = [];
            cands.forEach(function (c, i) {
                if (verdicts[i] === "ok") ok.push(c);
                else if (verdicts[i] === "unknown") unknown.push(c);
            });
            var order = function (a, b) {
                return (langOf(b.label) === "Hindi") - (langOf(a.label) === "Hindi") ||
                    qualityRank(qualityOf(a.label)) - qualityRank(qualityOf(b.label)) || a.rank - b.rank;
            };
            ok.sort(order); unknown.sort(order);

            var streams = [], names = {};
            function add(c, unverified) {
                if (streams.length >= MAX_STREAMS) return;
                var fam = c.family.charAt(0).toUpperCase() + c.family.slice(1);
                var label = c.label.replace(/\bauto\b/ig, "").replace(/\s*\|\s*/g, " · ").replace(/\s+/g, " ").trim() || fam;
                var name = label + (unverified ? " (may not play)" : "");
                var n = names[name] = (names[name] || 0) + 1;
                if (n > 1) name += " #" + n;
                streams.push(new StreamResult({ url: c.url, source: name, headers: headers }));
            }
            // A source that only answers 403 through the site's own proxy is dead for every app
            // client - listing it as "(may not play)" only wastes the user's taps.
            // no playable source, and at least as many 403-walls as live probes -> nothing is playable
            var liveProbes = verdicts.filter(function (v) { return v !== "dead"; }).length;
            var all403 = !ok.length && __probeReply.worker > 0 && __probeReply.worker >= liveProbes;
            ok.forEach(function (c) { add(c, false); });
            if (!all403) unknown.slice(0, Math.max(0, 6 - ok.length)).forEach(function (c) { add(c, true); });

            if (!streams.length) {
                // Dec 2026: every source is proxied through the site's own Cloudflare worker
                // (muddy-grass-*.piracya.workers.dev), which now answers "forbidden" to every
                // client - the raw CDN behind it answers the WAF "Sorry, you have been blocked".
                var walled = __probeReply.worker;
                if (all403 || (walled && walled === __probeReply.total)) return fail(cb, "PLAYER_OFFLINE",
                    "321movies' source proxy (its Cloudflare worker) refuses every app client right now, so none of the " + cands.length +
                    " sources can be opened by any plugin. Use the 321movies website for this title.");
                return fail(cb, "NO_STREAMS", "All " + cands.length + " sources for this title are offline right now.");
            }
            cb({ success: true, data: streams });
        } catch (err) {
            fail(cb, "EXTRACTION_FAILED", String((err && err.message) || err));
        }
    }

    globalThis.getHome = getHome;
    globalThis.search = search;
    globalThis.load = load;
    globalThis.loadStreams = loadStreams;
    __ngWrapExports();
})(typeof http_get !== 'undefined' ? http_get : undefined, typeof http_post !== 'undefined' ? http_post : undefined);

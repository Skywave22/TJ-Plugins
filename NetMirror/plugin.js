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


    // ═══════════════════════════════════════════════════════════
    //  NetMirror (netmirror.center) — SkyStream plugin
    //
    //  Netflix-style catalog (Bollywood/Hollywood/Anime/dramas,
    //  heavily Hindi). React shell over two APIs:
    //
    //    catalog : https://api2.imdb3.shop/api
    //      - /tranding/list?id=<row>&page=0        (curated rows)
    //      - /movies/list/filter?page=0&sort_by=date&dubbing=Hindi
    //      - /movie/<tmdbId> | /tv/<tmdbId>        (detail; needs
    //        header "Content-Type: application/json" or rows come
    //        back EMPTY — the app sends it on every GET)
    //
    //    search : https://api2.imdb4.shop/api/search2/<query>?page=0
    //      (query is a PATH segment, spaces -> "+")
    //
    //  Playback is HMAC-signed: sig = HMAC_SHA256("net###@@sss",
    //  "<tmdbId>:<unixSeconds>") (key extracted from their bundle).
    //  Two player flows, both returning DIRECT file links:
    //
    //    movie w/ embed_json -> <name>.php?url=<enc>&...&nid=<tmdbId>
    //      -> page holds pub-*.r2.dev/<hash>?token=<epoch> direct file
    //    tv / fallback       -> watchbox.php?id=<subjectid>&se=&ep=
    //      &dp=<dp>&na=<b64(title)> -> page holds artplayer quality
    //      list (360P..1080P) with signed bcdnxw.hakunaymatata.com MP4s
    //
    //  Links are minted per-request (sign/t expire in minutes), so
    //  everything resolves at Play time. Verified live 2026-09:
    //  Mirzapur movie (3.97GB R2, 206 ranged) + Reacher S1E1.
    // ═══════════════════════════════════════════════════════════

    const API = "https://api2.imdb3.shop/api";
    const SEARCH = "https://api2.imdb4.shop/api/search2";
    const PLAY = "https://bet.watch22.shop/play";
    // Dynamic base URL: the app injects the domain the user picked in the
    // plugin's settings gear (mirrors), so never hardcode the primary host.
    const SITE = (typeof manifest !== "undefined" && manifest.baseUrl)
        ? String(manifest.baseUrl).replace(/\/+$/, "")
        : "https://netmirror.fast";
    const KEY = "net###@@sss";

    const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

    // Plain headers only: spoofed X-Forwarded-For / CF-Connecting-IP / True-Client-IP
    // don't change the caller's location, and Cloudflare answers them with HTTP 403.

    const JSON_HDR = { "Content-Type": "application/json" };


    // ────────────────── sha256 + hmac (pure JS) ──────────────────

    function sha256Bytes(msgBytes) {
        const K = new Uint32Array([
            0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
            0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
            0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
            0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
            0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
            0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
            0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
            0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
        ]);
        const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
        const len = msgBytes.length;
        const padded = new Uint8Array((((len + 8) >> 6) + 1) << 6);
        padded.set(msgBytes);
        padded[len] = 0x80;
        const dv = new DataView(padded.buffer);
        dv.setUint32(padded.length - 8, Math.floor(len / 0x20000000));
        dv.setUint32(padded.length - 4, (len << 3) >>> 0);
        const w = new Uint32Array(64);
        for (let i = 0; i < padded.length; i += 64) {
            for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4);
            for (let t = 16; t < 64; t++) {
                const s0 = ((w[t-15] >>> 7) | (w[t-15] << 25)) ^ ((w[t-15] >>> 18) | (w[t-15] << 14)) ^ (w[t-15] >>> 3);
                const s1 = ((w[t-2] >>> 17) | (w[t-2] << 15)) ^ ((w[t-2] >>> 19) | (w[t-2] << 13)) ^ (w[t-2] >>> 10);
                w[t] = (w[t-16] + s0 + w[t-7] + s1) >>> 0;
            }
            let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
            for (let t = 0; t < 64; t++) {
                const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
                const ch = (e & f) ^ (~e & g);
                const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
                const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
                const mj = (a & b) ^ (a & c) ^ (b & c);
                const t2 = (S0 + mj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
            H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
        }
        const out = new Uint8Array(32);
        const odv = new DataView(out.buffer);
        for (let i = 0; i < 8; i++) odv.setUint32(i * 4, H[i]);
        return out;
    }

    function utf8Bytes(str) {
        const raw = unescape(encodeURIComponent(str));
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 255;
        return out;
    }

    function hmacSha256Hex(keyStr, msgStr) {
        let key = utf8Bytes(keyStr);
        if (key.length > 64) key = sha256Bytes(key);
        const ip = new Uint8Array(64), op = new Uint8Array(64);
        for (let i = 0; i < 64; i++) {
            const k = i < key.length ? key[i] : 0;
            ip[i] = k ^ 0x36; op[i] = k ^ 0x5c;
        }
        const msg = utf8Bytes(msgStr);
        const inner = new Uint8Array(64 + msg.length);
        inner.set(ip); inner.set(msg, 64);
        const ih = sha256Bytes(inner);
        const outer = new Uint8Array(96);
        outer.set(op); outer.set(ih, 64);
        const digest = sha256Bytes(outer);
        let s = "";
        for (let i = 0; i < digest.length; i++) s += (digest[i] < 16 ? "0" : "") + digest[i].toString(16);
        return s;
    }

    // ─────────────────────────── helpers ───────────────────────────

    function mkItem(obj)    { try { return new MultimediaItem(obj); } catch (_) { return obj; } }
    function mkEpisode(obj) { try { return new Episode(obj); } catch (_) { return obj; } }
    function mkStream(obj)  { try { return new StreamResult(obj); } catch (_) { return obj; } }

    function withTimeout(promise, ms) {
        return Promise.race([
            Promise.resolve(promise),
            new Promise(function (_, rej) { setTimeout(function () { rej(new Error("timeout")); }, ms); })
        ]);
    }

    async function apiGet(path) {
        const r = await withTimeout(http_get(path.indexOf("http") === 0 ? path : API + path, Object.assign({ "User-Agent": UA }, JSON_HDR)), 25000);
        try { return JSON.parse((r && r.body) || "{}"); } catch (e) { return {}; }
    }

    function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

    // detail cache: load() stores what it fetched, loadStreams reuses it
    // (one less round-trip at play time + survives transient API flaps)
    const detailCache = {};

    // Detail fetch with retry + cross-type fallback: the site's own data is
    // inconsistent (movies listed under /tv and vice versa), so we try both
    // routes and remember the result per tmdbId.
    async function getDetail(mt, id) {
        if (detailCache[id]) return detailCache[id];
        const paths = ["/" + mt + "/" + id, "/" + (mt === "tv" ? "movie" : "tv") + "/" + id];
        for (let attempt = 0; attempt < 2; attempt++) {
            for (let pi = 0; pi < paths.length; pi++) {
                try {
                    const j = await apiGet(paths[pi] + (paths[pi].indexOf("?") >= 0 ? "&" : "?") + "_=" + Date.now());
                    const it = j && j.results && j.results[0];
                    if (it && it.title) { detailCache[id] = it; return it; }
                } catch (e) {}
            }
            if (attempt === 0) await sleep(600);
        }
        return detailCache[id] || null;
    }

    function toItem(r) {
        if (!r || !r.id || !r.title) return null;
        const mt = r.media_type === "movie" || r.media_type === "tv"
            ? r.media_type
            : (/\sS\d/i.test(String(r.title)) ? "tv" : "movie");
        return mkItem({
            title: String(r.title).trim(),
            url: JSON.stringify({ mt: mt, id: String(r.id) }),
            posterUrl: r.backdrop_path || "",
            bannerUrl: r.backdrop_path || "",
            type: mt,
            year: parseInt(String(r.release_date || "").slice(0, 4), 10) || null,
            score: r.vote_average ? parseFloat(r.vote_average) : null
        });
    }

    // ─────────────────────────── home ──────────────────────────────

    async function getHome(cb) {
        try {
            const rows = [
                { qs: "/tranding/list?id=11&page=0",  name: "Trending Now" },
                { qs: "/movies/list/filter?page=0&sort_by=date&dubbing=Hindi", name: "Hindi Movies" },
                { qs: "/tranding/list?id=12&page=0",  name: "Trending in Cinema" },
                { qs: "/tranding/list?id=13&page=0",  name: "Hollywood" },
                { qs: "/tranding/list?id=30&page=0",  name: "Anime" },
                { qs: "/tranding/list?id=37&page=0",  name: "Reality TV" },
                { qs: "/tranding/list?id=5&page=0",   name: "Love Week Special" }
            ];
            const settled = await Promise.all(rows.map(function (row) {
                return apiGet(row.qs).catch(function () { return {}; });
            }));
            const home = {};
            for (let i = 0; i < rows.length; i++) {
                const results = (settled[i] && settled[i].results) || [];
                const items = results.map(toItem).filter(function (x) { return !!x; });
                if (items.length) home[rows[i].name] = items;
            }
            if (!Object.keys(home).length) {
                return cb({ success: false, errorCode: "API_ERROR", message: "NetMirror catalog unavailable" });
            }
            cb({ success: true, data: home });
        } catch (e) {
            cb({ success: false, errorCode: "HOME_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────────── search ────────────────────────────

    async function search(query, cb) {
        try {
            if (!query || !String(query).trim()) return cb({ success: true, data: [] });
            const q = encodeURIComponent(String(query).trim()).replace(/%20/g, "+").replace(/%2F/g, "--slash--");
            const r = await withTimeout(http_get(SEARCH + "/" + q + "?page=0", Object.assign({ "User-Agent": UA }, JSON_HDR)), 25000);
            let j = {};
            try { j = JSON.parse((r && r.body) || "{}"); } catch (e) {}
            const results = (j && j.results) || [];
            cb({ success: true, data: results.map(toItem).filter(function (x) { return !!x; }) });
        } catch (e) {
            cb({ success: false, errorCode: "SEARCH_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────── detail + episodes ─────────────────────

    async function load(url, cb) {
        try {
            let p;
            try { p = JSON.parse(url); } catch (e) { p = null; }
            if (!p || !p.id || !p.mt) return cb({ success: false, errorCode: "BAD_URL", message: "Unrecognized NetMirror url" });

            const it = await getDetail(p.mt, p.id);
            const title = (it && it.title ? String(it.title) : String(p.t || "")).trim() || "Title";
            const poster = (it && it.backdrop_path) || "";
            const episodes = [];

            if (p.mt === "movie") {
                // No API dependency for the button: the episode payload carries
                // everything loadStreams needs (it re-fetches detail itself).
                episodes.push(mkEpisode({
                    name: "Full Movie",
                    url: JSON.stringify({ mt: "movie", id: String(p.id), t: title }),
                    season: 1,
                    episode: 1,
                    posterUrl: poster,
                    description: it ? (it.dis || "").slice(0, 300) : ""
                }));
            } else {
                const seasons = (it && it.season) || [];
                for (let si = 0; si < seasons.length; si++) {
                    const s = parseInt(seasons[si].se, 10) || (si + 1);
                    const total = parseInt(seasons[si].ep, 10) || 0;
                    for (let e = 1; e <= total; e++) {
                        episodes.push(mkEpisode({
                            name: "S" + s + " E" + (e < 10 ? "0" + e : e),
                            url: JSON.stringify({ mt: "tv", id: String(p.id), s: s, e: e, t: title }),
                            season: s,
                            episode: e,
                            posterUrl: poster,
                            description: title + " — Season " + s + ", Episode " + e
                        }));
                    }
                }
                // API unreachable right now: still light up the Play button
                // with a first-episode entry (loadStreams retries at play time).
                if (!episodes.length) {
                    episodes.push(mkEpisode({
                        name: "S1 E01",
                        url: JSON.stringify({ mt: "tv", id: String(p.id), s: 1, e: 1, t: title }),
                        season: 1,
                        episode: 1,
                        posterUrl: poster,
                        description: title
                    }));
                }
            }

            cb({
                success: true,
                data: mkItem({
                    title: title,
                    url: url,
                    posterUrl: poster,
                    bannerUrl: poster,
                    type: p.mt === "tv" ? "tv" : "movie",
                    year: it ? (parseInt(String(it.release_date || "").slice(0, 4), 10) || null) : null,
                    description: it ? (it.dis || "").slice(0, 700) : "",
                    score: it && it.vote_average ? parseFloat(it.vote_average) : null,
                    duration: it && it.duration ? parseInt(it.duration, 10) : null,
                    tags: it ? String(it.genre || "").split(",").map(function (g) { return g.trim(); }).filter(function (g) { return g; }).slice(0, 4) : [],
                    episodes: episodes
                })
            });
        } catch (e) {
            cb({ success: false, errorCode: "DETAIL_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────────── streams ───────────────────────────

    // The MovieBox file CDN (*.hakunaymatata.com) only serves requests with a
    // whitelisted Referer (anything else gets 429) - NetMirror's own browser
    // extension does exactly this: Referer: https://movieboxonline.net/ for
    // every hakunaymatata URL. Cloud/datacenter IPs get 426 regardless.
    function streamHeaders(u) {
        // 429 = Referer not on the CDN's list (no Referer, the play page's own origin, www.movieboxonline.net, ...);
        // 426 "Forbidden" = Referer accepted but the caller's network refused (cloud/datacenter IPs).
        // https://movieboxonline.net/ (exact origin) is accepted - same as NetMirror's own browser extension.
        if (/hakunaymatata\.com|aoneroom\.com/i.test(u)) return { "User-Agent": UA, "Referer": "https://movieboxonline.net/" };
        return { "User-Agent": UA };
    }

    function pushStream(list, seen, label, u, subs) {
        if (!u || seen[u]) return;
        seen[u] = 1;
        if (list.length >= 8) return;
        const o = { url: u, source: label, headers: streamHeaders(u) };
        if (subs && subs.length) o.subtitles = subs;
        list.push(mkStream(o));
    }

    // pull direct links out of a player page
    function parsePlayerPage(html) {
        const out = [];
        const seen = {};
        // labeled qualities: html:'480P', url:'https://...'
        // [^{}] keeps label and url inside the same { … } entry (the menu header
        // "html:'1080p', selector:[{ html:'360P', url:… }]" must not pair up).
        const qr = /html\s*:\s*['"]([^'"]{2,12})['"][^{}]{0,120}?url\s*:\s*['"](https?:\/\/[^'"]+)['"]/g;
        let m;
        while ((m = qr.exec(html))) {
            const label = m[1];
            const u = m[2];
            if (/^custom_|notfound/.test(label + u)) continue;
            if (!/\.(mp4|mkv|m3u8)(\?|$)/i.test(u) && !/r2\.dev|token=\d/.test(u)) continue;
            if (!seen[u]) { seen[u] = 1; out.push({ label: label, url: u }); }
        }
        if (!out.length) {
            // fallback: any direct file / r2 token link
            const fr = /['"](https?:\/\/[^'"]+?\.r2\.dev\/[^'"]+?token=\d+|https?:\/\/[^'"]+?\.(?:mp4|mkv)(?:\?[^'"]*)?)['"]/g;
            while ((m = fr.exec(html))) {
                const u = m[1];
                if (/hakunaymatata\.com\/bt\/|custom_/.test(u)) continue;
                if (seen[u]) continue;
                seen[u] = 1;
                out.push({ label: "Stream", url: u });
            }
        }
        out.subs = parseSubtitles(html);
        return out;
    }

    // Artplayer subtitle selector: { html: 'English', url: ('https://cacdn…srt?…') }
    const SUB_LANGS = { english: "en", hindi: "hi", arabic: "ar", french: "fr", spanish: "es", indonesian: "id",
        portuguese: "pt", russian: "ru", turkish: "tr", urdu: "ur", tamil: "ta", telugu: "te", bengali: "bn",
        malay: "ms", chinese: "zh", korean: "ko", japanese: "ja", german: "de", italian: "it", thai: "th", vietnamese: "vi" };
    function parseSubtitles(html) {
        const subs = [], seen = {};
        const re = /html\s*:\s*['"]([^'"]{2,30})['"]\s*,\s*url\s*:\s*\(?\s*['"](https?:\/\/[^'"]+?\.(?:srt|vtt)(?:\?[^'"]*)?)['"]/g;
        let m;
        while ((m = re.exec(html))) {
            if (seen[m[2]]) continue;
            seen[m[2]] = 1;
            const label = m[1].trim();
            subs.push({ url: m[2], label: label, lang: SUB_LANGS[label.toLowerCase().split(/[\s(]/)[0]] || label.slice(0, 2).toLowerCase() });
        }
        return subs;
    }

    // All play-page mirrors (the app's "Server 1..6"): same backends, try
    // in order until one yields streams — pure failover for dead/geo'd hosts.
    const MIRRORS = [
        { host: PLAY,                              php: null },            // bet.watch22.shop/play
        { host: "https://play3.watch21.shop/play", php: null },
        { host: "https://dv.watch22.shop/play",    php: "watchbox2.php" }, // alt script name
        { host: "https://limit.watch22.shop/play", php: null },
        { host: "https://bet.watch21.shop/play",   php: null },
        { host: "https://spedostream2.shop/play",  php: null }
    ];

    async function fetchPlayerPage(playUrl) {
        for (let i = 0; i < MIRRORS.length; i++) {
            const m = MIRRORS[i];
            let u = playUrl.replace(PLAY, m.host);
            if (m.php) u = u.replace(/\/[a-z0-9]+\.php\?/i, "/" + m.php + "?");
            try {
                const r = await withTimeout(http_get(u, {
                    "User-Agent": UA,
                    "Referer": SITE + "/"
                }), 10000);
                const html = (r && r.body) || "";
                if (html.length > 2000 && !/Not Found\. or Unauthorised/i.test(html.slice(0, 400))) {
                    const parsed = parsePlayerPage(html);
                    if (parsed.length) return parsed;
                }
            } catch (e) {}
        }
        return [];
    }

    // ── stream verification (TJ-Plugins shared helper) ─────────────────────────
    // Each candidate is requested once, with the exact headers the player will send.
    //   ok      -> HLS playlist / DASH manifest / media bytes  -> listed first
    //   unknown -> 401/403/426/429/timeout (often an IP/region block that works on a phone)
    //              -> kept after the verified ones, labelled "(may not play)"
    //   dead    -> 404/410/451/5xx, DNS failure, HTML error page -> dropped
    function __tjDeadline(promise, ms) {
        return new Promise(function (resolve) {
            const t = setTimeout(function () { resolve(null); }, ms);
            Promise.resolve(promise).then(function (v) { clearTimeout(t); resolve(v); }, function () { clearTimeout(t); resolve(null); });
        });
    }
    async function __tjProbe(s) {
        const u = String((s && s.url) || "");
        if (!/^https?:\/\//i.test(u)) return "ok"; // magnet:, magic_m3u8:, MAGIC_PROXY… resolved by the app
        const h = Object.assign({}, s.headers || {}, { "Range": "bytes=0-2047" });
        const r = await __tjDeadline(http_get(u, h), 9000);
        if (!r) return "unknown";
        const st = Number(r.status || r.statusCode || 0);
        const body = String(r.body || "").replace(/^\uFEFF/, "").replace(/^\s+/, "").slice(0, 600);
        if (st === 200 || st === 206) {
            if (/^#EXTM3U/.test(body) || /<MPD[\s>]/i.test(body)) return "ok";
            if (/^<(!doctype|html|head|body)/i.test(body)) return "dead";
            if (/^PK\u0003\u0004|^Rar!\u001a|^7z\u00bc\u00af/.test(body)) return "dead"; // ZIP/RAR/7z archive, not a video
            return "ok";
        }
        if (st === 0) {
            const err = String(r.error || "");
            // The app refuses bodies over 8 MB (it hangs up on the Content-Length):
            // a server that ignores Range and sends a huge body is serving the file.
            if (/too ?large|exceed/i.test(err)) return "ok";
            return /host lookup|ENOTFOUND|getaddrinfo|No address/i.test(err) ? "dead" : "unknown";
        }
        if (st === 401 || st === 403 || st === 426 || st === 429) return "unknown";
        return "dead";
    }
    async function verifyStreams(list, maxUnverified) {
        const verdicts = await Promise.all(list.map(__tjProbe));
        const ok = [], unknown = [];
        list.forEach(function (s, i) {
            if (verdicts[i] === "ok") ok.push(s);
            else if (verdicts[i] === "unknown") unknown.push(s);
        });
        const keep = unknown.slice(0, Math.max(0, (maxUnverified == null ? 4 : maxUnverified) - Math.min(ok.length, 2)));
        keep.forEach(function (s) { s.source = String(s.source || "Stream") + " (may not play)"; });
        const out = ok.concat(keep), count = {}, idx = {};
        out.forEach(function (s) { const k = String(s.source || "Stream"); count[k] = (count[k] || 0) + 1; });
        out.forEach(function (s) {
            const k = String(s.source || "Stream");
            if (count[k] > 1) { idx[k] = (idx[k] || 0) + 1; s.source = k + " #" + idx[k]; }
        });
        return out;
    }

    async function loadStreams(url, cb) {
        try {
            let p;
            try { p = JSON.parse(url); } catch (e) { p = null; }
            if (!p || !p.id || !p.mt) return cb({ success: false, errorCode: "BAD_URL", message: "Unrecognized episode url" });

            const it = await getDetail(p.mt, p.id);
            if (!it) return cb({ success: false, errorCode: "NO_STREAMS", message: "NetMirror source is not responding right now — please try again in a moment." });

            const title = String(it.title || "").trim();
            const ts = Math.floor(Date.now() / 1000);
            const sig = hmacSha256Hex(KEY, p.id + ":" + ts);
            const auth = "&ts=" + ts + "&sig=" + sig + "&nid=" + p.id + "&exten=1&tv=&token=";
            const s = parseInt(p.s, 10) || 0;
            const e = parseInt(p.e, 10) || 0;

            const streams = [];
            const seen = {};

            // flow 1: embed_json servers (named player pages, mostly movies)
            let servers = it.embed_json || [];
            if (typeof servers === "string") {
                try { servers = JSON.parse(servers); } catch (e) { servers = []; }
            }
            let be = null;
            for (let i = 0; i < servers.length; i++) {
                if (Number(servers[i].se) === s && Number(servers[i].ep) === e) { be = servers[i]; break; }
            }
            if (!be && servers.length === 1) be = servers[0];

            // flow 2: watchbox quality-list page — works for TV AND movies
            // (several movies have empty/broken embed_json; watchbox still
            // serves their 480P/1080P files)
            let wbUrl = null;
            if (it.subjectid && it.dp) {
                const na = encodeURIComponent(btoa(unescape(encodeURIComponent(title))));
                wbUrl = PLAY + "/watchbox.php?id=" + it.subjectid + "&se=" + s + "&ep=" + e +
                    "&dp=" + it.dp + "&na=" + na + auth;
            }

            let flow1 = [];
            if (be) {
                const playUrl = PLAY + "/" + be.name + ".php?url=" + encodeURIComponent(be.url) +
                    "&size=" + encodeURIComponent(be.size || "") + "&se=" + (be.se || 0) + "&ep=" + (be.ep || 0) +
                    "&name=" + encodeURIComponent(be.name) + auth;
                flow1 = fetchPlayerPage(playUrl).catch(function () { return []; });
            }
            let flow2 = wbUrl ? fetchPlayerPage(wbUrl).catch(function () { return []; }) : Promise.resolve([]);
            const both = await Promise.all([flow1, flow2]);

            function qRank(label) {
                const m = String(label).match(/(\d{3,4})\s*p/i);
                return m ? parseInt(m[1], 10) : 0;
            }
            function normLabel(label) {
                const m = String(label).match(/(\d{3,4})\s*p/i);
                return m ? m[1] + "p" : String(label);
            }
            both[0].sort(function (a, b) { return qRank(b.label) - qRank(a.label); });
            both[1].sort(function (a, b) { return qRank(b.label) - qRank(a.label); });
            // Cap entries per flow: their file CDN (bcdnxw.hakunaymatata.com)
            // rate-limits PER IP — fewer listed links = fewer client probes =
            // far less likely to trip the 429 window. Same host anyway.
            const top0 = both[0].slice(0, 3), top1 = both[1].slice(0, 3);
            const subs = [].concat(both[0].subs || [], both[1].subs || []).filter(function (x, i, a) {
                return a.findIndex(function (y) { return y.url === x.url; }) === i;
            });
            const candidates = [];
            for (let i = 0; i < top0.length; i++) {
                pushStream(candidates, seen, "NM Direct - " + normLabel(top0[i].label), top0[i].url, subs);
            }
            for (let i = 0; i < top1.length; i++) {
                pushStream(candidates, seen, "NM Hub - " + normLabel(top1[i].label), top1[i].url, subs);
            }
            // Probe before listing: expired/removed files (404) are dropped,
            // blocked ones are kept but marked.
            const verified = candidates.length ? await verifyStreams(candidates, 4) : [];
            for (let i = 0; i < verified.length; i++) streams.push(verified[i]);

            if (!streams.length) {
                return cb({
                    success: false,
                    errorCode: "NO_STREAMS",
                    message: "NetMirror has no working file for this title right now (its file was removed or every server refused it). Try another title or episode."
                });
            }
            cb({ success: true, data: streams });
        } catch (e) {
            cb({ success: false, errorCode: "STREAM_ERROR", message: String((e && e.message) || e) });
        }
    }

    globalThis.getHome = getHome;
    globalThis.search = search;
    globalThis.load = load;
    globalThis.loadStreams = loadStreams;

    __ngWrapExports();
})(typeof http_get !== 'undefined' ? http_get : undefined, typeof http_post !== 'undefined' ? http_post : undefined);

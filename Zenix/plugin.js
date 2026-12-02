(function (__ngRawGet, __ngRawPost) {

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
        // an explicit answer from the site's own API ("This site is not allowed to embed the
        // player", "denied") is a policy answer, not a network/region block — never report it
        // as one, or the user is told to fix a network that is fine
        if ((st === 401 || st === 403) && /^\s*\{/.test(body) && /"(error|message)"\s*:/.test(body) && !__NG_CF_BLOCK.test(body)) return '';
        // a Cloudflare ban/challenge the app could not solve (country, VPN or ISP range blocked by the site)
        if ((st === 403 || st === 503 || st === 429 || st >= 520) && __NG_CF_BLOCK.test(body.slice(0, 30000))) {
            // error 1010 = Cloudflare's browser-integrity check: it refuses the request's TLS
            // fingerprint, not the user's network or country, so no DNS/VPN advice fits
            if (/error code: 1010/i.test(body)) return 'the site refuses non-browser clients (Cloudflare error 1010)';
            // Cloudflare's "Sorry, you have been blocked" WAF answer: fires on the request itself
            // (app / non-browser client) on any network, so it is not a country or ISP block
            if (/Sorry, you have been blocked|You are unable to access/i.test(body))
                return 'the site\'s firewall blocks every app client (Sorry, you have been blocked)' + (__ngHost(reqUrl) ? ' at ' + __ngHost(reqUrl) : '');
            return 'Cloudflare block (' + st + ')' + (__ngHost(reqUrl) ? ' at ' + __ngHost(reqUrl) : '');
        }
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
        if (/error code: 1010|refuses non-browser/i.test(e)) return 'the site refuses every app and non-browser client (Cloudflare error 1010)';
        if (/cloudflare/i.test(e) && /not allowed to embed/i.test(e)) return 'the site only allows its own website to play this';
        if (/cloudflare/i.test(e)) return 'the site\'s Cloudflare protection blocks your network or country';
        if (/host lookup|ENOTFOUND|getaddrinfo|No address|EAI_|name resolution/i.test(e)) return 'host does not resolve any more' + (host ? ' (' + host + ')' : '') + ' - the site retired that domain';
        if (/refused|ECONNREFUSED/i.test(e)) return 'connection refused';
        if (/timed? ?out|timeout|ETIMEDOUT/i.test(e)) return 'timed out';
        if (/reset|ECONNRESET|closed|terminated|EOF|handshake|TLS|SSL|certificate|EPIPE|aborted/i.test(e)) return 'connection cut';
        if (/451|block page/i.test(e)) return e;
        return 'connection failed';
    }
    function __ngNote(host, why) {
        __NG.fails.push({ host: host, why: __ngWhy(why), raw: String(why || '').slice(0, 160), t: Date.now() });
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
                // "Sorry, you have been blocked" is Cloudflare's anti-bot WAF answer: it fires on the
                // request itself (app/non-browser client), on any network, so DNS/VPN advice is wrong
                var bot = strong.filter(function (f) { return /error code: 1010|not allowed to embed|refuses non-browser|Sorry, you have been blocked|unable to access|firewall blocks every app/i.test(String(f.raw || '') + ' ' + f.why); });
                if (bot.length) return { success: false, errorCode: 'PLAYER_OFFLINE',
                    message: 'The video servers for this title (' + hostsOf(bot) + ') block every app client at their Cloudflare firewall, so they only play inside the site\'s own website. This is not a network block and a VPN or DNS change will not help — open the site itself for this title.' };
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

    /**
     * Zenix (nxsha.vc) - SkyStream Gen 2 plugin
     *
     * nxsha.vc is a Next.js "streaming guide": its /movie/<id> and /tv/<id>
     * routes use TMDB ids verbatim, and its Play button hands the id to one of
     * 47 embed servers declared in the site bundle. 46 of those are JS-driven
     * iframe players that only resolve a manifest inside a real browser, so a
     * plugin runtime cannot read a playable URL out of them.
     *
     * The exception is the Zenix server (nxsha.space), which nxsha drives with
     * a language query param and which exposes an AES-encrypted JSON API. That
     * is the backend used here, so this plugin offers the same multi-language
     * streams nxsha's own Hindi/Tamil/Telugu/English server entries produce.
     *
     * Catalog and search come straight from TMDB, which is also what nxsha
     * uses, so the ids line up 1:1 (nxsha.vc/movie/550 == TMDB 550).
     */

    // ─────────────────────────── config ───────────────────────────

    const TMDB = "https://api.themoviedb.org/3";
    const IMG  = "https://image.tmdb.org/t/p";
    const KEY  = "439c478a771f35c05022f9feabcca01c"; // repo-wide public TMDB key

    const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

    // NB: NX_BASE and NX_PASS are declared by the AES bridge section further
    // down, so nxHeaders() has to be built lazily.
    function nxHeaders() {
        return {
            "User-Agent": UA,
            "Referer": NX_BASE + "/",
            "Accept": "application/json"
        };
    }

    // Server preference, most reliable first. These are the nxsha scrapers that
    // were seen returning a real #EXTM3U / <MPD> body during testing.
    const PREFERRED_PROVIDERS = [
        "castle", "rive-citadel", "awsind", "nitro", "bdxs",
        "rive-primevids", "rive-flowcast", "rive-quasar", "mhbox",
        "rive-guru", "rive-hindicast", "watchout"
    ];
    // Anything else the backend lists, used to fill out the list.
    const MAX_STREAMS = 20;

    // Display names for the stream labels. Same scraper ids as the backend
    // reports; these are the names nxsha shows in its own server picker.
    const RIVE_PRETTY = {
        "castle":         "CastVid",
        "rive-citadel":   "Citadel",
        "awsind":         "AwsPly",
        "nitro":          "Nitro",
        "bdxs":           "MultiBlue",
        "rive-primevids": "Prvibd",
        "rive-flowcast":  "River",
        "rive-quasar":    "Kutti",
        "mhbox":          "MhPly",
        "rive-guru":      "Gbru",
        "rive-hindicast": "HindiSk",
        "watchout":       "MultiBill",
        "mbox":           "MbPly",
        "bkl-blast":      "MbBlast",
        "holly":          "Lolly",
        "vidking":        "Vip4K",
        "stvv":           "Stvvid",
        "imovr":          "Topflix",
        "ophim":          "Ophm",
        "yomovies":       "StreamX",
        "vidapi":         "VidPi",
        "levi":           "Hevily",
        "toonstream":     "TunWatch",
        "tamilblasters":  "TamBlast",
        "hdhub4u":        "4k-bk",
        "k4khdhub":       "4k-Hub",
        "filmyfly":       "FlyVid",
        "streamflix":     "StremFx",
        "em-8":           "VidHindi"
    };

    // Languages this plugin can serve, priority order. The FIRST is the
    // default, which in Gen 2 means "ranked first in the returned list".
    const LANGUAGES = ["hi", "en", "ta", "te", "ur", "mal", "bn"];

    // ─────────────────────────── helpers ───────────────────────────

    function mkItem(obj)    { try { return new MultimediaItem(obj); } catch (_) { return obj; } }
    function mkEpisode(obj) { try { return new Episode(obj); }      catch (_) { return obj; } }
    function mkStream(obj)  { try { return new StreamResult(obj); } catch (_) { return obj; } }

    function withTimeout(promise, ms) {
        if (typeof setTimeout !== "function") return promise;
        return new Promise(function (resolve, reject) {
            const t = setTimeout(function () { reject(new Error("timeout")); }, ms);
            Promise.resolve(promise).then(
                function (v) { clearTimeout(t); resolve(v); },
                function (e) { clearTimeout(t); reject(e); }
            );
        });
    }

    async function tmdb(path) {
        const sep = path.indexOf("?") >= 0 ? "&" : "?";
        const res = await http_get(TMDB + path + sep + "api_key=" + KEY, { "User-Agent": UA });
        if (!res || !res.body) return null;
        try { return JSON.parse(res.body); } catch (e) { return null; }
    }

    function poster(p, size) { return p ? IMG + "/" + (size || "w500") + p : ""; }

    function yearOf(d) {
        const m = String(d || "").match(/^(\d{4})/);
        return m ? parseInt(m[1], 10) : null;
    }

    function mediaTypeOf(r) {
        if (r.media_type === "movie" || r.media_type === "tv") return r.media_type;
        return (r.first_air_date || r.name) ? "tv" : "movie";
    }

    function itemUrl(type, id, title, season, episode) {
        const o = { type: type, id: id, title: title || "" };
        // Episodes have to carry their position or loadStreams cannot ask the
        // backend for the right file - without s/e every episode in a season
        // resolves to the same stream.
        if (season)  { o.s = season; }
        if (episode) { o.e = episode; }
        return JSON.stringify(o);
    }

    function parseUrl(url) {
        try {
            const p = JSON.parse(String(url || ""));
            if (p && p.id && (p.type === "movie" || p.type === "tv")) return p;
        } catch (e) {}
        return null;
    }

    function tmdbToItem(r) {
        if (!r || !r.id) return null;
        const type = mediaTypeOf(r);
        const title = r.title || r.name || "Unknown";
        return mkItem({
            title: title,
            url: itemUrl(type, r.id, title),
            posterUrl: poster(r.poster_path, "w500"),
            bannerUrl: poster(r.backdrop_path, "w780"),
            type: type,
            year: yearOf(r.release_date || r.first_air_date),
            description: r.overview || "",
            score: r.vote_average ? Math.round(r.vote_average * 10) / 10 : null
        });
    }

    const NX_BASE = "https://nxsha.space";
    let NX_PASS = "38c8cd65d781936f4b9fe1fd985234fd7335699855051abf76ea3493bcfc0120";

    function nxMd5(str, raw) {
        const msg = raw ? str : unescape(encodeURIComponent(str));
        const n = msg.length;
        const words = [];
        for (let i = 0; i < n; i++) words[i >> 2] = (words[i >> 2] || 0) | (msg.charCodeAt(i) << ((i % 4) << 3));
        words[n >> 2] = (words[n >> 2] || 0) | (0x80 << ((n % 4) << 3));
        const wl = (((n + 8) >> 6) + 1) << 4;
        for (let i = 0; i < wl; i++) words[i] = words[i] || 0;
        words[wl - 2] = n << 3;
        const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
                   5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
                   4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
                   6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
        function rl(v, c) { return (v << c) | (v >>> (32 - c)); }
        let a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
        for (let i = 0; i < wl; i += 16) {
            const M = words.slice(i, i + 16);
            const oa = a, ob = b, oc = c, od = d;
            for (let j = 0; j < 64; j++) {
                let f, g;
                if (j < 16)      { f = (b & c) | (~b & d);  g = j; }
                else if (j < 32) { f = (d & b) | (~d & c);  g = (5 * j + 1) % 16; }
                else if (j < 48) { f = b ^ c ^ d;           g = (3 * j + 5) % 16; }
                else             { f = c ^ (b | ~d);        g = (7 * j) % 16; }
                const tmp = d;
                d = c; c = b;
                const K = Math.floor(Math.abs(Math.sin(j + 1)) * 4294967296);
                b = (b + rl(((a + f + K + M[g]) | 0), S[j])) | 0;
                a = tmp;
            }
            a = (a + oa) | 0; b = (b + ob) | 0; c = (c + oc) | 0; d = (d + od) | 0;
        }
        function hexw(w) { let s = ""; for (let j = 0; j < 4; j++) s += ((w >> (j * 8)) & 255).toString(16).padStart(2, "0"); return s; }
        return hexw(a) + hexw(b) + hexw(c) + hexw(d);
    }

    const NX_SBOX = new Uint8Array(256);
    (function () {
        const exp = new Uint8Array(256), log = new Uint8Array(256);
        let x = 1;
        for (let i = 0; i < 255; i++) {
            exp[i] = x; log[x] = i;
            x = (x ^ ((x << 1) ^ (x & 0x80 ? 0x11b : 0))) & 255; // multiply by 0x03
        }
        exp[255] = 1; log[0] = 0; // sentinels (inverse of 1 = exp[255 - 0])
        for (let i = 1; i < 256; i++) {
            const s = exp[255 - log[i]];
            NX_SBOX[i] = (s ^ ((s << 1) | (s >> 7)) ^ ((s << 2) | (s >> 6)) ^ ((s << 3) | (s >> 5)) ^ ((s << 4) | (s >> 4)) ^ 0x63) & 255;
        }
        NX_SBOX[0] = 0x63;
    })();

    function nxXtime(a) { return ((a << 1) ^ (a & 0x80 ? 0x11b : 0)) & 255; }

    function nxExpandKey(keyBytes) {
        const Nk = 8, Nr = 14;
        const w = new Uint8Array(16 * (Nr + 1));
        w.set(keyBytes);
        let rcon = 1;
        for (let i = Nk; i < 4 * (Nr + 1); i++) {
            const t = [w[(i - 1) * 4], w[(i - 1) * 4 + 1], w[(i - 1) * 4 + 2], w[(i - 1) * 4 + 3]];
            if (i % Nk === 0) {
                const tt = t[0];
                t[0] = NX_SBOX[t[1]] ^ rcon; t[1] = NX_SBOX[t[2]]; t[2] = NX_SBOX[t[3]]; t[3] = NX_SBOX[tt];
                rcon = nxXtime(rcon);
            } else if (i % Nk === 4) {
                t[0] = NX_SBOX[t[0]]; t[1] = NX_SBOX[t[1]]; t[2] = NX_SBOX[t[2]]; t[3] = NX_SBOX[t[3]];
            }
            for (let j = 0; j < 4; j++) w[i * 4 + j] = w[(i - Nk) * 4 + j] ^ t[j];
        }
        return w;
    }

    function nxEncryptBlock(w, input) {
        const Nr = 14;
        const s = new Uint8Array(input);
        function addRK(r) { for (let i = 0; i < 16; i++) s[i] ^= w[r * 16 + i]; }
        addRK(0);
        const t = new Uint8Array(16);
        for (let round = 1; round <= Nr; round++) {
            for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) t[c * 4 + r] = NX_SBOX[s[((c + r) % 4) * 4 + r]];
            if (round < Nr) {
                for (let c = 0; c < 4; c++) {
                    const a0 = t[c * 4], a1 = t[c * 4 + 1], a2 = t[c * 4 + 2], a3 = t[c * 4 + 3];
                    t[c * 4]     = nxXtime(a0) ^ (nxXtime(a1) ^ a1) ^ a2 ^ a3;
                    t[c * 4 + 1] = a0 ^ nxXtime(a1) ^ (nxXtime(a2) ^ a2) ^ a3;
                    t[c * 4 + 2] = a0 ^ a1 ^ nxXtime(a2) ^ (nxXtime(a3) ^ a3);
                    t[c * 4 + 3] = (nxXtime(a0) ^ a0) ^ a1 ^ a2 ^ nxXtime(a3);
                }
            }
            s.set(t);
            addRK(round);
        }
        return s;
    }

    function nxBytesToB64(bytes) {
        const B64C = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let out = "";
        for (let i = 0; i < bytes.length; i += 3) {
            const b1 = bytes[i], b2 = bytes[i + 1], b3 = bytes[i + 2];
            out += B64C[b1 >> 2];
            out += B64C[((b1 & 3) << 4) | (b2 === undefined ? 0 : b2 >> 4)];
            out += b2 === undefined ? "=" : B64C[((b2 & 15) << 2) | (b3 === undefined ? 0 : b3 >> 6)];
            out += b3 === undefined ? "=" : B64C[b3 & 63];
        }
        return out;
    }

    function nxEvp(pass, salt, keyLen, ivLen) {
        // CryptoJS OpenSSL KDF: D_i = MD5(D_{i-1} || pass || salt)
        const passB = [];
        for (let i = 0; i < pass.length; i++) passB.push(pass.charCodeAt(i) & 255);
        const saltB = Array.from(salt);
        const d = [];
        let prev = [];
        while (d.length < keyLen + ivLen) {
            const bin = String.fromCharCode.apply(null, prev.concat(passB, saltB));
            const hx = nxMd5(bin, true);
            for (let i = 0; i < 32; i += 2) d.push(parseInt(hx.substr(i, 2), 16));
            prev = d.slice(d.length - 16);
        }
        return { key: new Uint8Array(d.slice(0, keyLen)), iv: new Uint8Array(d.slice(keyLen, keyLen + ivLen)) };
    }

    function nxEncode(obj) {
        const salt = new Uint8Array(8);
        for (let i = 0; i < 8; i++) salt[i] = Math.floor(Math.random() * 256);
        const payload = JSON.stringify(Object.assign({}, obj, { _req_ts: Date.now(), _req_salt: Math.random().toString(36).slice(2, 10) }));
        const derived = nxEvp(NX_PASS, salt, 32, 16);
        const w = nxExpandKey(derived.key);
        const raw = unescape(encodeURIComponent(payload));
        const pad = 16 - (raw.length % 16);
        const dataLen = raw.length + pad;
        const out = [0x53, 0x61, 0x6c, 0x74, 0x65, 0x64, 0x5f, 0x5f]; // "Salted__"
        for (let i = 0; i < 8; i++) out.push(salt[i]);
        let prev = derived.iv;
        for (let i = 0; i < dataLen; i += 16) {
            const blk = new Uint8Array(16);
            for (let j = 0; j < 16; j++) {
                const ch = i + j < raw.length ? raw.charCodeAt(i + j) : pad;
                blk[j] = ch ^ prev[j];
            }
            const enc = nxEncryptBlock(w, blk);
            for (let j = 0; j < 16; j++) { out.push(enc[j]); prev[j] = enc[j]; }
        }
        return nxBytesToB64(out).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    async function nxDecode0(b64url) {
        try {
            let std = String(b64url).replace(/-/g, "+").replace(/_/g, "/");
            while (std.length % 4 !== 0) std += "=";
            const bin = atob(std);
            const bytes = [];
            for (let i = 16; i < bin.length; i++) bytes.push(bin.charCodeAt(i)); // skip "Salted__" + 8-byte salt
            const salt = [];
            for (let i = 8; i < 16; i++) salt.push(bin.charCodeAt(i));
            const derived = nxEvp(NX_PASS, salt, 32, 16);
            const ctB64 = nxBytesToB64(bytes);
            const keyB64 = nxBytesToB64(derived.key);
            const ivB64 = nxBytesToB64(derived.iv);
            const plain = await crypto.decryptAES(ctB64, keyB64, ivB64, { mode: "cbc" });
            const o = JSON.parse(String(plain));
            delete o._req_ts; delete o._req_salt;
            return o;
        } catch (e) { return null; }
    }

    // nxsha rotates its passphrase now and then. When a reply no longer decrypts, read the
    // current one from nxsha's own player bundle (embed page -> its chunks -> the 64-hex
    // passphrase) and keep it for the rest of the session.
    let NX_REFRESH = null, NX_REFRESH_AT = 0;
    function nxRefreshPass(sample) {
        if (NX_REFRESH) return NX_REFRESH;
        if (Date.now() - NX_REFRESH_AT < 10 * 60000) return Promise.resolve(false);
        NX_REFRESH_AT = Date.now();
        NX_REFRESH = (async function () {
            const h = { "User-Agent": UA, "Referer": NX_BASE + "/" };
            const seen = {}, cands = [];
            async function grab(paths) {
                const todo = paths.filter(function (p) { if (seen[p]) return false; seen[p] = 1; return true; }).slice(0, 16);
                const bodies = await Promise.all(todo.map(function (p) {
                    return withTimeout(http_get(NX_BASE + "/_next/" + p, h), 7000).then(function (r) { return String((r && r.body) || ""); }, function () { return ""; });
                }));
                const next = [];
                bodies.forEach(function (b) {
                    b.replace(/"([0-9a-f]{64})"/g, function (_, k) { if (cands.indexOf(k) < 0) cands.push(k); return _; });
                    b.replace(/"(static\/chunks\/[A-Za-z0-9_.-]+\.js)"/g, function (_, c) { next.push(c); return _; });
                });
                return next;
            }
            try {
                const pg = await withTimeout(http_get(NX_BASE + "/embed/movie/27205", h), 7000);
                const first = [];
                String((pg && pg.body) || "").replace(/\/_next\/(static\/chunks\/[A-Za-z0-9_.-]+\.js)/g, function (_, c) { first.push(c); return _; });
                const more = await grab(first);
                if (!cands.length) await grab(more);
            } catch (e) {}
            const old = NX_PASS;
            for (let i = 0; i < cands.length; i++) {
                if (cands[i] === old) continue;
                NX_PASS = cands[i];
                if (await nxDecode0(sample) !== null) return true;
            }
            NX_PASS = old;
            return false;
        })().then(function (ok) { NX_REFRESH = null; return ok; }, function () { NX_REFRESH = null; return false; });
        return NX_REFRESH;
    }

    async function nxDecode(b64url) {
        let o = await nxDecode0(b64url);
        if (o === null && b64url && await nxRefreshPass(b64url)) o = await nxDecode0(b64url);
        return o || {};
    }
    // ─────────────────────────── catalog ───────────────────────────
    // zenix.website renders its own pages: the home page is a set of "section-title" rows of
    // "pv-card" links, and /search?q= returns the same cards. The card URL carries the TMDB id
    // at the end of the slug ("/movie/inception-2010-27205"), so the details page and the
    // player API below use that id.

    const SITE = "https://zenix.website";

    function decodeEntities(t) {
        return String(t || "")
            .replace(/&#x([0-9a-f]+);/gi, function (_, h) { try { return String.fromCharCode(parseInt(h, 16)); } catch (e) { return _; } })
            .replace(/&#(\d+);/g, function (_, d) { try { return String.fromCharCode(parseInt(d, 10)); } catch (e) { return _; } })
            .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
    }

    function stripTags(h) { return decodeEntities(String(h || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")).trim(); }

    /** Every "pv-card" link in an HTML chunk -> { type, id, title, poster, year }. */
    function zenixCards(chunk) {
        const out = [];
        const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = re.exec(String(chunk || ""))) !== null) {
            const attrs = m[1], body = m[2];
            if (!/class="[^"]*pv-card/i.test(attrs)) continue;
            const href = (attrs.match(/href="([^"]+)"/i) || [])[1] || "";
            const u = href.match(/^\/(movie|tv)\/(.+?)-(\d+)\/?(?:[?#]|$)/i);
            if (!u) continue;
            const img = body.match(/<img[^>]*\bsrc="([^"]+)"/i);
            const alt = body.match(/<img[^>]*\balt="([^"]*)"/i);
            const title = decodeEntities((attrs.match(/aria-label="([^"]*)"/i) || [])[1] || (alt && alt[1]) || "");
            if (!title) continue;
            const y = u[2].match(/(?:^|-)(\d{4})$/);
            out.push({ type: u[1].toLowerCase(), id: u[3], title: title, poster: img ? img[1] : "", year: y ? parseInt(y[1], 10) : null });
        }
        return out;
    }

    function cardItem(c) {
        if (!c || !c.id) return null;
        return mkItem({
            title: c.title,
            url: itemUrl(c.type, c.id, c.title),
            posterUrl: c.poster,
            bannerUrl: c.poster,
            type: c.type,
            year: c.year,
            description: ""
        });
    }

    async function getHome(cb) {
        try {
            const r = await withTimeout(http_get(SITE + "/", {
                "User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*;q=0.8"
            }), 20000);
            const html = String((r && r.body) || "");
            const home = {};
            const parts = html.split(/<div[^>]*class="[^"]*trow-section[^"]*"[^>]*>/i).slice(1);
            parts.forEach(function (part) {
                const hm = part.match(/<h2[^>]*class="[^"]*section-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i);
                if (!hm) return;
                const name = stripTags(hm[1]);
                const rows = zenixCards(part).slice(0, 30).map(cardItem).filter(Boolean);
                if (name && rows.length && !home[name]) home[name] = rows;
            });
            if (!Object.keys(home).length) {
                const rows = zenixCards(html).slice(0, 30).map(cardItem).filter(Boolean);
                if (rows.length) home["Latest"] = rows;
            }
            if (!Object.keys(home).length) return cb({ success: false, errorCode: "EMPTY_HOME", message: "Zenix's home page had no titles (the site may have changed)" });
            cb({ success: true, data: home });
        } catch (e) {
            cb({ success: false, errorCode: "HOME_ERROR", message: String((e && e.message) || e) });
        }
    }

    async function search(query, cb) {
        try {
            const q = String(query || "").trim();
            if (!q) return cb({ success: true, data: [] });
            const r = await withTimeout(http_get(SITE + "/search?q=" + encodeURIComponent(q), {
                "User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*;q=0.8"
            }), 20000);
            const seen = {}, out = [];
            zenixCards(String((r && r.body) || "")).forEach(function (c) {
                const k = c.type + c.id;
                if (seen[k]) return;
                seen[k] = 1;
                const it = cardItem(c);
                if (it) out.push(it);
            });
            cb({ success: true, data: out.slice(0, 40) });
        } catch (e) {
            cb({ success: false, errorCode: "SEARCH_ERROR", message: String((e && e.message) || e) });
        }
    }

    async function load(url, cb) {
        try {
            const p = parseUrl(url);
            if (!p) return cb({ success: false, errorCode: "BAD_URL", message: "Unrecognized Zenix url" });

            if (p.type === "movie") {
                const d = await tmdb("/movie/" + p.id);
                if (!d || !d.id) return cb({ success: false, errorCode: "NOT_FOUND", message: "Movie not found" });
                return cb({ success: true, data: mkItem({
                    title: d.title || "Unknown",
                    url: itemUrl("movie", d.id, d.title),
                    posterUrl: poster(d.poster_path, "w500"),
                    bannerUrl: poster(d.backdrop_path, "w780"),
                    type: "movie",
                    year: yearOf(d.release_date),
                    description: d.overview || "",
                    score: d.vote_average ? Math.round(d.vote_average * 10) / 10 : null,
                    tags: (d.genres || []).map(function (g) { return g.name; }).filter(Boolean),
                    syncData: { tmdb: String(d.id), imdb: d.imdb_id || "" },
                    // The app's Play button plays episodes[0] for movies, so a movie
                    // needs exactly one episode pointing back at itself.
                    episodes: [mkEpisode({
                        name: d.title || "Full Movie",
                        url: itemUrl("movie", d.id, d.title),
                        season: 1,
                        episode: 1,
                        posterUrl: poster(d.backdrop_path || d.poster_path, "w780"),
                        description: d.overview || ""
                    })]
                }) });
            }

            const d = await tmdb("/tv/" + p.id);
            if (!d || !d.id) return cb({ success: false, errorCode: "NOT_FOUND", message: "Show not found" });
            const seasons = (d.seasons || []).filter(function (s) { return s.season_number > 0; });
            const eps = [];
            const chunks = [];
            for (let i = 0; i < seasons.length; i += 6) chunks.push(seasons.slice(i, i + 6));
            for (const chunk of chunks) {
                const res = await http_parallel(chunk.map(function (s) {
                    return { url: TMDB + "/tv/" + p.id + "/season/" + s.season_number + "?api_key=" + KEY, headers: { "User-Agent": UA } };
                }));
                for (const r of (res || [])) {
                    let sd = null;
                    try { sd = JSON.parse(r && r.body); } catch (_) { sd = null; }
                    for (const e of ((sd && sd.episodes) || [])) {
                        eps.push(mkEpisode({
                            name: e.name || ("Episode " + e.episode_number),
                            url: itemUrl("tv", p.id, d.name, e.season_number, e.episode_number),
                            posterUrl: poster(e.still_path, "w300"),
                            season: e.season_number,
                            episode: e.episode_number,
                            description: e.overview || "",
                            airDate: e.air_date || ""
                        }));
                    }
                }
            }
            cb({ success: true, data: mkItem({
                title: d.name || "Unknown",
                url: itemUrl("tv", p.id, d.name),
                posterUrl: poster(d.poster_path, "w500"),
                bannerUrl: poster(d.backdrop_path, "w780"),
                type: "tv",
                year: yearOf(d.first_air_date),
                description: d.overview || "",
                score: d.vote_average ? Math.round(d.vote_average * 10) / 10 : null,
                tags: (d.genres || []).map(function (g) { return g.name; }).filter(Boolean),
                episodes: eps
            }) });
        } catch (e) {
            cb({ success: false, errorCode: "LOAD_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────────── streams ───────────────────────────

    /** Which nxsha servers carry this title. Raw, unfiltered. */
    async function vbxServers(p) {
        try {
            const q = nxEncode({
                tmdbId: String(p.id), imdb_id: "", type: p.type,
                season: p.s || 0, episode: p.e || 0
            });
            const r = await withTimeout(
                http_get(NX_BASE + "/api/servers?q=" + encodeURIComponent(q), nxHeaders()), 9000);
            if (!r || !r.body) return [];
            const sv = await nxDecode(JSON.parse(r.body)._hash);
            return (sv && sv.servers) || [];
        } catch (e) { return []; }
    }

    /** One server's playable sources for this title. */
    async function vbxSources(p, scraper) {
        try {
            const q = nxEncode({
                ex_lang: true, provider: scraper,
                tmdbId: String(p.id), imdb_id: "", type: p.type,
                season: p.s || 0, episode: p.e || 0
            });
            const r = await withTimeout(
                http_get(NX_BASE + "/api/sources?q=" + encodeURIComponent(q), nxHeaders()), 9000);
            if (!r || !r.body) return [];
            const so = await nxDecode(JSON.parse(r.body)._hash);
            return ((so && so.sources) || []).map(function (x) { return { scraper: scraper, src: x }; });
        } catch (e) { return []; }
    }

    function pickUrl(src) { return (src && (src.url || src.file)) || null; }

    // ── stream verification (TJ-Plugins shared helper) ─────────────────────────
    // Each candidate is requested once, with the exact headers the player will send.
    //   ok      -> HLS playlist / DASH manifest / media bytes  -> listed first
    //   unknown -> 401/403/429/timeout (often an IP/region block that works on a phone)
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
        if (st === 401 || st === 403 || st === 429) return "unknown";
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

    // nxsha serves cached source lists; signed CDN links in them can already be
    // past their expiry, which the CDN answers with
    // 403 "Sign expired". Drop those before probing.
    function isExpired(u) {
        // Citadel "?expire=<ms>", Vidstack Hubstream "/v4/<token>/<unix>/…"
        const m = /[?&]expire=(\d{10,13})/.exec(String(u)) || /\/v\d\/[^\/]+\/(\d{10})\//.exec(String(u));
        if (!m) return false;
        let t = Number(m[1]);
        if (t < 1e12) t *= 1000;
        return t < Date.now() + 60000;
    }

    // Player headers: whatever the source asks for, on top of a browser UA.
    function streamHeaders(src) {
        const h = { "User-Agent": UA, "Referer": NX_BASE + "/" };
        const extra = (src && src.headers && typeof src.headers === "object") ? src.headers : {};
        for (const k in extra) { if (extra[k] != null && extra[k] !== "") h[k] = String(extra[k]); }
        return h;
    }

    // ─────────────────────── language selection ───────────────────────
    //
    // The source API carries no discrete language field - the language is baked
    // into the label string ("720p | Hindi"), so it has to be parsed out.
    //
    // DEFAULT_LANGUAGE is the audio this plugin selects by default. SkyStream
    // Gen 2 has no language-dropdown setting for plugins (the plugin.json schema
    // accepts only packageName, name, version, description, baseUrl, authors,
    // languages and categories; only `domains` and `providers` render controls
    // in the settings gear). The app plays the first stream returned, so the
    // default is expressed by ranking DEFAULT_LANGUAGE sources ahead of the
    // rest in the list handed back to the player.

    const DEFAULT_LANGUAGE = LANGUAGES[0]; // "hi" - Hindi, the plugin default

    const LANG_CODES = ["hi", "en", "ta", "te", "ur", "mal", "bn"];

    // Language names and their common aliases, matched against the label text.
    const LANG_PATTERNS = [
        { code: "hi",  re: /\bhindi\b|\u0939\u093f\u0928\u094d\u0926\u0940|\bhin\b/i,                  name: "Hindi" },
        { code: "ta",  re: /\btamil\b|\u0b85\u0ba4\u0bae\u0bbf\u0bb4\u0bcd|\btam\b/i,                  name: "Tamil" },
        { code: "te",  re: /\btelugu\b|\u0c24\u0c46\u0c32\u0c41\u0c17\u0c41|\btel\b/i,                 name: "Telugu" },
        { code: "ur",  re: /\burdu\b|\u0627\u0631\u062f\u0648/i,                                       name: "Urdu" },
        { code: "mal", re: /\bmalayalam\b|\bmal\b/i,                                                    name: "Malayalam" },
        { code: "bn",  re: /\bbengali\b|\bbangla\b|\bben\b/i,                                           name: "Bengali" },
        { code: "en",  re: /\benglish\b|\beng\b/i,                                                      name: "English" }
    ];

    function langName(code) {
        for (const l of LANG_PATTERNS) { if (l.code === code) return l.name; }
        return String(code || "").toUpperCase();
    }

    /**
     * Parse the audio language out of a source label.
     * Returns a LANG_CODES entry, or "" when the label names no language
     * (multi-audio masters that let the player switch tracks itself).
     */
    function sourceLang(item) {
        const lb = String((item.src && (item.src.label || item.src.quality)) || "");
        for (const l of LANG_PATTERNS) { if (l.re.test(lb)) return l.code; }
        return "";
    }

    /** Quality portion of a label: "720p | Hindi" -> "720p". */
    function sourceQuality(item) {
        const lb = String((item.src && (item.src.quality || item.src.label)) || "")
            .replace(/\s+/g, " ")
            .trim();
        const m = lb.match(/(\d{3,4}p|\b4k\b|\bhd\b)/i);
        return m ? m[1].toLowerCase() : "";
    }

    /** Human label: "Citadel - Hindi 720p", language always first. */
    function sourceLabel(item) {
        const pretty = RIVE_PRETTY[item.scraper] || String(item.scraper || "Server");
        const lang = sourceLang(item);
        const q = sourceQuality(item);
        const parts = [pretty];
        if (lang) parts.push(langName(lang));
        if (q) parts.push(q);
        return parts.join(" - ");
    }

    // ─────────────────────────── streams ───────────────────────────
    // zenix.website plays through its embed service (docs: zenix-embed.top):
    //   1. GET  {EMBED}/api/boot/{movie|tv}/{id}[/{s}/{e}]?key={K}  -> meta.playbackToken
    //   2. GET  {EMBED}/api/source/{...}?token={pt}&provider=moviebox|vaplayer  -> streams[]
    //   3. an Orion stream is {EMBED}/api/orion/<hash>/master.m3u8, played with Referer {EMBED}/
    // The service is domain-locked (Referer must be zenix.website) and its WAF drops API
    // requests without a Sec-Fetch-Mode header, so both are sent with every call.

    const EMBED = "https://embed.vidrift.in";
    const ZKEY = "k_dd6ed463ad5bbd10301e1eec";
    const ZUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
    const ZPROVIDERS = ["moviebox", "vaplayer"];

    function zApiHeaders() {
        return {
            "User-Agent": ZUA, "Referer": SITE + "/", "Origin": SITE,
            "Accept": "application/json, text/plain, */*",
            "sec-fetch-mode": "cors", "sec-fetch-site": "cross-site", "sec-fetch-dest": "empty"
        };
    }

    async function zRaw(u, ms) {
        try {
            const r = await withTimeout(http_get(u, zApiHeaders()), ms || 15000);
            const body = String((r && r.body) || "");
            const st = Number(r && (r.status || r.statusCode) || 0);
            let json = null;
            try { json = body ? JSON.parse(body) : null; } catch (_) {}
            return { status: st, body: body, json: json };
        } catch (e) { return { status: 0, body: "", json: null, error: String((e && e.message) || e) }; }
    }
    async function zJson(u, ms) {
        try {
            const r = await withTimeout(http_get(u, zApiHeaders()), ms || 15000);
            const body = String((r && r.body) || "");
            const st = Number(r && (r.status || r.statusCode) || 0);
            if (st >= 400 || !body) return null;
            return JSON.parse(body);
        } catch (e) { return null; }
    }

    function zPath(p) {
        return p.type === "tv"
            ? "tv/" + p.id + "/" + (p.s || 1) + "/" + (p.e || 1)
            : "movie/" + p.id;
    }

    function zQuality(s) {
        let h = 0;
        (s.rungs || []).forEach(function (r) { const v = Number(r && r.height); if (v > h) h = v; });
        if (!h && s.maxRes) h = Number(s.maxRes) || 0;
        if (!h) return "";
        return h >= 2160 ? "4K" : h + "p";
    }

    async function loadStreams(url, cb) {
        try {
            const p = parseUrl(url);
            if (!p) return cb({ success: false, errorCode: "BAD_URL", message: "Unrecognized Zenix url" });
            const path = zPath(p);

            // 2026-12: embed.vidrift.in now answers every non-iframe client with
            // 403 {"error":"This site is not allowed to embed the player."} and its old
            // /api/boot + /api/source JSON is gone (the player only hands data to its own
            // iframe over postMessage). Zenix's own /api/stream, /api/vidrift-extract and
            // /api/vsx-extract all answer {"found":false} for every title. So a plugin can
            // no longer reach the video: report that honestly instead of blaming the network.
            const raw = await zRaw(EMBED + "/api/boot/" + path + "?key=" + ZKEY, 15000);
            const boot = raw && raw.json;
            const meta = (boot && boot.meta) || {};
            if (meta.unreleased) return cb({ success: false, errorCode: "NOT_RELEASED", message: "Zenix lists this title as unreleased, so it has no video yet." });
            const token = meta.playbackToken;
            if (!token) {
                const st = Number((raw && raw.status) || 0);
                const why = (raw && raw.body && /not allowed to embed/i.test(raw.body))
                    ? "Zenix's player now only streams inside its own website's frame and refuses every other request (403)."
                    : (/error code: 1010/i.test(String((raw && raw.body) || ""))
                        ? "Zenix's player refuses every app and non-browser client (Cloudflare error 1010), so only its own website can play it."
                        : (st === 0 ? "Zenix's player could not be reached from this network." : "Zenix's player did not answer for this title."));
                return cb({ success: false, errorCode: "PLAYER_OFFLINE", message: why + " Nothing the app requests can play it — use the Zenix website for this title." });
            }

            const answers = await Promise.all(ZPROVIDERS.map(function (pr) {
                return zJson(EMBED + "/api/source/" + path + "?token=" + encodeURIComponent(token) + "&provider=" + pr, 22000);
            }));

            const cands = [], seen = {};
            answers.forEach(function (a) {
                ((a && a.streams) || []).forEach(function (st) {
                    if (!st) return;
                    let url2 = "";
                    let headers = null;
                    if (st.url && /^https:\/\//i.test(st.url) === false && /^\/api\//.test(st.url)) {
                        url2 = EMBED + st.url;
                        headers = { "User-Agent": ZUA, "Referer": EMBED + "/" };
                    } else if (/^https:\/\//i.test(String(st.url || ""))) {
                        url2 = String(st.url);
                        headers = { "User-Agent": ZUA, "Referer": EMBED + "/" };
                    } else if (st.proxyUrl && /relay\.vidrift\.net/i.test(String(st.proxyUrl))) {
                        url2 = String(st.proxyUrl);
                        headers = { "User-Agent": ZUA };
                    }
                    if (!url2 || seen[url2]) return;
                    seen[url2] = 1;
                    const name = String(st.name || st.provider || "Zenix").trim();
                    const q = zQuality(st);
                    cands.push({
                        url: url2,
                        headers: headers,
                        source: name + (q ? " · " + q : ""),
                        hi: /hindi/i.test(name),
                        q: parseInt(q, 10) || (q === "4K" ? 2160 : 0)
                    });
                });
            });

            if (!cands.length) {
                return cb({ success: false, errorCode: "NO_STREAMS",
                    message: "Zenix's player has no source for this " + (p.type === "tv" ? "episode" : "title") + " right now. Try another one, or again in a minute." });
            }

            // Hindi first, then best quality, then the rest in the order the service gave them.
            cands.sort(function (a, b) { return (b.hi ? 1 : 0) - (a.hi ? 1 : 0) || (b.q - a.q); });

            const candidates = cands.slice(0, 24).map(function (c) {
                return mkStream({ url: c.url, source: c.source, headers: c.headers });
            });
            const streams = (await verifyStreams(candidates, 4)).slice(0, 16);
            if (!streams.length) {
                return cb({ success: false, errorCode: "NO_STREAMS",
                    message: "Zenix listed sources for this title but none of them answered. Try again later." });
            }
            cb({ success: true, data: streams });
        } catch (e) {
            cb({ success: false, errorCode: "STREAM_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────────── exports ───────────────────────────

    globalThis.getHome = getHome;
    globalThis.search = search;
    globalThis.load = load;
    globalThis.loadStreams = loadStreams;
    __ngWrapExports();
})(typeof http_get !== 'undefined' ? http_get : undefined, typeof http_post !== 'undefined' ? http_post : undefined);

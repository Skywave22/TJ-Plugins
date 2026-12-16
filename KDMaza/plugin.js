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
    //  KDramaMaza (kdramasmaza.net) — SkyStream plugin
    //
    //  Hindi/Urdu-dubbed Korean, Chinese, Turkish, Thai and
    //  Japanese dramas (+ anime). WordPress site with an open
    //  REST API for catalog/search:
    //
    //    /wp-json/wp/v2/posts?per_page=N&categories=ID
    //    /wp-json/wp/v2/posts?search=q
    //
    //  Each drama post links an episode hub on kdramasmaza.com.pk
    //  (/archives/<id>, "All Episodes Wise" button). That page has
    //  one .episode-row per episode with HubCloud + GDFlix host
    //  links, both resolvable in-plugin to direct files:
    //
    //    hubcloud.ist/drive/ID -> gamerxyt hubcloud.php -> signed
    //      *.r2.cloudflarestorage.com direct file (+ pixeldrain fallback)
    //    new4.gdflix.io/file/ID -> POST {action:direct} -> drive.google id
    //      -> usercontent confirm form -> direct file (206 ranged)
    //
    //  Resolution happens at Play time, so links are always fresh.
    //  Verified live 2026-09 (A Shop for Killers S02E01: 1080p
    //  WEB-DL dual-audio 687MB served with video/mkv).
    // ═══════════════════════════════════════════════════════════

    // Dynamic base URL: the app injects the domain the user picked in the
    // plugin's settings gear (mirrors), so never hardcode the primary host.
    const SITE = (typeof manifest !== "undefined" && manifest.baseUrl)
        ? String(manifest.baseUrl).replace(/\/+$/, "")
        : "https://kdramasmaza.net";
    const API = SITE + "/wp-json/wp/v2";

    // ── hoster endpoints ────────────────────────────────────────────
    // These move often. Both old hosts still answer, but only with a 302
    // to the new one, and a 302 on a POST yields an HTML redirect page
    // instead of the JSON the resolver expects — which silently killed
    // every GDFlix link. Pin the CURRENT hosts here.
    //   hubcloud.cx  -> 302 -> hubcloud.ist
    //   gdflix.dev   -> 302 -> new4.gdflix.io
    //   new3.gdflix.io -> 302 -> new4.gdflix.io
    const HUBCLOUD_HOST = "hubcloud.ist";
    const GDFLIX_HOST   = "new11.gdflix.io";
    const HUB = "kdramasmaza.com.pk";

    const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

    // Plain headers only: spoofed X-Forwarded-For / CF-Connecting-IP / True-Client-IP
    // don't change the caller's location, and Cloudflare answers them with HTTP 403.
    function mergeGeoHeaders(base) { return Object.assign({}, base || {}); }


    // ─────────────────────────── helpers ───────────────────────────

    function mkItem(obj)    { try { return new MultimediaItem(obj); } catch (_) { return obj; } }
    function mkEpisode(obj) { try { return new Episode(obj); } catch (_) { return obj; } }
    // StreamResult's constructor only accepts url, source, headers, subtitles,
    // drmKid, drmKey and licenseUrl — it silently drops anything else, so a
    // `quality` passed in would vanish. Assign it after construction instead,
    // and use it as the source label when no explicit source was given.
    function mkStream(obj)  {
        var s;
        try {
            s = new StreamResult({ url: obj.url, source: obj.source || obj.quality, headers: obj.headers });
            s.quality = obj.quality;
        } catch (_) { s = obj; }
        return s;
    }

    function withTimeout(promise, ms) {
        return Promise.race([
            Promise.resolve(promise),
            new Promise(function (_, rej) { setTimeout(function () { rej(new Error("timeout")); }, ms); })
        ]);
    }

    async function getText(url, headers) {
        const r = await withTimeout(http_get(url, Object.assign({ "User-Agent": UA }, headers || {})), 20000);
        return (r && r.body) || "";
    }

    function stripTags(s) {
        return String(s || "").replace(/<[^>]*>/g, "")
            .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(parseInt(n, 10)); })
            .replace(/&#x([0-9a-f]+);/gi, function (_, n) { return String.fromCharCode(parseInt(n, 16)); })
            .replace(/&ndash;/g, "–").replace(/&ldquo;|&rdquo;|&quot;/g, '"').replace(/&rsquo;|&lsquo;/g, "'")
            .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    }

    // "City of Romance [Chinese Drama] in Urdu Hindi Dubbed – Episode 06 Added – KDramas Maza"
    //   -> { name: "City of Romance", tag: "Chinese Drama", note: "Episode 06 Added" }
    function parseTitle(t) {
        let x = stripTags(t).replace(/(\s*[–|-]\s*KDramas? Maza)+\s*$/i, "");
        let note = "";
        const nm = x.match(/\s*[–-]\s*((?:Complete\s+)?(?:All\s+)?Episodes?\b[^–]*?Added|Episode[^–]*Added)\s*$/i);
        if (nm) { note = nm[1].trim(); x = x.slice(0, nm.index); }
        let tag = "";
        const tm = x.match(/\[([^\]]+)\]/);
        if (tm) { tag = tm[1].trim(); x = x.replace(tm[0], " "); }
        x = x.replace(/\b(?:in\s+)?(?:urdu|hindi)(?:\s*[\/&-]?\s*(?:urdu|hindi))?\s*(?:dubbed|dub)?\b/gi, " ")
             .replace(/\s+/g, " ").replace(/[\s–:-]+$/, "").trim();
        return { name: x || stripTags(t), tag: tag, note: note };
    }

    function cleanTitle(t) { return parseTitle(t).name; }

    function metaLine(pt) {
        return [pt.tag, "Hindi/Urdu dubbed", pt.note].filter(Boolean).join(" · ");
    }

    function yearOf(d) {
        const m = String(d || "").match(/^(\d{4})/);
        return m ? parseInt(m[1], 10) : null;
    }

    function wpToItem(p) {
        if (!p || !p.link) return null;
        const title = cleanTitle(p.title && p.title.rendered);
        if (!title) return null;
        const thumb = p.jetpack_featured_media_url || "";
        return mkItem({
            title: title,
            url: JSON.stringify({ link: p.link }),
            posterUrl: thumb,
            bannerUrl: thumb,
            type: "tv",
            // no year: the post date is the upload date, not the release year ("100 Days My Prince" 2018 posted 2026)
            description: [metaLine(parseTitle(p.title && p.title.rendered)), stripTags(p.excerpt && p.excerpt.rendered).slice(0, 300)].filter(Boolean).join("\n\n")
        });
    }

    // WP REST is answered live by the origin, which is often overloaded (15-40 s); a timed-out or
    // failed call is flagged with .failed so callers can tell "slow site" from "no results".
    async function wpPosts(qs) {
        try {
            const r = await withTimeout(http_get(API + "/posts?" + qs, mergeGeoHeaders({ "User-Agent": UA }, false)), 15000);
            const st = Number((r && (r.status || r.statusCode)) || 0);
            const j = JSON.parse((r && r.body) || "null");
            if (Array.isArray(j)) return j;
            const out = []; out.failed = "HTTP " + st; return out;
        } catch (e) { const out = []; out.failed = String((e && e.message) || e); return out; }
    }

    // The home page is served from the site's cache in under a second even when the origin is
    // overloaded, so it backs up the REST catalog: [{ title, link, poster, raw }]
    let homeCache = null;
    async function homeCards() {
        if (homeCache && Date.now() - homeCache.t < 10 * 60000) return homeCache.list;
        const html = await getText(SITE + "/", { "Referer": SITE + "/" });
        const list = [], seen = {};
        const re = /<article\b[\s\S]*?<\/article>/gi;
        let m;
        while ((m = re.exec(html))) {
            const a = m[0];
            const link = (a.match(/href="(https?:\/\/[^"]+)"/) || [])[1];
            const tm = a.match(/<h[23][^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i) || a.match(/title="([^"]+)"/i);
            if (!link || !tm || seen[link] || /\/(category|author|tag)\//.test(link)) continue;
            seen[link] = 1;
            const img = (a.match(/<img[^>]+(?:data-src|data-lazy-src|src)="([^"]+)"/i) || [])[1] || "";
            list.push({ raw: stripTags(tm[1]), link: link, poster: img.replace(/&amp;/g, "&") });
        }
        // extra drama links from widgets / menus (title from the link text)
        const lr = /<a[^>]+href="(https?:\/\/kdramasmaza\.[a-z.]+\/[a-z0-9-]+-(?:drama|movie|anime)[a-z0-9-]*\/)"[^>]*>([^<]{3,140})<\/a>/gi;
        while ((m = lr.exec(html))) {
            if (seen[m[1]]) continue;
            seen[m[1]] = 1;
            list.push({ raw: stripTags(m[2]), link: m[1], poster: "" });
        }
        if (list.length) homeCache = { t: Date.now(), list: list };
        return list;
    }
    function cardToItem(c) {
        const pt = parseTitle(c.raw);
        const title = cleanTitle(c.raw) || pt.name;
        if (!title) return null;
        return mkItem({ title: title, url: JSON.stringify({ link: c.link }), posterUrl: c.poster, bannerUrl: c.poster, type: "tv", description: metaLine(pt) });
    }

    // ─────────────────────── host resolvers ────────────────────────

    function fileNameFromUrl(u) {
        let f = (String(u).match(/\/([^\/?&]+?)(?:[?&]|$)/) || [])[1] || "";
        try { f = decodeURIComponent(f); } catch (e) {}
        return f.replace(/\.(mkv|mp4|zip)$/i, "").replace(/\./g, " ").slice(0, 58);
    }

    function qualityFromName(name) {
        const m = String(name).match(/(\d{3,4})\s*p/i);
        return m ? m[1] + "p" : "";
    }

    async function resolveHubcloud(pageUrl) {
        const out = [];
        try {
            const html = await getText(pageUrl, { "Referer": "https://" + HUBCLOUD_HOST + "/" });
            let dl = (html.match(/id=["']download["'][^>]*href=["']([^"']+)["']/) ||
                      html.match(/href=["']([^"']*hubcloud\.php[^"']+)["']/) || [])[1];
            if (!dl) return out;
            dl = dl.replace(/&amp;/g, "&");
            if (/hubcloud\.php|gamerxyt/.test(dl)) {
                const d2 = await getText(dl, { "Referer": pageUrl });
                const r2 = (d2.match(/https:\/\/[^"'\s<>]*r2\.cloudflarestorage\.com[^"'\s<>]+/) || [])[0];
                if (r2) out.push(r2.replace(/&amp;/g, "&"));
                const px = (d2.match(/https:\/\/pixel\.hubcloud\.[a-z]+\/\?id=[^"'\s<>]+/) || [])[0];
                if (px) out.push(px);
                if (!out.length) {
                    const pd = (d2.match(/https:\/\/pixeldrain\.(?:com|dev)\/u\/[A-Za-z0-9]+/) || [])[0];
                    if (pd) out.push(pd + "?download");
                }
            } else if (/r2\.cloudflarestorage\.com|pixel\.hubcloud|pixeldrain/.test(dl)) {
                out.push(dl);
            }
        } catch (e) {}
        return out;
    }

    // GDFlix: the file page exposes a JSON API on its own path.
    //   POST https://new4.gdflix.io/file/<ID>   (urlencoded works)
    //     x-token: new4.gdflix.io
    //     action=direct & key=<static> & action_token=
    //   -> { url: "https://drive.google.com/open?id=<GID>" }
    // The Drive id is unwrapped through the usercontent confirm form:
    //   GET drive.usercontent.google.com/download?id=<GID>&export=download
    //   -> HTML form action+fields (id/export/confirm/uuid) -> final URL
    //      that serves the file directly (206, ranged, verified).
    const GD_KEY = "acbe2066696a1d44345698deb3d9ebf9ae9bbdfd";

    async function resolveGdflix(pageUrl) {
        const fid = (String(pageUrl).match(/\/file\/([A-Za-z0-9]+)/) || [])[1];
        if (!fid) return { host: "GDFlix", urls: [], instant: [] };
        // gdflix.dev always redirects to the live newN host (new4 -> new6 in Oct 2026); the file page
        // itself carries the direct R2 link (pub-*.r2.dev/<hash>?token=) and the Instant (busycdn) one.
        let html = "", live = GDFLIX_HOST;
        const pages = ["https://gdflix.dev/file/" + fid, "https://" + GDFLIX_HOST + "/file/" + fid];
        for (let i = 0; i < pages.length && !/r2\.dev|busycdn/.test(html); i++) {
            try {
                const r = await withTimeout(http_get(pages[i], { "User-Agent": UA, "Referer": SITE + "/" }), 15000);
                html = (r && r.body) || "";
                const h = String((r && r.finalUrl) || "").match(/^https?:\/\/([^\/]+)/);
                if (h && /gdflix/.test(h[1])) live = h[1];
            } catch (e) { html = ""; }
        }
        const direct = [], instant = [];
        (html.match(/https:\/\/pub-[A-Za-z0-9]+\.r2\.dev\/[^\s"'<>&]+(?:\?token=[^\s"'<>&]+)?/g) || []).forEach(function (u) {
            if (direct.indexOf(u) < 0) direct.push(u);
        });
        (html.match(/https:\/\/[^"'\s<>]*busycdn\.xyz\/[^"'\s<>]+/g) || []).forEach(function (u) {
            u = u.replace(/&amp;/g, "&");
            if (instant.indexOf(u) < 0) instant.push(u);
        });
        if (direct.length || instant.length) return { host: "GDFlix", urls: direct, instant: instant };

        // fallback: the page's own JSON API on the live host (works while it needs no Turnstile token)
        const key = (html.match(/["']key["']\s*,\s*["']([0-9a-f]{20,})["']/) || [])[1] || GD_KEY;
        async function post(action, pathBase) {
            const r = await withTimeout(http_post("https://" + live + "/" + pathBase + "/" + fid, {
                "User-Agent": UA, "Referer": "https://" + live + "/file/" + fid, "x-token": live,
                "Content-Type": "application/x-www-form-urlencoded"
            }, "action=" + action + "&key=" + key + "&action_token="), 15000);
            try { return JSON.parse((r && r.body) || "{}"); } catch (e) { return {}; }
        }
        const [inst, dir] = await Promise.all([
            post("instant", "mfile").catch(function () { return {}; }),
            post("direct", "file").catch(function () { return {}; })
        ]);
        const iu = String(inst.url || "").replace(/&amp;/g, "&");
        if (!inst.error && iu.indexOf("http") === 0) instant.push(iu);
        const u = String(dir.url || "").replace(/&amp;/g, "&");
        if (!dir.error && u.indexOf("http") === 0) {
            const gid = (u.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || [])[1];
            if (/drive\.google\.com/.test(u) && gid) {
                try {
                    const chtml = await getText("https://drive.usercontent.google.com/download?id=" + gid + "&export=download", { "Referer": "https://drive.google.com/" });
                    const action = (chtml.match(/action="([^"]+)"/) || [])[1] || "";
                    const fields = [];
                    const fr = /name="([^"]+)"\s+value="([^"]*)"/g;
                    let fm;
                    while ((fm = fr.exec(chtml))) fields.push(fm[1] + "=" + encodeURIComponent(fm[2]).replace(/%20/g, "+"));
                    if (action && fields.length) direct.push(action + "?" + fields.join("&"));
                } catch (e) {}
                if (!direct.length) direct.push("https://drive.google.com/uc?export=download&id=" + gid);
            } else {
                direct.push(u);
            }
        }
        return { host: "GDFlix", urls: direct, instant: instant };
    }


    // ── dyarlinks.net (Dec 2026): a mirror index. Its /go/<code> buttons 302 to the real
    //    file host (gofile.io, send.cm, pixeldrain.com, buzzheavier.com, fpgo.xyz …).
    //    Each host is resolved to a direct file URL below.
    async function dyarlinksMirrors(pageUrl) {
        const html = await getText(pageUrl, { "Referer": "https://dyarlinks.net/" });
        const out = [];
        (html.match(/data-go="(https:\/\/dyarlinks\.net\/go\/[A-Za-z0-9]+)"/g) || []).forEach(function (m) {
            const u = (m.match(/data-go="([^"]+)"/) || [])[1];
            if (u && out.indexOf(u) < 0) out.push(u);
        });
        return out;
    }
    async function followGo(goUrl) {
        try {
            const r = await withTimeout(http_get(goUrl, { "User-Agent": UA, "Referer": "https://dyarlinks.net/" }), 15000);
            return String((r && (r.finalUrl || r.url)) || "");
        } catch (e) { return ""; }
    }
    // gofile.io: /d/<id> -> the contents API needs a website token; a guest account
    // (POST /accounts) hands one out, and the returned tree carries direct links
    // (store*.gofile.io/download/web/<id>/<name>).
    async function resolveGofile(pageUrl) {
        const id = (String(pageUrl).match(/gofile\.io\/d\/([A-Za-z0-9]+)/) || [])[1];
        if (!id) return [];
        const out = [];
        let tok = "";
        try {
            const r = await withTimeout(http_post("https://api.gofile.io/accounts", { "User-Agent": UA, "Content-Type": "application/json" }, "{}"), 15000);
            const j = JSON.parse((r && r.body) || "{}");
            tok = (j && j.data && j.data.token) || "";
        } catch (e) {}
        if (!tok) return [];
        try {
            const r = await withTimeout(http_get("https://api.gofile.io/contents/" + id + "?wt=" + encodeURIComponent(tok),
                { "User-Agent": UA, "Authorization": "Bearer " + tok }), 20000);
            const j = JSON.parse((r && r.body) || "{}");
            const walk = function (o) {
                if (!o || typeof o !== "object") return;
                Object.keys(o).forEach(function (k) {
                    const v = o[k];
                    if (typeof v === "string") { if (/^https?:\/\//.test(v) && /gofile\.io\/download|\/download\/web\//i.test(v)) out.push(v); }
                    else walk(v);
                });
            };
            walk(j);
        } catch (e) {}
        return out;
    }
    // send.cm: /<code> -> the page's own form posts to /download with the file id
    async function resolveSendcm(pageUrl) {
        const code = (String(pageUrl).match(/send\.cm\/([A-Za-z0-9]+)/) || [])[1];
        if (!code) return [];
        try {
            const r = await withTimeout(http_get("https://send.cm/" + code, { "User-Agent": UA }), 15000);
            const html = (r && r.body) || "";
            const srv = (html.match(/https:\/\/[a-z0-9-]*\.send\.cm\/[^"'\s<>]+/) || [])[0] || "";
            const action = (html.match(/<form[^>]+action="([^"]+)"/i) || [])[1] || "/download";
            const id = (html.match(/name="id"[^>]*value="([^"]+)"/i) || html.match(/\/file\/([A-Za-z0-9]+)/) || [])[1] || code;
            const u = "https://send.cm" + action.replace(/^https?:\/\/[^\/]+/, "") + (action.indexOf("?") < 0 ? "?" : "&") + "id=" + encodeURIComponent(id) + "&json=true";
            const r2 = await withTimeout(http_get(u, { "User-Agent": UA, "Referer": "https://send.cm/" + code }), 15000);
            let j = {}; try { j = JSON.parse((r2 && r2.body) || "{}"); } catch (e) {}
            const out = [];
            if (j && typeof j.url === "string" && /^https?:\/\//.test(j.url)) out.push(j.url);
            if (!out.length) (html.match(/https:\/\/[a-z0-9-]+\.send\.cm\/[^"'\s<>]*\?download[^"'\s<>]*/i) || []).forEach(function (x) { out.push(x.replace(/&amp;/g, "&")); });
            return out;
        } catch (e) { return []; }
    }
    // pixeldrain.com/u/<id> -> /api/file/<id>?download (no Range support, so never probed)
    function resolvePixeldrain(pageUrl) {
        const id = (String(pageUrl).match(/pixeldrain\.com\/u\/([A-Za-z0-9]+)/) || [])[1];
        return id ? ["https://pixeldrain.com/api/file/" + id + "?download"] : [];
    }
    // buzzheavier.com/<id> -> the download button hits /<id>/download
    async function resolveBuzzheavier(pageUrl) {
        const id = (String(pageUrl).match(/buzzheavier\.com\/([A-Za-z0-9]+)/) || [])[1];
        if (!id) return [];
        try {
            const r = await withTimeout(http_get("https://buzzheavier.com/" + id, { "User-Agent": UA }), 15000);
            const html = (r && r.body) || "";
            const out = [];
            (html.match(/href="([^"]*\/download[^"]*)"/gi) || []).forEach(function (m) {
                const u = (m.match(/href="([^"]+)"/) || [])[1].replace(/&amp;/g, "&");
                if (out.indexOf(u) < 0) out.push(/^https?:/.test(u) ? u : "https://buzzheavier.com" + u);
            });
            if (!out.length) out.push("https://buzzheavier.com/" + id + "/download");
            return out;
        } catch (e) { return []; }
    }
    // fpgo.xyz/file/<id> is filepress: the direct link comes from its ?type=1 API
    async function resolveFilepress(pageUrl) {
        const id = (String(pageUrl).match(/\/file\/([A-Za-z0-9]+)/) || [])[1] || (String(pageUrl).match(/[?&]id=([A-Za-z0-9]+)/) || [])[1];
        if (!id) return [];
        const host = (String(pageUrl).match(/^https?:\/\/([^\/]+)/) || [])[1] || "fpgo.xyz";
        try {
            const r = await withTimeout(http_get("https://" + host + "/api/file/" + id + "?type=1", { "User-Agent": UA, "Referer": pageUrl }), 15000);
            const j = JSON.parse((r && r.body) || "{}");
            const u = j && (j.direct_link || j.directLink || (j.data && j.data.direct_link));
            return u && /^https?:/.test(u) ? [u] : [];
        } catch (e) { return []; }
    }
    async function resolveDyarlinks(pageUrl) {
        const urls = [];
        const mirrors = await dyarlinksMirrors(pageUrl);
        const finals = await Promise.all(mirrors.slice(0, 5).map(followGo));
        for (const f of finals) {
            if (!f) continue;
            let got = [];
            if (/gofile\.io/.test(f)) got = await resolveGofile(f);
            else if (/send\.cm/.test(f)) got = await resolveSendcm(f);
            else if (/pixeldrain\.com/.test(f)) got = resolvePixeldrain(f);
            else if (/buzzheavier\.com/.test(f)) got = await resolveBuzzheavier(f);
            else if (/\/file\//.test(f)) got = await resolveFilepress(f);
            else if (/\.(mp4|mkv|m4v)(\?|$)/i.test(f)) got = [f];
            got.forEach(function (u) { u = String(u).replace(/&amp;/g, "&"); if (urls.indexOf(u) < 0) urls.push(u); });
        }
        return urls;
    }

    async function resolveHost(url) {
        try {
            if (/hubcloud\./.test(url)) return { host: "HubCloud", urls: await resolveHubcloud(url), instant: [] };
            if (/gdflix\./.test(url))  return await resolveGdflix(url);
            if (/dyarlinks\./.test(url)) return { host: "Dyarlinks", urls: await resolveDyarlinks(url), instant: [] };
            if (/gofile\.io/.test(url)) return { host: "Gofile", urls: await resolveGofile(url), instant: [] };
            if (/send\.(cm|now)/.test(url)) return { host: "Send", urls: await resolveSendcm(url.replace("send.now", "send.cm")), instant: [] };
            if (/pixeldrain\.com/.test(url)) return { host: "PixelDrain", urls: resolvePixeldrain(url), instant: [] };
            if (/buzzheavier\.com/.test(url)) return { host: "Buzzheavier", urls: await resolveBuzzheavier(url), instant: [] };
            if (/gdmirrorbot\.nl/.test(url)) {
                const gid = (String(url).match(/gdmirrorbot\.nl\/file\/([A-Za-z0-9_-]+)/) || [])[1];
                return { host: "GDMirror", urls: gid ? ["https://gdmirrorbot.nl/download?id=" + gid] : [], instant: [] };
            }
            if (/drivehub\./.test(url)) {
                // new3.drivehub.dad/file/<id> — a plain Google Drive wrapper page
                const r = await withTimeout(http_get(url, { "User-Agent": UA, "Referer": SITE + "/" }), 15000);
                const html = (r && r.body) || "";
                const gid = (html.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?[^"']*id=)([A-Za-z0-9_-]{20,})/) || [])[1];
                return { host: "DriveHub", urls: gid ? ["https://drive.google.com/uc?export=download&id=" + gid] : [], instant: [] };
            }
        } catch (e) {}
        return { host: "", urls: [], instant: [] };
    }

    // ─────────────────────── catalog: home ────────────────────────

    async function getHome(cb) {
        try {
            const sections = [
                { title: "Latest Dramas",              qs: "per_page=24" },
                { title: "Korean Dramas in Hindi/Urdu", qs: "per_page=24&categories=7" },
                { title: "Chinese Dramas in Hindi/Urdu", qs: "per_page=24&categories=14" },
                { title: "Turkish Dramas in Urdu/Hindi", qs: "per_page=24&categories=11" },
                { title: "Korean Movies in Hindi",      qs: "per_page=24&categories=3149" },
                { title: "Anime in Hindi",              qs: "per_page=24&categories=37" }
            ];
            const res = await Promise.all([
                Promise.all(sections.map(function (s) { return wpPosts(s.qs); })),
                homeCards().catch(function () { return []; })
            ]);
            const settled = res[0], cards = res[1];
            const home = {};
            for (let i = 0; i < sections.length; i++) {
                const items = (settled[i] || []).map(wpToItem).filter(function (x) { return !!x; });
                if (items.length) home[sections[i].title] = items;
            }
            if (!home["Latest Dramas"] && cards.length) {
                // origin too slow for the API: show what the cached home page lists
                const latest = cards.filter(function (c) { return c.poster; }).map(cardToItem).filter(function (x) { return !!x; });
                const more = cards.filter(function (c) { return !c.poster; }).map(cardToItem).filter(function (x) { return !!x; });
                const ordered = {};
                if (latest.length) ordered["Latest Dramas"] = latest;
                Object.keys(home).forEach(function (k) { ordered[k] = home[k]; });
                if (more.length) ordered["More Dramas"] = more;
                Object.keys(home).forEach(function (k) { delete home[k]; });
                Object.keys(ordered).forEach(function (k) { home[k] = ordered[k]; });
            }
            if (!Object.keys(home).length) {
                return cb({ success: false, errorCode: "SITE_SLOW", message: "KDramaMaza's server is not responding right now (it is overloaded). Please try again in a few minutes." });
            }
            cb({ success: true, data: home });
        } catch (e) {
            cb({ success: false, errorCode: "HOME_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────── catalog: search ───────────────────────

    async function search(query, cb) {
        try {
            if (!query || !String(query).trim()) return cb({ success: true, data: [] });
            const q = String(query).trim();
            const posts = await wpPosts("per_page=24&search=" + encodeURIComponent(q));
            if (!posts.failed) return cb({ success: true, data: posts.map(wpToItem).filter(function (x) { return !!x; }) });
            // the site's search timed out: match against the dramas on the (cached) home page
            const words = q.toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length > 1; });
            const cards = await homeCards().catch(function () { return []; });
            const hits = cards.filter(function (c) {
                const t = c.raw.toLowerCase();
                return words.length && words.every(function (w) { return t.indexOf(w) >= 0; });
            }).map(cardToItem).filter(function (x) { return !!x; });
            if (hits.length) return cb({ success: true, data: hits });
            cb({ success: false, errorCode: "SITE_SLOW", message: "KDramaMaza's search is not responding right now (the site is overloaded). Please try again in a minute." });
        } catch (e) {
            cb({ success: false, errorCode: "SEARCH_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────── detail + episodes ─────────────────────

    // post HTML -> the "All Episodes Wise" archives url on kdramasmaza.com.pk
    function findHubUrl(postHtml) {
        // button whose text mentions episodes: <button onclick="window.location.href='URL'" ...>All Episodes Wise</button>
        let m = postHtml.match(/onclick=["']window\.location\.href='([^']+)'["'][^>]*>[^<]*Episode/i);
        if (m && m[1]) return m[1];
        // any archives link as fallback (Dec 2026: the hub sits on kdramasmaza.com.pk, the
        // post pages are on kdramasmaza.net - the link itself is absolute, so take any host)
        m = postHtml.match(/https?:\/\/kdramasmaza\.[a-z.]+\/archives\/(\d+)/i);
        return m ? m[0] : null;
    }

    // archives HTML -> [{ no: 1, name: "Episode 01", links: [file-host urls] }]
    // Dec 2026 markup: each block is <h2>Episode 03</h2> (or "All Episode 01-07 720p(3.4GB)") followed by
    // gofile.io / send.cm / pixeldrain.com / gdmirrorbot.nl / dyarlinks.net / hubcloud links.
    // The old <div class="episode-row"> markup is kept as a fallback.
    function decodeURIComponentSafe(u) { try { return decodeURIComponent(u); } catch (e) { return u; } }
    var HOST_RE = /^(https?:\/\/(?:[a-z0-9.-]+\.)?(?:gofile\.io|send\.cm|send\.now|pixeldrain\.com|gdmirrorbot\.nl|buzzheavier\.com|dyarlinks\.net|drivehub\.dad|hubcloud\.[a-z]+|gdflix\.[a-z]+))\//i;
    function parseEpisodeRows(html) {
        const rows = [];
        const seen = {};
        const add = function (label, links) {
            const no = (String(label).match(/(?:episode|ep)\s*0*([0-9]{1,4})/i) || [])[1];
            const key = no ? "n" + parseInt(no, 10) : "p" + label;
            if (seen[key]) return;
            seen[key] = 1;
            rows.push({
                no: no ? parseInt(no, 10) : rows.length + 1,
                name: no ? "Episode " + String(parseInt(no, 10)).padStart(2, "0") : String(label || "File " + (rows.length + 1)).slice(0, 60),
                links: links
            });
        };
        // current markup: <h2|h3>label</h2> then links until the next heading
        const parts = String(html).split(/<h[23][^>]*>\s*([\s\S]*?)\s*<\/h[23]>/i);
        if (parts.length > 1) {
            for (let i = 1; i < parts.length; i += 2) {
                const label = stripTags(parts[i]);
                const seg = parts[i + 1] || "";
                if (!/episode|pack|complete|season|movie/i.test(label) && !HOST_RE.test((seg.match(/href=["']([^"']+)/i) || [])[1] || "")) continue;
                const links = [];
                const lr = /href=["'](https?:\/\/[^"']+)["']/gi;
                let lm;
                while ((lm = lr.exec(seg))) {
                    const u = decodeURIComponentSafe(lm[1].replace(/&amp;/g, "&"));
                    if (HOST_RE.test(u) && links.indexOf(u) < 0) links.push(u);
                }
                if (links.length) add(label, links);
            }
        }
        if (rows.length) return rows;
        // old markup fallback
        const re = /<div class="episode-row">([\s\S]*?)<\/div>/g;
        let m;
        while ((m = re.exec(html))) {
            const seg = m[1];
            const no = (seg.match(/ep-no[^>]*>\s*Episode\s*0*([0-9]+)/i) || [])[1];
            const packLabel = no ? '' : ((seg.match(/ep-no[^>]*>([^<]{1,60})</i) || [])[1] || '').trim();
            const links = [];
            const lr = /href=["'](https?:\/\/[^"']+)[\"']/gi;
            let lm;
            while ((lm = lr.exec(seg))) {
                const u = lm[1].replace(/&amp;/g, "&");
                if (HOST_RE.test(u) && links.indexOf(u) < 0) links.push(u);
            }
            if (links.length) add(no ? "Episode " + no : packLabel, links);
        }
        return rows;
    }

    async function load(url, cb) {
        try {
            let p;
            try { p = JSON.parse(url); } catch (e) { p = null; }
            const link = p && p.link;
            if (!link) return cb({ success: false, errorCode: "BAD_URL", message: "Unrecognized KDramaMaza url" });

            const html = await getText(link, { "Referer": SITE + "/" });
            if (!html) return cb({ success: false, errorCode: "NOT_FOUND", message: "Drama page unavailable" });

            const pt = parseTitle((html.match(/<title>([^<]*)<\/title>/) || [])[1] ||
                                  (html.match(/property=["']og:title["']\s+content=["']([^"']+)["']/) || [])[1] || "Drama");
            const title = pt.name;
            const poster = ((html.match(/property=["']og:image["']\s+content=["']([^"']+)["']/) || [])[1] || "").replace(/&amp;/g, "&");
            // description: first paragraphs of entry-content before the "Title:" infobox
            let desc = stripTags((html.match(/property=["']og:description["']\s+content=["']([^"']*)["']/) ||
                                  html.match(/name=["']description["']\s+content=["']([^"']*)["']/) || [])[1] || "");
            const ec = desc ? -1 : html.indexOf("entry-content");
            if (ec > 0) {
                const seg = html.slice(ec, ec + 6000);
                const paras = seg.match(/<p>([\s\S]*?)<\/p>/g) || [];
                for (let i = 0; i < paras.length; i++) {
                    const t = stripTags(paras[i]);
                    if (t.length > 60) { desc = t.slice(0, 700); break; }
                }
            }

            const hubUrl = findHubUrl(html);
            if (!hubUrl) return cb({ success: false, errorCode: "NO_EPISODES", message: "No episode list found for this drama yet." });

            const archHtml = await getText(hubUrl, { "Referer": SITE + "/" });
            const rows = parseEpisodeRows(archHtml);
            if (!rows.length) return cb({ success: false, errorCode: "NO_EPISODES", message: "Episode list is empty for this drama." });

            const episodes = rows.map(function (r) {
                return mkEpisode({
                    name: r.name,
                    url: JSON.stringify({ links: r.links, ep: r.no, title: title }),
                    season: 1,
                    episode: r.no,
                    posterUrl: poster,
                    description: title + " — " + r.name
                });
            });

            const item = mkItem({
                title: title,
                url: JSON.stringify({ link: link }),
                posterUrl: poster,
                bannerUrl: poster,
                type: "tv",
                description: [desc, metaLine(pt)].filter(Boolean).join("\n\n"),
                episodes: episodes
            });
            cb({ success: true, data: item });
        } catch (e) {
            cb({ success: false, errorCode: "DETAIL_ERROR", message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────── streams ───────────────────────────────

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

    async function loadStreams(url, cb) {
        try {
            let p;
            try { p = JSON.parse(url); } catch (e) { p = null; }
            const links = (p && p.links) || [];
            if (!links.length) return cb({ success: false, errorCode: "BAD_URL", message: "No host links on this episode" });

            // Resolve every host in parallel (HubCloud + GDFlix chains at
            // once) — sequential resolution was the slow path.
            const ordered = links.slice().sort(function (a, b) {
                return (/hubcloud/.test(b) ? 1 : 0) - (/hubcloud/.test(a) ? 1 : 0);
            });
            const results = await Promise.all(ordered.map(function (u) {
                return resolveHost(u).catch(function () { return { host: "", urls: [], instant: [] }; });
            }));

            const streams = [];
            const seen = {};
            function pushStream(label, u, ref) {
                const key = String(u).split("?")[0];
                if (!u || seen[key]) return;
                seen[key] = 1;
                if (streams.length >= 8) return;
                const q = qualityFromName(u) || "";
                streams.push(mkStream({
                    url: u,
                    source: label + (q ? " - " + q : ""),
                    quality: q || "auto",
                    headers: { "User-Agent": UA }
                }));
            }
            // order: HubCloud, GDFlix instant (fastest direct), GDFlix direct
            for (let i = 0; i < results.length; i++) {
                const res = results[i];
                if (/hubcloud/i.test(res.host || "")) {
                    for (let j = 0; j < (res.urls || []).length; j++) pushStream(res.host + (j > 0 ? " #" + (j + 1) : ""), res.urls[j]);
                }
            }
            for (let i = 0; i < results.length; i++) {
                const res = results[i];
                if (/gdflix/i.test(res.host || "")) {
                    for (let j = 0; j < (res.instant || []).length; j++) pushStream(res.host + " - Instant", res.instant[j]);
                    for (let j = 0; j < (res.urls || []).length; j++) pushStream(res.host + (j > 0 ? " #" + (j + 1) : ""), res.urls[j]);
                } else if (res.host && !/hubcloud/i.test(res.host)) {
                    for (let j = 0; j < (res.instant || []).length; j++) pushStream(res.host + " - Instant", res.instant[j]);
                    for (let j = 0; j < (res.urls || []).length; j++) pushStream(res.host + (j > 0 ? " #" + (j + 1) : ""), res.urls[j]);
                }
            }
            if (!streams.length) {
                return cb({
                    success: false,
                    errorCode: "NO_STREAMS",
                    message: "Could not resolve a direct file for this episode right now - try again or pick another episode."
                });
            }
            const verified = await verifyStreams(streams, 3);
            if (!verified.length) {
                return cb({ success: false, errorCode: "NO_STREAMS", message: "This episode's file servers are offline right now - try again later or pick another episode." });
            }
            cb({ success: true, data: verified });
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

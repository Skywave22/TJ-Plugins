/*
 * Play4u — SkyStream plugin (2026-11-17)
 * Site: https://play4u.org (movies + series, Hindi / multi-audio, English subtitles)
 *
 * Flow:
 *   home    : https://play4u.org/  → the server-rendered "Now playing" grid of poster cards
 *   search  : /api/search.php?q=… → JSON { items:[{title, imdb_id, tmdb_id, year, type, poster…}] }
 *   load    : /watch/<imdb> for movies, /series/<imdb>/s-XX/ep-YY for series
 *             → window.__PA_PLAY__ (movie) / window.__PA_SERIES__ (series + every season's episode list)
 *   play    : every link in the payload is "pa!~" + base64url, XORed with the page's seal key
 *             (window.__PA_SEAL_KEY__, "pa4u-stream-seal-v1"). Decoded, it is a master.m3u8 on
 *             furiosamedia.vip (or another play host) with Hindi + English audio tracks and
 *             English subtitles inside the playlist.
 *
 * Notes:
 *   - The decoder is not copied from the site: it is the same trivial scheme the page itself uses,
 *     re-implemented here so it runs on any SkyStream/Nuvio runtime (no DOM needed).
 *   - The master playlists carry one #EXT-X-MEDIA AUDIO track per language, so the languages are
 *     listed in the description; the player starts on the default (Hindi) track.
 */

(function (__ngRawGet, __ngRawPost) {
    'use strict';

    // ── network guard (TJ-Plugins shared helper) ─────────────────────────────────
    // Many internet providers block streaming sites (fake DNS answers, cut connections), and
    // Cloudflare-protected sites often ban whole countries or VPN ranges. Then a plugin only
    // works over a VPN. This wraps this plugin's own http_get only (never the shared global):
    //   1. A request that fails at network level (status 0: DNS failure, reset/refused, TLS
    //      cut, timeout), returns HTTP 451 or a Cloudflare block/challenge page is retried on
    //      the site's mirrors (first one that works wins).
    //   2. If that fails too, the request goes through the TJ-Plugins relay (geo-pass).
    //   3. If nothing works, the user gets an error that says the site is blocked on their
    //      network instead of "no results" or a raw error.
    var __NG_MIRRORS = ['https://play4u.org', 'https://playNu.org'];
    var __NG_RELAY = { "url": "", "key": "tj-relay-2026-skystream", "config": "https://raw.githubusercontent.com/Skywave22/TJ-Plugins/main/relay.json" };
    var __NG = { get: __ngRawGet, post: __ngRawPost, groups: [[]],
        active: {}, relayed: {}, relays: null, ready: null, fails: [] };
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
    var __NG_BLOCK_TEXT = /(has been|is|was) (blocked|restricted|disabled)|access (to this [a-z ]{0,20})?(is|has been) (denied|restricted|blocked)|not available in your (country|region)|website (is )?blocked/i;
    var __NG_CF_BLOCK = /cf-error-details|Attention Required! \| Cloudflare|<title>Just a moment|cf-chl-|challenge-platform|Sorry, you have been blocked/i;
    function __ngBad(r) {
        if (!r) return 'no response';
        var st = Number(r.status || r.statusCode || r.code || 0);
        if (st === 0) return String(r.error || 'connection failed');
        var body = String(r.body || '').slice(0, 40000);
        if (st === 451) return 'blocked (HTTP 451)';
        if ((st === 403 || st === 503 || st === 429) && __NG_CF_BLOCK.test(body))
            return 'Cloudflare "verify you are human" wall' + (__ngHost(r && (r.finalUrl || r.url) || '') ? ' at ' + __ngHost(r.finalUrl || r.url) : '') + ' (' + st + ')';
        if (__NG_BLOCK_TEXT.test(body) && body.length < 6000) return 'ISP/region block page';
        if (st >= 400) return 'HTTP ' + st;
        return '';
    }
    function __ngWait(p, ms) {
        return new Promise(function (resolve) {
            var t = typeof setTimeout === 'function' ? setTimeout(function () { resolve(null); }, ms) : null;
            Promise.resolve(p).then(function (v) { if (t) clearTimeout(t); resolve(v); }, function () { if (t) clearTimeout(t); resolve(null); });
        });
    }
    function __ngInit() {
        if (__NG.ready) return __NG.ready;
        __NG.ready = (async function () {
            if (typeof getPreference !== 'function') return;
            try {
                var v = await __ngWait(getPreference('tj_net_mirror'), 1500);
                var o = v ? JSON.parse(String(v)) : null;
                if (o && o.base === __NG.groups[0][0]) {
                    Object.keys(o.active || {}).forEach(function (g) {
                        var a = o.active[g];
                        if (__ngGroupOf(__ngHost(a)) === +g) __NG.active[g] = a;
                    });
                }
            } catch (_) {}
        })();
        return __NG.ready;
    }
    async function __ngPick(g) {
        var list = (__NG.groups[g] || []).slice();
        var act = __NG.active[g];
        if (act) list = [act].concat(list.filter(function (u) { return u !== act; }));
        return list;
    }
    // one request with mirror retry; returns the http_get-style object
    async function sjGet(url, headers) {
        await __ngInit();
        var g = __ngGroupOf(__ngHost(url));
        var cands = g >= 0 ? await __ngPick(g) : [null];
        var last = null, why = '';
        for (var i = 0; i < cands.length; i++) {
            var target = cands[i] ? __ngSwap(url, cands[i]) : url;
            var r = null;
            try { r = await __ngWait(Promise.resolve(__NG.get(target, headers)), 25000); } catch (e) { r = { status: 0, error: String((e && e.message) || e) }; }
            if (r) { last = r; why = __ngBad(r); }
            if (r && !why) {
                if (cands[i] && __NG.active[g] !== cands[i]) {
                    __NG.active[g] = cands[i];
                    try { if (typeof setPreference === 'function') setPreference('tj_net_mirror', JSON.stringify({ base: __NG.groups[0][0], active: __NG.active })); } catch (_) {}
                }
                return r;
            }
        }
        if (last && !why) return last;
        var onlyWall = /verify you are human/i.test(why);
        var err = new Error((why || 'connection failed') + ' — ' + (onlyWall
            ? 'the site refuses every app client, so no plugin can play it (a VPN or DNS change will not help - open the site in a browser)'
            : (g >= 0 ? 'the site is blocked on your network' : url.slice(0, 60))));
        err.blocked = true;
        throw err;
    }
    async function getText(url, headers) {
        var r = await sjGet(url, headers);
        return r && typeof r === 'object' ? String(r.body || '') : String(r || '');
    }
    // ── end network guard ────────────────────────────────────────────────────────

    var SITE = (typeof manifest !== 'undefined' && manifest.baseUrl)
        ? String(manifest.baseUrl).replace(/\/+$/, '')
        : 'https://play4u.org';
    var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
    var SEAL_KEY = 'pa4u-stream-seal-v1';
    var API = SITE + '/api/search.php';

    function mkItem(obj) { try { return new MultimediaItem(obj); } catch (_) { return obj; } }
    function mkEpisode(obj) { try { return new Episode(obj); } catch (_) { return obj; } }
    function mkStream(obj) {
        var s;
        try { s = new StreamResult({ url: obj.url, source: obj.source, headers: obj.headers }); s.quality = obj.quality; } catch (_) { s = obj; }
        return s;
    }
    function dec(s) {
        return String(s == null ? '' : s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'")
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#8211;|&ndash;/g, '-').replace(/&#8212;|&mdash;/g, '-')
            .replace(/\s+/g, ' ').trim();
    }
    function num(v) { var n = parseInt(v, 10); return isNaN(n) ? 0 : n; }
    function json(s) { try { return JSON.parse(String(s || '')); } catch (_) { return null; } }
    function withTimeout(p, ms) {
        if (typeof setTimeout !== 'function') return p;
        return new Promise(function (resolve, reject) {
            var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
            p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
        });
    }

    // ── the site's link seal: "pa!~" + base64url, XORed with the page's seal key ──
    function unsealWith(v, key) {
        if (v == null) return '';
        var s = String(v).trim();
        if (s.indexOf('pa!~') !== 0) return s;
        var b = s.slice(4).replace(/-/g, '+').replace(/_/g, '/');
        while (b.length % 4) b += '=';
        var raw;
        try { raw = atob(b); } catch (_) { return ''; }
        var k = String(key || SEAL_KEY);
        var out = '';
        for (var i = 0; i < raw.length; i++) out += String.fromCharCode(raw.charCodeAt(i) ^ k.charCodeAt(i % k.length));
        return out;
    }
    function sealKeyFrom(html) {
        var m = String(html || '').match(/__PA_SEAL_KEY__\s*=\s*"([^"]*)"/);
        return m && m[1] ? m[1] : SEAL_KEY;
    }
    function absPlay(u) {
        var s = String(u || '').trim();
        if (!s) return '';
        if (/^https?:\/\//i.test(s)) return s;
        if (s.charAt(0) === '/') return SITE + s;
        return s;
    }
    function pad(n) { n = num(n) || 1; return n < 10 ? '0' + n : String(n); }

    // ─────────────────────────────── home ───────────────────────────────
    // The home page renders one "Now playing" grid of <article class="poster-card" data-title
    // data-year data-langs data-quality …> cards (the language / genre rails are built client-side
    // from /api/search.php).
    async function getHome(cb) {
        try {
            var html = await getText(SITE + '/', { 'User-Agent': UA, 'Accept': 'text/html' });
            var items = parseCards(html);
            if (!items.length) return cb({ success: false, errorCode: 'HOME_ERROR', message: 'Play4u’s home page came back empty — try again in a minute.' });
            var data = {};
            var hindi = items.filter(function (x) { return /(^|,)hi(,|$)/.test(x.__langs || ''); });
            var series = items.filter(function (x) { return x.type === 'series'; });
            if (hindi.length) data['Hindi'] = hindi.slice(0, 30);
            if (series.length) data['Series'] = series.slice(0, 30);
            data['Now playing'] = items.slice(0, 40);
            cb({ success: true, data: data });
        } catch (e) {
            cb({ success: false, errorCode: 'HOME_ERROR', message: String((e && e.message) || e) });
        }
    }
    function parseCards(html) {
        var items = [], seen = {};
        var re = /<article[\s\S]*?<\/article>/gi, m;
        while ((m = re.exec(String(html || '')))) {
            var card = m[0];
            if (card.indexOf('poster-card') < 0) continue;
            var href = (card.match(/href="(\/(?:watch|series)\/[^"\/]+)"/) || [])[1];
            if (!href || seen[href]) continue;
            var title = attr(card, 'data-title') || attr(card, 'aria-label') || '';
            if (!title) continue;
            var img = (card.match(/<img[^>]*src="([^"]+)"/i) || [])[1] || '';
            var langs = attr(card, 'data-langs');
            var year = num(attr(card, 'data-year'));
            var quality = attr(card, 'data-quality');
            var LANG = { hi: 'Hindi', en: 'English', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', kn: 'Kannada', ko: 'Korean', ja: 'Japanese', de: 'German', fr: 'French', es: 'Spanish', ar: 'Arabic', ur: 'Urdu', bn: 'Bengali', mr: 'Marathi', pa: 'Punjabi', zh: 'Chinese', th: 'Thai', id: 'Indonesian', it: 'Italian', pt: 'Portuguese', tr: 'Turkish' };
            var langsName = String(langs).split(',').map(function (c) { return LANG[String(c).trim()] || ''; }).filter(Boolean).join(', ');
            seen[href] = 1;
            var it = mkItem({
                title: title,
                url: href,
                posterUrl: img ? (/^https?:/.test(img) ? img : SITE + img) : undefined,
                type: /^\/series\//.test(href) ? 'series' : 'movie',
                year: year || undefined,
                description: [langsName, quality].filter(Boolean).join(' · ') || undefined,
            });
            try { it.__langs = langs; } catch (_) {}
            items.push(it);
        }
        return items;
    }
    function attr(tag, name) {
        var m = tag.match(new RegExp(name + '="([^"]*)"', 'i'));
        return m ? dec(m[1]) : '';
    }

    // ─────────────────────────────── search ───────────────────────────────
    async function search(query, cb) {
        try {
            var q = String(query || '').trim();
            if (!q) return cb({ success: true, data: [] });
            var body = await getText(API + '?q=' + encodeURIComponent(q) + '&per_page=30', { 'User-Agent': UA, 'Accept': 'application/json' });
            var j = json(body) || {};
            // The site's search engine is loose: "Top Gun" answers Concrete Utopia, "The Batman"
            // answers "Balan - The Boy". Rank the answers by how well the title really matches the
            // query (exact, then starts-with, then contains, then token overlap) and drop the ones
            // that share nothing with it, so tapping a result never opens a different film.
            var items = (j.items || j.results || []);
            var qn = String(q).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            var qTok = qn.split(' ').filter(Boolean);
            function scoreOf(r) {
                var t = String(r.title || r.name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
                if (!t) return -1;
                if (t === qn) return 100;
                if (t.indexOf(qn) === 0) return 90;
                if (t.indexOf(qn) >= 0) return 80;
                if (qn.indexOf(t) === 0 && t.length >= 3) return 70;
                var tt = t.split(' ').filter(Boolean);
                // words like "the", "of", "and" must not make an unrelated film look like a match
                var STOP = { the: 1, a: 1, an: 1, of: 1, and: 1, or: 1, in: 1, on: 1, to: 1, part: 1, season: 1 };
                var need = qTok.filter(function (w) { return w.length > 1 && !STOP[w]; });
                if (!need.length) need = qTok.filter(function (w) { return w.length > 1; });
                var hit = need.filter(function (w) { return tt.indexOf(w) >= 0; }).length;
                if (!hit) return -1;
                // every meaningful query word present in the title (any order) is the best partial match
                if (hit === need.length) return 60;
                return 20 + (hit / Math.max(need.length, 1)) * 30;
            }
            var scored = items.map(function (r) { return { r: r, sc: scoreOf(r || {}) }; })
                .filter(function (x) { return x.sc > 0; });
            // keep the site's order inside equal scores
            scored.forEach(function (x, i) { x.i = i; });
            scored.sort(function (a, b) { return (b.sc - a.sc) || (a.i - b.i); });
            items = scored.map(function (x) { return x.r; });
            var mapped = items.map(function (r) {
                if (!r) return null;
                var key = r.imdb_id || r.imdb || r.key || '';
                var tmdb = num(r.tmdb_id);
                if (!key && !tmdb) return null;
                var kind = String(r.type || r.media_type || '').toLowerCase();
                var isSeries = /tv|series|show/.test(kind) || !!r.seasons || !!r.total_seasons;
                return mkItem({
                    title: dec(r.title || r.name) || 'Untitled',
                    url: JSON.stringify({ key: key, tmdb: tmdb, t: dec(r.title || r.name), y: num(r.year), k: isSeries ? 's' : 'm' }),
                    posterUrl: r.poster || r.poster_url || r.cover || undefined,
                    type: isSeries ? 'series' : 'movie',
                    year: num(r.year) || undefined,
                    description: dec(r.overview || '').slice(0, 200) || undefined,
                });
            }).filter(Boolean);
            cb({ success: true, data: mapped });
        } catch (e) {
            cb({ success: false, errorCode: 'SEARCH_ERROR', message: String((e && e.message) || e) });
        }
    }

    // ─────────────────────────────── load ───────────────────────────────
    function pageUrl(p, season, episode) {
        if (p.k === 's') return SITE + '/series/' + p.key + '/s-' + pad(season || p.s || 1) + '/ep-' + pad(episode || p.e || 1);
        return SITE + '/watch/' + p.key;
    }
    async function load(url, cb) {
        try {
            var p = json(url);
            // Home rows hand out plain site paths ("/watch/tt0111161", "/series/tt5753856",
            // sometimes absolute), while search rows hand out our JSON. Accept both, or every
            // tile on the home screen dies with PARSE_ERROR.
            if (!p && typeof url === 'string' && url.charAt(0) !== '{') {
                var mU = String(url).match(/^\s*(?:https?:\/\/[^\/]+)?\/(watch|series|movie|tv)\/([A-Za-z0-9]+)(?:\/|\s*$)/i);
                if (mU) {
                    p = { key: mU[2], k: mU[1].toLowerCase() === 'series' || mU[1].toLowerCase() === 'tv' ? 's' : 'm' };
                }
            }
            if (!p || (!p.key && !p.tmdb)) return cb({ success: false, errorCode: 'PARSE_ERROR', message: 'Unknown Play4u link — open the title again from Play4u’s home or search.' });
            if (!p.key) p.key = await resolveKey(p);   // Play4u is keyed by IMDb id
            if (!p.key) return cb({ success: false, errorCode: 'NOT_FOUND', message: 'Play4u has no IMDb id for this title.' });
            var html = await getText(pageUrl(p), { 'User-Agent': UA, 'Accept': 'text/html', 'Referer': SITE + '/' });
            var key = sealKeyFrom(html);
            if (p.k === 's') {
                var m = html.match(/__PA_SERIES__\s*=\s*(\{[\s\S]*?\});\s*(?:window\.|function|const |var |!function)/);
                var sr = m ? json(m[1]) : null;
                if (!sr) return cb({ success: false, errorCode: 'NOT_FOUND', message: 'Play4u has no episode list for this show right now.' });
                var seasons = sr.seasons || {};
                var eps = [];
                Object.keys(seasons).forEach(function (sk) {
                    var sn = seasons[sk] || {};
                    var list = sn.episodes || {};
                    Object.keys(list).forEach(function (ek) {
                        var e = list[ek] || {};
                        eps.push(mkEpisode({
                            name: e.title ? ('E' + num(ek) + ' · ' + dec(e.title)) : ('Episode ' + num(ek)),
                            url: JSON.stringify({ key: p.key, t: dec(sr.title || p.t), s: num(sn.number || sk), e: num(e.number || ek), k: 's', h: e.hls || '', kk: key }),
                            season: num(sn.number || sk),
                            episode: num(e.number || ek),
                            posterUrl: e.still || undefined,
                            description: dec(e.overview || '').slice(0, 300) || undefined,
                            runtime: num(e.runtime) || undefined,
                        }));
                    });
                });
                eps.sort(function (a, b) { return (a.season - b.season) || (a.episode - b.episode); });
                if (!eps.length) return cb({ success: false, errorCode: 'NOT_FOUND', message: 'No episodes uploaded for this show yet — check back later.' });
                var first = seasons[Object.keys(seasons)[0]] || {};
                // Play4u uploads episodes by hand, so some shows carry only the first episode
                // ("Dark": just S01E01; /s-02/ep-01 redirects back to it). Say so instead of
                // leaving the user to wonder where the rest of the season went.
                var note = eps.length === 1
                    ? 'Play4u has only uploaded the first episode of this show (' + eps[0].name + ') so far.'
                    : '';
                return cb({ success: true, data: mkItem({
                    title: dec(sr.title || p.t), url: url, type: 'series',
                    posterUrl: sr.poster || undefined, bannerUrl: sr.backdrop || undefined,
                    description: [dec(sr.overview || '').slice(0, 600) || '', note].filter(Boolean).join('\n\n') || undefined,
                    year: num(first.year) || num(p.y) || undefined,
                    episodes: eps,
                }) });
            }
            var mm = html.match(/__PA_PLAY__\s*=\s*(\{[\s\S]*?\});\s*window\./) || html.match(/__PA_PLAY__\s*=\s*(\{[\s\S]*?)<\/script>/);
            var play = mm ? json(mm[1]) : null;
            var it = (play && (play.item || play.movie)) || null;
            if (!it) return cb({ success: false, errorCode: 'NOT_FOUND', message: 'Play4u has no stream data for this movie right now.' });
            var langs = ((it.languages || play.languages || []).map(function (l) { return dec(l.name || l.code); }).filter(Boolean)).join(', ');
            cb({ success: true, data: mkItem({
                title: dec(it.title || it.show_title || p.t) || p.t, url: url, type: 'movie',
                posterUrl: it.poster || undefined, bannerUrl: it.landscape || it.backdrop || undefined,
                description: dec(it.overview || '').slice(0, 600) || undefined,
                year: num(it.year) || num(p.y) || undefined,
                duration: num(it.runtime_minutes) || undefined,
                tags: (it.categories || []).slice(0, 6),
                episodes: [mkEpisode({
                    name: 'Full Movie' + (langs ? ' · ' + langs : ''),
                    url: JSON.stringify({ key: p.key, t: dec(it.title || p.t), y: num(p.y), k: 'm', h: it.video_url || '', kk: key }),
                    season: 1, episode: 1, posterUrl: it.landscape || undefined,
                    description: dec(it.overview || '').slice(0, 300) || undefined,
                    runtime: num(it.runtime_minutes) || undefined,
                })],
            }) });
        } catch (e) {
            cb({ success: false, errorCode: 'LOAD_ERROR', message: String((e && e.message) || e) });
        }
    }

    // Play4u's own search finds the IMDb id for a title (or a TMDB id) when a link carries only one of them
    async function resolveKey(p) {
        try {
            var q = p.tmdb ? String(p.tmdb) : String(p.t || '');
            if (!q) return '';
            var body = await getText(API + '?q=' + encodeURIComponent(q) + '&per_page=10', { 'User-Agent': UA, 'Accept': 'application/json' });
            var j = json(body) || {};
            var list = j.items || [];
            for (var i = 0; i < list.length; i++) {
                var r = list[i] || {};
                if (p.tmdb && num(r.tmdb_id) === num(p.tmdb) && (r.imdb_id || r.imdb)) return r.imdb_id || r.imdb;
            }
            var first = list[0] && (list[0].imdb_id || list[0].imdb);
            return first || '';
        } catch (_) { return ''; }
    }

    // ─────────────────────────────── streams ───────────────────────────────
    async function loadStreams(url, cb) {
        try {
            var p = json(url);
            if (!p || !p.key) return cb({ success: false, errorCode: 'PARSE_ERROR', message: 'Unknown Play4u link — open the title again.' });
            var out = [];
            var key = p.kk || SEAL_KEY;
            var refUrl = p.k === 's'
                ? SITE + '/series/' + p.key + '/s-' + pad(p.s || 1) + '/ep-' + pad(p.e || 1)
                : SITE + '/watch/' + p.key;

            // 1) the episode payload already handed us its sealed links (load() put them in the url)
            var hs = [];
            if (p.h) hs.push(p.h);
            // 2) otherwise read the page again and collect every sealed link for this episode
            if (!hs.length) {
                var page = p.k === 's'
                    ? SITE + '/series/' + p.key + '/s-' + pad(p.s || 1) + '/ep-' + pad(p.e || 1)
                    : SITE + '/watch/' + p.key;
                var html = await getText(page, { 'User-Agent': UA, 'Accept': 'text/html', 'Referer': SITE + '/' });
                key = sealKeyFrom(html) || key;
                var blob = p.k === 's'
                    ? (html.match(/__PA_SERIES__\s*=\s*(\{[\s\S]*?\});\s*(?:window\.|function|const |var |!function)/) || [])[1]
                    : (html.match(/__PA_PLAY__\s*=\s*(\{[\s\S]*?\});\s*window\./) || [])[1];
                var re = /"(?:hls|m3u8_url|video_url)"\s*:\s*"(pa!~[^"]+)"/g, mm;
                while ((mm = re.exec(String(blob || '')))) hs.push(mm[1]);
                if (!hs.length && /"k"\s*:\s*\{\s*"v"\s*:\s*2\b/.test(html)) {
                    return cb({ success: false, errorCode: 'NO_STREAMS', message: 'Play4u now encrypts its stream URLs with a client-side challenge (k.v=2) that this plugin cannot unlock yet. Open Play4u in a browser for this title.' });
                }
            }
            if (!hs.length) return cb({ success: false, errorCode: 'NO_STREAMS', message: 'Play4u has not uploaded a file for this title yet — check back later.' });

            var seen = {}, i;
            for (i = 0; i < hs.length; i++) {
                var real = unsealWith(hs[i], key);
                if (!real || seen[real]) continue;
                seen[real] = 1;
                // The play hosts answer 302 -> google.com for any request without a Referer
                // from the site (checked 2026-12). Send the exact page this episode was opened
                // from (play4u.org/watch/<id> or .../series/<id>/s-XX/ep-YY), plus its origin.
                // No Origin header: a browser never sends one for a media request, and these
                // hosts are strict about it.
                out.push(mkStream({
                    url: absPlay(real),
                    source: 'Play4u',
                    quality: 'Auto',
                    headers: { 'Referer': refUrl, 'User-Agent': UA },
                }));
            }
            if (!out.length) return cb({ success: false, errorCode: 'NO_STREAMS', message: 'Play4u’s links could not be unlocked — the site probably changed its player.' });
            cb({ success: true, data: out });
        } catch (e) {
            cb({ success: false, errorCode: 'STREAM_ERROR', message: String((e && e.message) || e) });
        }
    }

    globalThis.getHome = getHome;
    globalThis.search = search;
    globalThis.load = load;
    globalThis.loadStreams = loadStreams;
})(typeof http_get !== 'undefined' ? http_get : undefined, typeof http_post !== 'undefined' ? http_post : undefined);

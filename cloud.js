// Skyfall.io and its small server (Google Firebase, project skyfall-io): codes to redeem and gift codes to give away
// (KONZEPT_TOKENS.md D, F). Plain REST, no SDK: an anonymous sign-in (kept in localStorage) and Firestore. The rules
// of the database (firebase/firestore.rules) decide what is allowed; this only asks.
// The web config below is public by design (it names the project, it grants nothing).
//
// For the game (scripts/cloud.gd): every call takes a callback that gets one JSON string.
//   SkyCloud.redeem(code, cb)        -> {ok, code, kind, tokens, gems, keys} or {ok: false, why}
//                                       why: bad (not a code), none (no such code), used (all used up), ended,
//                                       mine (you have redeemed it already), own (your own gift code), net
//   SkyCloud.gift(tokens, why, cb)   -> {ok, code} or {ok: false, why}      why of the gift: master, pass
//   SkyCloud.card(json, cb)          -> {ok, png: base64} the picture of a code, to look at and to share
//   SkyCloud.share(code, cb)         -> {ok, how: share | download} the picture, shared or saved
//   SkyCloud.urlCode()               -> a code in the address (?code=XMAS26), or ""
//   SkyCloud.join(by, cb)            -> {ok, had, by}     this player was invited by `by` (once; the server keeps it)
//   SkyCloud.report(min, q, cb)      -> {ok} or {ok: false, why: slow, min, q}   active minutes and quests, in all
//   SkyCloud.friends(cb)             -> {ok, friends: [{id, min, q, made}]}      everybody this player has invited
//   SkyCloud.invite(cb)              -> {ok, url}         the link for a friend
//   SkyCloud.shareLink(url, cb)      -> {ok, how: share | copy}
//   SkyCloud.inviter()               -> who invited this player (from the invite link), or ""
window.SkyCloud = (function () {
	const API_KEY = 'AIzaSyBfx9MJyhXQyE-O-kLeXhy8GGWo9Cknvks';
	const PROJECT = 'skyfall-io';
	const DB = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents';
	const DOC = 'projects/' + PROJECT + '/databases/(default)/documents';
	const STORE = 'sky_cloud';
	const GIFT_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // (no I, O, 0, 1: nobody mixes them up)

	let me = null; // {uid, id, refresh, until}
	try {
		me = JSON.parse(localStorage.getItem(STORE) || 'null');
	} catch (e) {
		me = null;
	}

	function keep() {
		if (window.xpWiped) return; // (deleted: a new one next time)
		try {
			localStorage.setItem(STORE, JSON.stringify(me));
		} catch (e) { /* private mode: a new one next time */ }
	}

	async function post(url, body, form) {
		const r = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
			body: form ? body : JSON.stringify(body),
		});
		return { status: r.status, data: await r.json().catch(() => ({})) };
	}

	// an ID token, fresh: signs up once (anonymously), refreshes when it runs out
	async function token() {
		if (me && me.id && Date.now() < me.until) return me.id;
		if (me && me.refresh) {
			const r = await post('https://securetoken.googleapis.com/v1/token?key=' + API_KEY,
				'grant_type=refresh_token&refresh_token=' + encodeURIComponent(me.refresh), true);
			if (r.status === 200) {
				me = { uid: r.data.user_id, id: r.data.id_token, refresh: r.data.refresh_token, until: Date.now() + (Number(r.data.expires_in) - 120) * 1000 };
				keep();
				return me.id;
			}
		}
		const r = await post('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + API_KEY, { returnSecureToken: true });
		if (r.status !== 200) throw new Error('signup ' + r.status);
		me = { uid: r.data.localId, id: r.data.idToken, refresh: r.data.refreshToken, until: Date.now() + (Number(r.data.expiresIn) - 120) * 1000 };
		keep();
		return me.id;
	}

	async function call(method, path, body) {
		const id = await token();
		const r = await fetch(DB + path, {
			method: method,
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + id },
			body: body ? JSON.stringify(body) : undefined,
		});
		return { status: r.status, data: await r.json().catch(() => ({})) };
	}

	// Firestore's typed values, both ways
	function plain(f) {
		const o = {};
		for (const k in f || {}) {
			const v = f[k];
			if ('integerValue' in v) o[k] = Number(v.integerValue);
			else if ('doubleValue' in v) o[k] = v.doubleValue;
			else if ('stringValue' in v) o[k] = v.stringValue;
			else if ('booleanValue' in v) o[k] = v.booleanValue;
			else if ('timestampValue' in v) o[k] = Date.parse(v.timestampValue);
			else o[k] = null;
		}
		return o;
	}
	function typed(o) {
		const f = {};
		for (const k in o) {
			const v = o[k];
			f[k] = Number.isInteger(v) ? { integerValue: String(v) } : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) };
		}
		return f;
	}

	function clean(code) {
		return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
	}

	async function redeem(raw) {
		const code = clean(raw);
		if (code.length < 3 || code.length > 24) return { ok: false, why: 'bad' };
		const got = await call('GET', '/codes/' + code);
		if (got.status === 404) return { ok: false, why: 'none' };
		if (got.status !== 200) return { ok: false, why: 'net' };
		const c = plain(got.data.fields);
		const mark = code + '_' + me.uid;
		if (c.by && c.by === me.uid) return { ok: false, why: 'own' };
		if (c.until && Date.now() > c.until) return { ok: false, why: 'ended' };
		if (c.used >= c.max) return { ok: false, why: 'used' };
		const mine = await call('GET', '/redeemed/' + mark);
		if (mine.status === 200) return { ok: false, why: 'mine' };
		const r = await call('POST', ':commit', {
			writes: [
				{
					update: { name: DOC + '/codes/' + code, fields: typed({ used: c.used + 1 }) },
					updateMask: { fieldPaths: ['used'] },
					currentDocument: { updateTime: got.data.updateTime },
				},
				{
					update: { name: DOC + '/redeemed/' + mark, fields: typed({ code: code, uid: me.uid }) },
					updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }],
					currentDocument: { exists: false },
				},
			],
		});
		if (r.status === 200) {
			return { ok: true, code: code, kind: c.kind || 'promo', tokens: c.tokens || 0, gems: c.gems || 0, keys: c.keys || 0 };
		}
		// somebody was quicker (the last use), or it has ended in between
		const again = await call('GET', '/codes/' + code);
		const now = again.status === 200 ? plain(again.data.fields) : c;
		if (now.used >= now.max) return { ok: false, why: 'used' };
		if (now.until && Date.now() > now.until) return { ok: false, why: 'ended' };
		return { ok: false, why: r.status >= 500 || r.status === 0 ? 'net' : 'mine' };
	}

	async function gift(tokens, why) {
		await token();
		const maker = await call('GET', '/makers/' + me.uid);
		const n = maker.status === 200 ? plain(maker.data.fields).n + 1 : 1;
		if (maker.status !== 200 && maker.status !== 404) return { ok: false, why: 'net' };
		if (n > 40) return { ok: false, why: 'many' };
		for (let tries = 0; tries < 3; tries++) {
			let code = '';
			const rnd = new Uint32Array(10);
			crypto.getRandomValues(rnd);
			for (let i = 0; i < 10; i++) code += GIFT_ABC[rnd[i] % GIFT_ABC.length];
			const r = await call('POST', ':commit', {
				writes: [
					{
						update: { name: DOC + '/codes/' + code, fields: typed({ kind: 'gift', tokens: tokens, gems: 0, keys: 0, max: 1, used: 0, by: me.uid, why: why, nr: n }) },
						updateTransforms: [{ fieldPath: 'made', setToServerValue: 'REQUEST_TIME' }],
						currentDocument: { exists: false },
					},
					{
						update: { name: DOC + '/makers/' + me.uid, fields: typed({ n: n }) },
						currentDocument: n === 1 ? { exists: false } : { exists: true },
					},
				],
			});
			if (r.status === 200) return { ok: true, code: code };
			if (r.status >= 500 || r.status === 0) return { ok: false, why: 'net' };
		}
		return { ok: false, why: 'net' };
	}

	// --- the card: a picture of a code, in the look of the game, for social media (1080 x 1350) ---
	const pics = {};
	function pic(src) {
		if (!pics[src]) {
			pics[src] = new Promise((ok) => {
				const i = new Image();
				i.onload = () => ok(i);
				i.onerror = () => ok(null);
				i.src = src;
			});
		}
		return pics[src];
	}
	let fontReady = null;
	function font() {
		if (!fontReady) {
			fontReady = (async () => {
				try {
					const f = new FontFace('SkyBlock', 'url(BlockFont.ttf)');
					await f.load();
					document.fonts.add(f);
					return 'SkyBlock';
				} catch (e) {
					return 'monospace';
				}
			})();
		}
		return fontReady;
	}
	function nice(code) {
		return code.length === 10 ? code.slice(0, 5) + '-' + code.slice(5) : code;
	}
	const cards = {}; // code -> canvas

	async function card(info) {
		const W = 1080, H = 1350;
		const c = document.createElement('canvas');
		c.width = W;
		c.height = H;
		const g = c.getContext('2d');
		g.imageSmoothingEnabled = false;
		const F = await font();
		const sky = await pic('loading_sky.png');
		const logo = await pic('logo.png');
		const coin = await pic('token_big.png');
		if (sky) {
			const k = Math.max(W / sky.width, H / sky.height);
			g.drawImage(sky, (W - sky.width * k) / 2, (H - sky.height * k) / 2, sky.width * k, sky.height * k);
		} else {
			g.fillStyle = '#5aa8ff';
			g.fillRect(0, 0, W, H);
		}
		g.fillStyle = 'rgba(8, 10, 30, 0.28)';
		g.fillRect(0, 0, W, H);
		if (logo) {
			const lw = 900, lh = lw * logo.height / logo.width;
			g.drawImage(logo, (W - lw) / 2, 70, lw, lh);
		}
		const text = (s, x, y, px, col, shadow) => {
			g.font = px + 'px ' + F;
			g.textAlign = 'center';
			g.textBaseline = 'middle';
			if (shadow !== false) {
				g.fillStyle = 'rgba(0,0,0,0.55)';
				g.fillText(s, x + px * 0.09, y + px * 0.09);
			}
			g.fillStyle = col;
			g.fillText(s, x, y);
		};
		const box = (x, y, w, h, fill, edge, t) => {
			g.fillStyle = edge;
			g.fillRect(x - t, y - t, w + 2 * t, h + 2 * t);
			g.fillStyle = fill;
			g.fillRect(x, y, w, h);
			g.fillStyle = 'rgba(255,255,255,0.16)';
			g.fillRect(x, y, w, t);
			g.fillStyle = 'rgba(0,0,0,0.22)';
			g.fillRect(x, y + h - t, w, t);
		};
		const head = info.why === 'master' ? 'A GIFT FROM THE MASTER KEY' : info.why === 'pass' ? 'A GIFT FROM THE WINTER PASS' : 'A GIFT FOR YOU';
		box(90, 330, 900, 820, 'rgba(36, 20, 70, 0.92)', '#120a24', 10);
		text(head, W / 2, 400, 40, '#ffd45a');
		if (coin) g.drawImage(coin, W / 2 - 150, 450, 300, 300);
		text('+' + info.tokens + ' TOKENS', W / 2, 800, 84, '#e6d4ff');
		box(170, 880, 740, 150, '#ffd45a', '#7a4f00', 10);
		let px = 96; // (as big as fits into the gold box)
		g.font = px + 'px ' + F;
		while (px > 40 && g.measureText(nice(info.code)).width > 680) {
			px -= 4;
			g.font = px + 'px ' + F;
		}
		text(nice(info.code), W / 2, 958, px, '#2a1600', false);
		text('REDEEM: SETTINGS > REDEEM A CODE', W / 2, 1090, 34, '#ffffff');
		text('ONE USE ONLY', W / 2, 1210, 34, 'rgba(255,255,255,0.8)');
		text('SKYFALL.IO', W / 2, 1290, 46, '#ffffff');
		cards[info.code] = c;
		return c;
	}

	async function share(code) {
		const c = cards[code];
		if (!c) return { ok: false, why: 'none' };
		const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
		const name = 'skyfall-code-' + code + '.png';
		try {
			const file = new File([blob], name, { type: 'image/png' });
			if (navigator.canShare && navigator.canShare({ files: [file] })) {
				await navigator.share({ files: [file], title: 'Skyfall.io', text: 'A gift code for Skyfall.io: ' + nice(code) });
				return { ok: true, how: 'share' };
			}
		} catch (e) {
			if (e && e.name === 'AbortError') return { ok: false, why: 'cancel' };
		}
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = name;
		document.body.appendChild(a);
		a.click();
		setTimeout(() => {
			URL.revokeObjectURL(a.href);
			a.remove();
		}, 2000);
		return { ok: true, how: 'download' };
	}

	// --- friends (KONZEPT_TOKENS.md E2): the invited one reports how much he has played, who invited him reads it ---
	async function join(by) {
		await token();
		const had = await call('GET', '/players/' + me.uid);
		if (had.status === 200) return { ok: true, had: true, by: plain(had.data.fields).by };
		if (had.status !== 404) return { ok: false, why: 'net' };
		const r = await call('POST', ':commit', {
			writes: [{
				update: { name: DOC + '/players/' + me.uid, fields: typed({ by: String(by), min: 0, q: 0 }) },
				updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }, { fieldPath: 'made', setToServerValue: 'REQUEST_TIME' }],
				currentDocument: { exists: false },
			}],
		});
		return r.status === 200 ? { ok: true, had: false, by: String(by) } : { ok: false, why: r.status === 403 ? 'no' : 'net' };
	}

	// so many active minutes and quests in all (they only grow; the rules let them grow no faster than time goes by)
	async function report(min, q) {
		await token();
		const r = await call('POST', ':commit', {
			writes: [{
				update: { name: DOC + '/players/' + me.uid, fields: typed({ min: Math.floor(min), q: Math.floor(q) }) },
				updateMask: { fieldPaths: ['min', 'q'] },
				updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }],
				currentDocument: { exists: true },
			}],
		});
		if (r.status === 200) return { ok: true };
		// too fast for the rules (a clock that runs ahead): what the server has, to go on from there
		const had = await call('GET', '/players/' + me.uid);
		return had.status === 200 ? { ok: false, why: 'slow', min: plain(had.data.fields).min, q: plain(had.data.fields).q } : { ok: false, why: 'net' };
	}

	async function friends() {
		await token();
		const r = await call('POST', ':runQuery', {
			structuredQuery: {
				from: [{ collectionId: 'players' }],
				where: { fieldFilter: { field: { fieldPath: 'by' }, op: 'EQUAL', value: { stringValue: me.uid } } },
				limit: 100,
			},
		});
		if (r.status !== 200) return { ok: false, why: 'net' };
		const list = (Array.isArray(r.data) ? r.data : []).filter((x) => x.document).map((x) => {
			const f = plain(x.document.fields);
			return { id: x.document.name.split('/').pop(), min: f.min || 0, q: f.q || 0, made: f.made || 0 };
		});
		list.sort((a, b) => a.made - b.made);
		return { ok: true, friends: list };
	}

	function sdk() {
		try {
			return window.CGBridge && window.CGBridge.sdk ? window.CGBridge.sdk() : null;
		} catch (e) {
			return null;
		}
	}

	// the link that brings a friend: CrazyGames' own invite link there, this page with ?ref= elsewhere
	async function invite() {
		await token();
		let url = '';
		const s = sdk();
		try {
			if (s && s.environment === 'crazygames' && s.game && s.game.inviteLink) url = s.game.inviteLink({ ref: me.uid });
		} catch (e) { url = ''; }
		if (!url) url = location.origin + location.pathname + '?ref=' + encodeURIComponent(me.uid);
		return { ok: true, url: url, uid: me.uid };
	}

	async function shareLink(url) {
		const text = 'Fight with me in Skyfall.io! We both get rewards when you play.';
		try {
			if (navigator.share && (!navigator.canShare || navigator.canShare({ url }))) {
				await navigator.share({ title: 'Skyfall.io', text: text, url: url });
				return { ok: true, how: 'share' };
			}
		} catch (e) {
			if (e && e.name === 'AbortError') return { ok: false, why: 'cancel' };
		}
		try {
			await navigator.clipboard.writeText(url);
			return { ok: true, how: 'copy' };
		} catch (e) {
			return { ok: false, why: 'copy', url: url };
		}
	}

	function inviter() {
		let by = '';
		const s = sdk();
		try {
			if (s && s.game && s.game.getInviteParam) by = s.game.getInviteParam('ref') || '';
		} catch (e) { by = ''; }
		if (!by) {
			try {
				by = new URLSearchParams(location.search).get('ref') || '';
			} catch (e) { by = ''; }
		}
		return /^[A-Za-z0-9]{6,63}$/.test(by) ? by : '';
	}

	function answer(p, cb) {
		p.then((r) => cb(JSON.stringify(r))).catch((e) => cb(JSON.stringify({ ok: false, why: 'net', err: String(e).slice(0, 120) })));
	}

	return {
		redeem: (code, cb) => answer(redeem(code), cb),
		gift: (tokens, why, cb) => answer(gift(Number(tokens), String(why)), cb),
		card: (json, cb) => answer(card(JSON.parse(json)).then((c) => ({ ok: true, png: c.toDataURL('image/png').split(',')[1] })), cb),
		share: (code, cb) => answer(share(String(code)), cb),
		join: (by, cb) => answer(join(String(by)), cb),
		report: (min, q, cb) => answer(report(Number(min), Number(q)), cb),
		friends: (cb) => answer(friends(), cb),
		invite: (cb) => answer(invite(), cb),
		shareLink: (url, cb) => answer(shareLink(String(url)), cb),
		inviter: () => inviter(),
		uid: () => (me ? me.uid : ''),
		urlCode: () => {
			try {
				return clean(new URLSearchParams(location.search).get('code') || '');
			} catch (e) {
				return '';
			}
		},
	};
})();

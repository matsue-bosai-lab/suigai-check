// 判定ロジック。画面から独立しているので、このファイルだけでテストできる。
(function (root) {
  const KAN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
  // 浸水の区分 band: 0なし 1:0.5m未満 2:0.5-3m 3:3-5m 4:5-10m 5:10m以上。NEED は水につからない最低の階
  const NEED = [1, 1, 2, 3, 5, 7];
  const BAND = ['浸水想定なし', '0.5m未満', '0.5〜3m', '3〜5m', '5〜10m', '10m以上'];
  // ため池ハザードの公式ランク（ReservoirFloodingRiskAttribute_rank）: [区分, 表示, 上限の深さ]
  const POND = [[0, '', 0], [1, '0.5m未満', .5], [2, '0.5〜1m', 1], [2, '1〜2m', 2], [2, '2〜3m', 3], [3, '3〜5m', 5], [4, '5m以上', 6]];
  const LS = { 1: '急傾斜地の崩落', 2: '土石流', 3: '地すべり' };
  const TIER = [
    { key: 'move', name: '立ち退き避難', act: '早めに区域の外へ移動する' },
    { key: 'power', name: '電源と移送の相談', act: '孤立と停電に備え、事前の移送を主治医・機器業者と相談する' },
    { key: 'up', name: '上の階へ移動', act: '浸水しない階へ早めに移る。移れなければ立ち退き' },
    { key: 'stay', name: '孤立への備え', act: '居室は浸水しない想定。水が引くまでの備蓄とケアの中断に備える' },
    { key: 'early', name: '訪問の前倒し', act: '自宅の浸水は浅いか想定なしだが、車で行けなくなるおそれがある。道路がつかる前に訪問と物資の補充を済ませる' },
    { key: 'out', name: '訪問の継続を検討', act: 'このデータでは大きな浸水や土砂災害の想定がない。経路の安全を確かめて訪問を続ける' },
    { key: 'unknown', name: '位置が未確定', act: '住所を直すか、地図で建物を選ぶ' }
  ];
  // 道路の浸水ランク（RiverFloodingRiskAttribute_rankOrg）。2以上=0.3m以上は車が走れなくなるおそれ
  const ROAD = ['浸水想定なし', '0.3m未満', '0.3〜0.5m', '0.5〜1m', '1〜3m', '3〜5m', '5〜10m'];
  // 浸水継続時間（flood_duration_code）。DAYS は備えの目安の日数
  const DUR = ['', '12時間未満', '半日〜1日', '1〜3日', '3日〜1週間', '1〜2週間', '2〜4週間', '4週間以上'], DAYS = [3, 3, 3, 3, 7, 14, 28, 28];
  const band = d => d <= 0 ? 0 : d < .5 ? 1 : d < 3 ? 2 : d < 5 ? 3 : d < 10 ? 4 : 5;

  function decode(s) { // 建物外形。1e-6度単位の差分符号
    const o = []; let i = 0, a = 0, b = 0;
    const n = () => { let r = 0, k = 0, c; do { c = s.charCodeAt(i++) - 63; r |= (c & 31) << k; k += 5 } while (c >= 32); return r & 1 ? ~(r >> 1) : r >> 1 };
    while (i < s.length) { a += n(); b += n(); o.push([35 + a / 1e6, 132 + b / 1e6]) }
    return o;
  }
  // roads.json: [種別, 構造, 計画規模ランク, 最大規模ランク, 土砂, 状態(計画), 状態(最大), 土砂を避けて出られるか, 外形]
  // 状態 0:問題なし 1:0.3m未満 2:0.3m以上 3:家の前は浅いが300m先まで抜ける道がない 9:つながりのデータ不足
  const road = r => ({ l1: r[2], l2: r[3], ls: r[4], s1: r[5], s2: r[6], free: r[7], ring: decode(r[8]) });
  function building(r) {
    const ring = decode(r[9]); let la = 0, lo = 0;
    for (const p of ring) { la += p[0]; lo += p[1] }
    return { id: r[0], h: r[1] / 10, s: r[2], use: r[3], l1: r[4] / 100, l2: r[5] / 100, ls: r[6], rs: r[7], ts: r[8] / 100, ring, ri: r[10] ?? -1, dur: r[11] || 0, col: r[12] || 0, r10: Math.floor((r[13] || 0) / 3), r150: (r[13] || 0) % 3, road: null, lat: la / ring.length, lon: lo / ring.length };
  }
  const dist = (a, b, c, d) => Math.hypot((a - c) * 110950, (b - d) * 90700);

  function norm(s) {
    return String(s || '').normalize('NFKC').replace(/[\s　]/g, '').replace(/[‐‑–—−ー](?=\d)/g, '-')
      .replace(/^(〒?\d{3}-?\d{4})/, '').replace(/^島根県/, '').replace(/^松江市/, '').replace(/^大字/, '')
      .replace(/(\d+)丁目/, (_, n) => (KAN[+n] || n) + '丁目');
  }
  function addressIndex(rows) {
    const m = new Map();
    for (const [t, pts] of rows) {
      const nums = new Map();
      for (const [lat, lon, flag, ns] of pts) for (const n of ns.split(' ')) nums.set(n, { lat, lon, flag });
      m.set(t, nums);
    }
    return m;
  }
  function geocode(ix, addr) {
    const a = norm(addr); if (!a) return { ok: false, why: '住所が空です' };
    const tries = [a], m = a.match(/^([^\d]+?)(\d{1,2})-(\d.*)$/);
    if (m && KAN[+m[2]]) tries.unshift(m[1] + KAN[+m[2]] + '丁目' + m[3]);
    for (const t of tries) {
      let best = ''; for (const k of ix.keys()) if (t.startsWith(k) && k.length > best.length) best = k;
      if (!best) continue;
      const nums = ix.get(best), rest = t.slice(best.length), n = (rest.match(/^\D*?(\d+)/) || [])[1];
      const first = nums.values().next().value;
      if (n && nums.has(n)) { const p = nums.get(n); return { ok: true, town: best, num: n, lat: p.lat, lon: p.lon, r: p.flag ? 60 : 120, block: !!p.flag } }
      return { ok: false, town: best, lat: first.lat, lon: first.lon, why: n ? `${best}に「${n}」番の位置データがありません` : `${best}の番地がありません` };
    }
    return { ok: false, why: '松江市の町名と一致しません' };
  }

  const estFloors = h => h > 0 ? Math.max(1, Math.floor(h / 3)) : 0;
  function floors(c, b) { // 階数の根拠: CSV → PLATEAU → 高さからの控えめな推定
    if (c.floors) return { n: Math.max(c.floors, c.floor || 1), by: 'CSV' };
    if (b.s) return { n: Math.max(b.s, c.floor || 1), by: 'PLATEAU' };
    const e = estFloors(b.h); return { n: Math.max(e || 1, c.floor || 1), by: e ? '推定' : '不明' };
  }
  function judge(c, b, sc) {
    const river = sc === 'l1' ? b.l1 : Math.max(b.l1, b.l2), rb = band(river), k = Math.max(rb, POND[b.rs][0]);
    const f = c.floor || 1, need = NEED[k], fl = floors(c, b), why = [], check = [];
    const where = `${f}階に居住${c.floor ? '' : '（未記入のため1階と仮定）'}`;
    if (river > 0) why.push(`川の浸水想定 ${river.toFixed(1)}m`);
    if (b.rs) why.push(`ため池決壊時 ${POND[b.rs][1]}`);
    if (b.ls) why.push(`土砂災害${b.ls >= 20 ? '特別' : ''}警戒区域（${LS[b.ls % 10] || '種別不明'}）`);
    const rd = b.road, rs = rd ? (sc === 'l1' ? rd.s1 : rd.s2) : 9, cut = rs === 2 || rs === 3;
    let t;
    const col = b.col && sc !== 'l1';
    if (col) why.push('川岸が削られて家が倒れるおそれのある区域（家屋倒壊等氾濫想定区域）');
    if (b.ls || col) t = 0;
    else if (k <= 1) t = cut ? (c.power ? 1 : 4) : 5;
    else if (f >= need) { t = c.power ? 1 : 3; why.push(where + '、居室は浸水しない想定') }
    else {
      why.push(where + '、居室が浸水するおそれ');
      if (c.power) { t = 0; why.push('電源が必要な医療機器を使用') }
      else if (c.move !== '自力') { t = 0; why.push(c.move ? `移動は${c.move}` : '移動の状況が未記入のため介助が必要と仮定') }
      else if (fl.n >= need) { t = 2; if (fl.by === '推定') check.push(`${need}階以上があるか（高さ${b.h}mからの推定）`) }
      else { t = 0; why.push(fl.by === '不明' ? '建物の階数が不明' : `${fl.n}階建て${fl.by === '推定' ? '（推定）' : ''}で浸水しない階がない`) }
    }
    if (t >= 4 && !why.length) why.push('自宅は川・ため池の浸水、土砂災害の想定区域の外');
    if (rs === 2) why.push(`いちばん近い道路が深い所で${ROAD[sc === 'l1' ? rd.l1 : rd.l2]}浸水し、車で行けなくなるおそれ`);
    else if (rs === 3) why.push('周辺300mの道路が0.3m以上の浸水で途切れ、車で出入りできなくなるおそれ');
    else if (rs === 1) why.push('いちばん近い道路が0.3m未満の浸水');
    else if (rs === 9) check.push('車で行ける道（周辺の道路データが足りない）');
    if (rd && !rd.free) check.push('土砂災害警戒区域の道を通らないと出入りできない');
    if (t === 5 && c.power) check.push('停電時の電源（区域の外でも停電は起こりうる）');
    if (b.col && !col) check.push('最大規模の雨では、川岸が削られて家が倒れるおそれのある区域に入る');
    if (river > 0 && sc !== 'l1' && b.dur >= 4) check.push(`水が引くまで${DUR[b.dur]}の想定`);
    if (t >= 4 && (b.r10 || b.r150)) check.push('雨水や中小河川の浸水（国の図で近くに色あり、目安）');
    if (k > 1 && b.lat < 35.46 && b.lon > 133.07) check.push('意宇川の氾濫で家が倒れるおそれのある区域（市のハザードマップで確認）');
    if (b.ts > 0) check.push(`津波の浸水想定 ${b.ts.toFixed(1)}m（大雨の判定には含めていません）`);
    return { t, cut, river, k, need, fl, why, check, b };
  }
  const score = (c, j) => ({ '人工呼吸器': 5, '在宅酸素': 3, '吸引器': 3 }[c.equip] || (c.power ? 3 : 0)) + ({ '全介助': 3, '一部介助': 2, '自力': 0 }[c.move] ?? 2)
    + (c.alone ? 2 : 0) + (j.b && j.b.l1 >= .5 ? 2 : 0) + (j.b && j.b.ls >= 20 ? 2 : 0) + (j.cut ? 1 : 0);

  // 建物が未確定なら、住所周辺のすべての建物を判定し、いちばん厳しい結果を仮の判定にする
  function assess(c, near, fixed, sc) {
    if (fixed) return { ...judge(c, fixed, sc), sure: true, n: 1, same: true };
    if (!near.length) return { t: 6, why: [c.geo && c.geo.why || '近くに建物データがありません'], check: [], sure: false, n: 0 };
    const js = near.map(b => judge(c, b, sc)); let w = js[0];
    for (const j of js) if (j.t < w.t || (j.t === w.t && (j.k > w.k || (j.k === w.k && (j.cut > w.cut || (j.cut === w.cut && j.river > w.river)))))) w = j;
    const hit = js.filter(j => j.t === w.t).length;
    return { ...w, sure: false, n: js.length, hit, same: hit === js.length };
  }

  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, ''); const rows = []; let r = [], v = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { v += '"'; i++ } else q = false } else v += ch }
      else if (ch === '"') q = true; else if (ch === ',') { r.push(v); v = '' }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; r.push(v); rows.push(r); r = []; v = '' } else v += ch;
    }
    if (v || r.length) { r.push(v); rows.push(r) }
    return rows.filter(x => x.some(y => y.trim()));
  }
  const COL = { id: ['利用者番号', '利用者ID', '番号', '氏名'], addr: ['住所'], floor: ['居住階'], floors: ['建物階数', '階数'], move: ['移動'], equip: ['医療機器'], alone: ['独居'], staff: ['担当'], bid: ['建物ID'] };
  function clients(text) {
    const rows = parseCSV(text); if (rows.length < 2) throw Error('見出し行と、1人以上のデータ行が必要です。');
    const h = rows[0].map(x => x.normalize('NFKC').trim()), at = {};
    for (const k in COL) at[k] = h.findIndex(x => COL[k].includes(x));
    if (at.id < 0 || at.addr < 0) throw Error('「利用者番号」と「住所」の列が見つかりません。1行目の見出しを確かめてください。');
    const int = s => { const n = parseInt(String(s).normalize('NFKC'), 10); return n > 0 && n < 100 ? n : 0 };
    return rows.slice(1).map((r, i) => {
      const g = k => at[k] < 0 ? '' : (r[at[k]] || '').normalize('NFKC').trim();
      const mv = g('move'), eq = /^(なし|無|無し|-)?$/.test(g('equip')) ? '' : g('equip');
      return {
        key: i, id: g('id') || `${i + 2}行目`, addr: g('addr'), floor: int(g('floor')), floors: int(g('floors')),
        move: /全介助|寝たきり/.test(mv) ? '全介助' : /一部|介助|車/.test(mv) ? '一部介助' : /自力|自立/.test(mv) ? '自力' : '',
        equip: eq, power: !!eq, alone: /^(はい|独居|1|○|〇|あり|有|yes|true)$/i.test(g('alone')), staff: g('staff'), bid: int2(g('bid'))
      };
    });
  }
  const int2 = s => { const m = String(s).match(/(\d+)$/); return m ? +m[1] : 0 };
  const cell = v => { v = String(v ?? ''); if (/^[=+\-@\t]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v };
  const toCSV = rows => '\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n');

  const L = { DUR, DAYS, TIER, ROAD, road, POND, BAND, NEED, band, decode, building, dist, norm, addressIndex, geocode, floors, estFloors, judge, assess, score, clients, toCSV };
  if (typeof module !== 'undefined') module.exports = L; else root.Logic = L;
})(this);

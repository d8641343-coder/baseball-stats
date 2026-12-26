let charts = {};
let currentPid = null;
let profTab = "all";   // 個人頁成績分頁："all"＝生涯合計，或某階級；關閉個人頁即重置

/* ───────── 表格排序（點 th 標題） ───────── */
let sortState = { bat:{key:"OPS",dir:-1}, pit:{key:"ERA",dir:1}, roster:{key:null,dir:1} };
function sortArrow(table,key){
  const s = sortState[table];
  return (s && s.key===key) ? `<span class="arrow">${s.dir===1?"▲":"▼"}</span>` : "";
}
function th_(table,key,label,cls){
  return `<th class="${cls||""} sortable" onclick="setSort('${table}','${key}')">${label}${sortArrow(table,key)}</th>`;
}
function setSort(table,key){
  const s = sortState[table] = sortState[table] || {key:null,dir:1};
  if(s.key===key) s.dir = -s.dir; else { s.key=key; s.dir=-1; }
  if(table==="bat") renderBatting();
  else if(table==="pit") renderPitching();
  else if(table==="roster") renderRoster();
}
function sortRows(rows, table, getters){
  const s = sortState[table];
  if(!s || !s.key || !getters[s.key]) return rows;
  const get = getters[s.key];
  return rows.slice().sort((a,b)=>{
    const va = get(a), vb = get(b);
    if(typeof va === "string" || typeof vb === "string") return s.dir * String(va).localeCompare(String(vb), "zh-Hant");
    const na = Number.isNaN(va), nb = Number.isNaN(vb);
    if(na && nb) return 0;
    if(na) return 1;
    if(nb) return -1;
    return s.dir * (va - vb);
  });
}
function avatarHTML(p, lg){
  const cls = "avatar"+(lg?" lg":"");
  if(p && p.photo) return `<img class="${cls}" src="${esc(p.photo)}" alt="${esc(p.name)}" onerror="this.outerHTML='<span class=&quot;${cls}&quot;>${esc((p.name||'?')[0])}</span>'">`;
  return `<span class="${cls}">${esc(((p&&p.name)||"?")[0])}</span>`;
}
function nameLink(pid){
  const p = getP(pid);
  return p ? `<span class="pname" onclick="openProfile('${pid}')">${esc(p.name)}</span>` : "（已移除）";
}
function lvlBadge(v){ const c = LEVELS.includes(v) ? v : "其他"; return `<span class="lvl-badge lvl-${c}">${esc(v||"U12")}</span>`; }
function squadBadge(v){ if(!["藍","白","紅"].includes(v)) return ""; return `<span class="squad-badge sq-${v}">${v}隊</span>`; }
// 先發投手標記（inline style 讓 html2canvas 產 PDF 時也能正確著色）
function startBadge(st){ return st ? `<span style="background:var(--start-bg);color:var(--start-ink);border-radius:4px;padding:0 5px;font-size:11px;margin-left:4px;white-space:nowrap">先發</span>` : ""; }
function handBadge(p){
  if(!p || (!p.throws && !p.bats)) return "";
  const t = p.throws ? p.throws+"投" : "";
  const b = p.bats ? (p.bats==="兩"?"左右開弓":p.bats+"打") : "";
  return `<span class="pos-badge" style="background:var(--gold-bg);color:var(--gold-ink)">${t}${t&&b?" ":""}${b}</span>`;
}
function renderHeader(){
  const g = lvlGames();
  const w = g.filter(x=>gameResult(x)==="W").length;
  const l = g.filter(x=>gameResult(x)==="L").length;
  const t = g.length - w - l;
  const rs = g.reduce((s,x)=>s+x.us,0), ra = g.reduce((s,x)=>s+x.them,0);
  document.getElementById("sbLights").innerHTML = `
    <div class="light"><div class="num">${g.length}</div><div class="lbl">出賽</div></div>
    <div class="light"><div class="num">${w}-${l}-${t}</div><div class="lbl">勝-敗-和</div></div>
    <div class="light"><div class="num">${rs}</div><div class="lbl">總得分</div></div>
    <div class="light"><div class="num">${ra}</div><div class="lbl">總失分</div></div>`;
}

/* ───────── 總覽 ───────── */
// 球隊近況：依篩選後「實際場數」切換 0=空狀態／1–3=比賽卡片／4–10=標數字分差圖+累計趨勢／11+=月份軸分差圖+累計趨勢
// 圖表是 canvas，吃不到 CSS 變數，深淺色各備一組；text/rule＝Chart.js 預設文字與格線色
const OV_LIGHT = { W:"#1c2e5c", L:"#c34a36", T:"#7b8290", grid:"#eeece5", tick:"#7b8290", base:"#4a5266", sep:"#d9d5c8", dot:"rgba(123,130,144,.38)", text:"#666", rule:"rgba(0,0,0,.1)" };
const OV_DARK = { W:"#7fa2e8", L:"#e8705a", T:"#9aa4b8", grid:"#2b3550", tick:"#9aa4b8", base:"#7583a3", sep:"#3a4664", dot:"rgba(154,164,184,.5)", text:"#9aa4b8", rule:"#2b3550" };
const darkMq = window.matchMedia("(prefers-color-scheme: dark)");
let OV_C = OV_LIGHT;
function applyChartTheme(){
  OV_C = darkMq.matches ? OV_DARK : OV_LIGHT;
  if(typeof Chart !== "undefined"){ Chart.defaults.color = OV_C.text; Chart.defaults.borderColor = OV_C.rule; }
}
applyChartTheme();
// 瀏覽器切換深淺色時重畫圖表（其餘畫面由 CSS 變數自動換色）；還沒畫過圖表（未登入）就不用重畫
darkMq.addEventListener("change", () => { applyChartTheme(); if(Object.keys(charts).length){ renderOverview(); renderBatting(); } });
const OV_FONT = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif';
const RES_TXT = { W:"勝", L:"敗", T:"和" };
const WIN_TXT = { all:"全部賽事", "1m":"近一個月", "5":"近 5 場", "3":"近 3 場" };
function renderOvTrend(games){
  ["ovDiff","ovAvg","ovEra"].forEach(id => { if(charts[id]){ charts[id].destroy(); delete charts[id]; } });
  const r = ovTrendBlock(games, win.overview, false);
  document.getElementById("ovTrend").innerHTML = r.html;
  if(r.draw) r.draw();
}
// 近況區塊共用（總覽畫面 + 球探報告 PDF）：asImg=true 時把圖表先畫成 PNG 內嵌，供 html2canvas 轉 PDF
function ovTrendBlock(games, winKey, asImg){
  if(asImg && OV_C !== OV_LIGHT){   // PDF 固定用淺色圖表，畫完還原
    const keep = OV_C; OV_C = OV_LIGHT;
    try{ return ovTrendBlock(games, winKey, asImg); } finally { OV_C = keep; }
  }
  const n = games.length;
  if(!n) return { html:`<div class="empty ov-empty"><b>此區間沒有比賽</b><div class="hint">${esc(scopeLabel())}・${WIN_TXT[winKey]||""}${winKey==="all"&&!asImg?"　先到「比賽記錄」建立，或用「匯入資料」一次帶入。":""}</div></div>` };
  if(n <= 3) return { html:`<div class="ov-games">${games.map(ovGameCardHTML).join("")}</div>` };
  const detailed = n <= 10;
  const cnt = r => games.filter(g=>gameResult(g)===r).length;
  const t = cnt("T");
  const legend = ovLg(OV_C.W,"勝 "+cnt("W")) + ovLg(OV_C.L,"敗 "+cnt("L")) + (t?ovLg(OV_C.T,"和 "+t):"");
  const cfg = { ovDiff: ovDiffCfg(games, detailed), ...ovTrendCfgs(games, detailed) };
  // PDF 版面內容寬 714px：分差圖整列、兩張趨勢圖並排
  const body = id => asImg ? `<img src="${chartImg(cfg[id], id==="ovDiff"?690:330, id==="ovDiff"?240:190)}" alt="" style="width:100%;display:block">` : `<canvas id="${id}"></canvas>`;
  const html = ovChartCard("ovDiff", "每場得失分差", legend, body("ovDiff"), asImg)
    + `<div class="ov-trends${asImg?" rp-trends":""}">`
    + ovChartCard("ovAvg", "累計打擊率", ovLg(OV_C.W,"累計","line") + ovLg(OV_C.dot,"單場","dot"), body("ovAvg"), asImg)
    + ovChartCard("ovEra", "累計防禦率", ovLg(OV_C.L,"累計","line") + ovLg(OV_C.dot,"單場","dot"), body("ovEra"), asImg)
    + `</div>`;
  return { html, draw: asImg ? null : () => Object.keys(cfg).forEach(id => drawChart(id, cfg[id])) };
}
// 在畫面外用固定尺寸畫一次 Chart.js，輸出 2 倍解析度 PNG（PDF 用）
function chartImg(cfg, w, h){
  if(typeof Chart === "undefined") return "";
  const wrap = document.createElement("div");
  wrap.style.cssText = `position:fixed;left:-10000px;top:0;width:${w}px;height:${h}px`;
  const cv = document.createElement("canvas"); wrap.appendChild(cv); document.body.appendChild(wrap);
  const c = new Chart(cv, { ...cfg, options:{ ...cfg.options, responsive:true, maintainAspectRatio:false, animation:false, devicePixelRatio:2,
    plugins:{ ...cfg.options.plugins, tooltip:{enabled:false} } } });
  const url = c.toBase64Image("image/png");
  c.destroy(); wrap.remove();
  return url;
}
// 「全季」比較行：區間值 vs 同篩選全部賽事；lowerBetter=防禦率/WHIP 越低越好
function ovCmp(cur, base, fmt, lowerBetter){
  const a = fmt(cur), b = fmt(base);
  if(b==="-") return "";
  if(a==="-" || a===b) return `<div class="cmp">全季 ${b}</div>`;
  const up = cur > base, better = lowerBetter ? !up : up;
  return `<div class="cmp ${better?"good":"bad"}">全季 ${b} ${up?"↑":"↓"}</div>`;
}
function ovLg(color, label, kind){ return `<span class="ov-lg"><i class="${kind||""}" style="background:${color}"></i>${label}</span>`; }
function ovChartCard(id, title, legend, body, asImg){
  return `<div class="chartbox ov-chart"><div class="ov-chart-head"><div class="ov-chart-title">${title}</div><div class="ov-legend">${legend}</div></div>${asImg ? body : `<div class="ov-canvas">${body}</div>`}</div>`;
}
function ovGameCardHTML(g){
  const r = gameResult(g), bl = g.batting||[], pl = g.pitching||[];
  let foot;
  if(!bl.length && !pl.length) foot = `<span class="muted">無逐場紀錄</span>`;
  else {
    const parts = [];
    if(bl.length){
      const AB = bl.reduce((s,l)=>s+(l.AB||0),0), H = bl.reduce((s,l)=>s+(l.H||0),0);
      parts.push(`<span class="nw">${H} 安 / ${AB} 打數</span><span class="nw">（${f3(AB?H/AB:NaN)}）</span>`);
    }
    if(pl.length) parts.push(`<span class="nw">自責 ${pl.reduce((s,l)=>s+(l.ER||0),0)}</span>`);
    foot = parts.join(`<span class="dotsep">·</span>`);
  }
  return `<div class="ov-game">
    <div class="ov-game-top"><span class="ov-game-meta" title="${esc(g.tour||"")}">${g.date.slice(5)}${(g.tour||"").trim()?" · "+esc(g.tour.trim()):""}</span><span class="ov-res ${r}">${RES_TXT[r]}</span></div>
    <div class="ov-game-opp">vs ${esc(g.opp)}</div>
    <div class="ov-game-score">${g.us}<span class="sep">:</span>${g.them}</div>
    <div class="ov-game-foot">${foot}</div>
  </div>`;
}
// 依寬度截斷文字（一個中文字約 1 個單位、英數約 0.55）
function ovClip(s, units){
  s = String(s||""); let u = 0, out = "";
  for(const ch of s){ const w = /[\x00-\xff]/.test(ch) ? .55 : 1; if(u+w > units){ return out.replace(/.$/,"")+"…"; } u += w; out += ch; }
  return out;
}
// 共用：每月第一場畫月份標籤（X 軸下方）與月份之間的淡色虛線
function ovMonthPlugin(games){
  const firsts = games.map((g,i)=> i===0 || g.date.slice(0,7)!==games[i-1].date.slice(0,7));
  return { id:"ovMonth",
    beforeDatasetsDraw(c){
      const {ctx, chartArea:a, scales:{x}} = c;
      ctx.save(); ctx.strokeStyle = OV_C.sep; ctx.setLineDash([3,3]); ctx.lineWidth = 1;
      firsts.forEach((f,i)=>{ if(!f || !i) return;
        const px = (x.getPixelForValue(i) + x.getPixelForValue(i-1)) / 2;
        ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke(); });
      ctx.restore();
    },
    afterDraw(c){
      const {ctx, chartArea:a, scales:{x}} = c;
      ctx.save(); ctx.fillStyle = OV_C.tick; ctx.font = `12px ${OV_FONT}`; ctx.textBaseline = "top"; ctx.textAlign = "left";
      let lastEnd = -Infinity;
      firsts.forEach((f,i)=>{ if(!f) return;
        const txt = Number(games[i].date.slice(5,7))+"月";
        const w = ctx.measureText(txt).width;
        const px = Math.min(c.width - w - 2, Math.max(a.left, x.getPixelForValue(i) - 6));   // 最後一個月份別被右緣切掉
        if(px < lastEnd + 4) return;              // 太擠就略過，避免「2月3月」黏在一起
        ctx.fillText(txt, px, a.bottom + 6); lastEnd = px + w; });
      ctx.restore();
    } };
}
function ovNice(v, step, up){ return (up ? Math.ceil(v/step) : Math.floor(v/step)) * step; }
function ovDiffCfg(games, detailed){
  const diffs = games.map(g=>g.us-g.them);
  const pad = detailed ? 4 : 1;
  let max = ovNice(Math.max(0, ...diffs) + (Math.max(...diffs)>0?pad:0), 5, true);
  let min = ovNice(Math.min(0, ...diffs) - (Math.min(...diffs)<0?pad:0), 5, false);
  if(max===0 && min===0) max = 5;
  if(detailed && max===0) max = 5;   // 留空間給和局/全敗時的標籤
  const tipTitle = items => { const g = games[items[0].dataIndex]; return `${g.date} vs ${g.opp}`; };
  const tipLabel = it => { const g = games[it.dataIndex], d = g.us-g.them, r = gameResult(g);
    return `${g.us}:${g.them}（${RES_TXT[r]} ${d>0?"+"+d:d}）`; };
  const plugins = [{ id:"ovBase",
    afterDatasetsDraw(c){
      const {ctx, chartArea:a, scales:{y}} = c, y0 = y.getPixelForValue(0);
      ctx.save(); ctx.strokeStyle = OV_C.base; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(a.left, y0); ctx.lineTo(a.right, y0); ctx.stroke();
      // 和局分差 0 沒有柱子，在基準線上畫一小段灰色標記
      ctx.fillStyle = OV_C.T;
      c.getDatasetMeta(0).data.forEach((b,i)=>{ if(diffs[i]===0) ctx.fillRect(b.x - b.width/2, y0 - 2, b.width, 4); });
      ctx.restore();
      if(!detailed) return;
      // 柱頂（敗場在柱底）標「+18（19:1）」；柱距不夠就拆兩行
      const bars = c.getDatasetMeta(0).data, step = bars.length>1 ? Math.abs(bars[1].x-bars[0].x) : 999;
      ctx.save(); ctx.textAlign = "center";
      bars.forEach((b,i)=>{
        const g = games[i], d = diffs[i], r = gameResult(g);
        const top = `${d>0?"+":""}${d}`, sc = `${g.us}:${g.them}`;
        ctx.fillStyle = OV_C[r];
        ctx.font = `700 12px ${OV_FONT}`;
        const one = `${top}（${sc}）`, fits = ctx.measureText(one).width <= step - 4;
        const below = d < 0, dir = below ? 1 : -1, y = b.y + dir*5;
        ctx.textBaseline = below ? "top" : "bottom";
        if(fits){ ctx.fillText(one, b.x, y); return; }
        const lines = below ? [top, sc] : [sc, top];   // 分差永遠貼近柱子
        lines.forEach((t,k)=>{
          const isDiff = t===top;
          ctx.font = isDiff ? `700 12px ${OV_FONT}` : `11px ${OV_FONT}`;
          ctx.fillStyle = isDiff ? OV_C[r] : OV_C.tick;
          const off = below ? k*13 : -(1-k)*13;
          ctx.fillText(t, b.x, y + off);
        });
      });
      ctx.restore();
    } }];
  if(!detailed) plugins.push(ovMonthPlugin(games));
  return {
    type:"bar",
    data:{ labels: games.map(g=>[g.opp, g.date.slice(5)]),
      datasets:[{ data: diffs, backgroundColor: games.map(g=>OV_C[gameResult(g)]),
        borderRadius:4, borderSkipped:"start", maxBarThickness:26, categoryPercentage:.8, barPercentage:.9 }]},
    options:{ responsive:true, maintainAspectRatio:false, animation:false,
      layout:{ padding:{ bottom: detailed ? 0 : 22, top: detailed ? 14 : 0 } },
      plugins:{ legend:{display:false}, title:{display:false},
        tooltip:{ displayColors:false, callbacks:{ title: tipTitle, label: tipLabel } } },
      scales:{
        x:{ grid:{display:false}, border:{display:false},
          ticks:{ display: detailed, autoSkip:false, maxRotation:0, minRotation:0, color:OV_C.tick, font:{size:11, family:OV_FONT},
            callback(v){ const [opp, d] = this.getLabelForValue(v), w = this.chart.width / games.length;
              return [ovClip(opp, Math.max(2, (w-4)/12)), d]; } } },
        y:{ min, max, grid:{ color:OV_C.grid }, border:{display:false},
          ticks:{ stepSize:5, color:OV_C.tick, font:{size:11, family:OV_FONT}, callback:v=> v>0 ? "+"+v : v } } } },
    plugins
  };
}
function ovTrendCfgs(games, detailed){
  const cum = {AVG:[], ERA:[]}, one = {AVG:[], ERA:[]};
  const fin = v => isFinite(v) ? v : null;
  games.forEach((g,i)=>{
    const sub = games.slice(0,i+1);
    cum.AVG.push(fin(sumBat(battingAgg(sub)).AVG)); cum.ERA.push(fin(sumPit(pitchingAgg(sub)).ERA));
    one.AVG.push(fin(sumBat(battingAgg([g])).AVG)); one.ERA.push(fin(sumPit(pitchingAgg([g])).ERA));
  });
  const mk = (key, color, fmt) => {
    const c = cum[key].filter(v=>v!==null), s = one[key].filter(v=>v!==null);
    // Y 軸上限：以累計值為主，單場極端值（例如單場防禦率 27）夾在上緣，tooltip 仍顯示原值
    let ymax = key==="AVG" ? Math.min(1, Math.ceil(Math.max(.3, ...s, ...c)*10)/10)
                           : Math.max(5, Math.ceil(Math.max(0, ...c)*1.8/5)*5);
    const shown = one[key].map(v => v===null ? null : Math.min(v, ymax));
    const tail = { id:"ovTail", afterDatasetsDraw(ch){
      const pts = ch.getDatasetMeta(0).data; let i = cum[key].length-1;
      while(i>=0 && cum[key][i]===null) i--;
      if(i<0) return;
      const {ctx} = ch; ctx.save(); ctx.fillStyle = color; ctx.font = `700 12px ${OV_FONT}`;
      ctx.textBaseline = "middle"; ctx.textAlign = "left";
      ctx.beginPath(); ctx.arc(pts[i].x, pts[i].y, 3.5, 0, Math.PI*2); ctx.fill();
      ctx.fillText(fmt(cum[key][i]), pts[i].x + 7, pts[i].y); ctx.restore(); } };
    return {
      type:"line",
      data:{ labels: games.map(g=>g.date),
        datasets:[
          { label:"累計", data: cum[key], borderColor: color, backgroundColor: color, borderWidth:2, pointRadius:0, pointHoverRadius:4, tension:.25, spanGaps:true },
          { label:"單場", data: shown, showLine:false, pointRadius:3, pointHoverRadius:4, backgroundColor: OV_C.dot, borderColor:"transparent" } ]},
      options:{ responsive:true, maintainAspectRatio:false, animation:false,
        interaction:{ mode:"index", intersect:false },
        layout:{ padding:{ right:44, bottom: detailed ? 0 : 22, top:6 } },
        plugins:{ legend:{display:false},
          tooltip:{ callbacks:{
            title: items => { const g = games[items[0].dataIndex]; return `${g.date} vs ${g.opp}`; },
            label: it => { const raw = (it.datasetIndex ? one : cum)[key][it.dataIndex]; return `${it.dataset.label} ${raw===null?"-":fmt(raw)}`; } } } },
        scales:{
          // 4–10 場逐場標日期；11 場以上改由 ovMonthPlugin 標月份
          x:{ grid:{display:false}, border:{display:false},
            ticks:{ display: detailed, autoSkip:false, maxRotation:0, color:OV_C.tick, font:{size:11, family:OV_FONT}, callback(v){ return this.getLabelForValue(v).slice(5); } } },
          y:{ min:0, max:ymax, grid:{ color:OV_C.grid }, border:{display:false},
            ticks:{ color:OV_C.tick, font:{size:11, family:OV_FONT}, maxTicksLimit:5, callback: v => key==="AVG" ? f3(v) : v } } } },
      plugins: detailed ? [tail] : [tail, ovMonthPlugin(games)]
    };
  };
  return { ovAvg: mk("AVG", OV_C.W, f3), ovEra: mk("ERA", OV_C.L, f2) };
}
function renderOverview(){
  const games = overviewGames();
  const w = games.filter(x=>gameResult(x)==="W").length;
  const l = games.filter(x=>gameResult(x)==="L").length;
  const t = games.length - w - l;
  const rs = games.reduce((s,x)=>s+x.us,0), ra = games.reduce((s,x)=>s+x.them,0);
  const bat = sumBat(battingAgg(games)), pit = sumPit(pitchingAgg(games));
  // 區間不是「全部賽事」時，與「同篩選、區間=全部」的全季數值比較
  let full = null;
  if(win.overview!=="all"){ const fg = lvlGames(); full = {bat:sumBat(battingAgg(fg)), pit:sumPit(pitchingAgg(fg))}; }
  const cmp = ovCmp;
  document.getElementById("ovCards").innerHTML = `
    <div class="card"><div class="v">${w}-${l}-${t}</div><div class="k">區間戰績</div></div>
    <div class="card"><div class="v nw">${rs} / ${ra}</div><div class="k nw">得分 / 失分</div></div>
    <div class="card"><div class="v">${f3(bat.AVG)}</div><div class="k">球隊打擊率</div>${full?cmp(bat.AVG,full.bat.AVG,f3):""}</div>
    <div class="card"><div class="v">${f3(bat.OPS)}</div><div class="k">球隊 OPS</div>${full?cmp(bat.OPS,full.bat.OPS,f3):""}</div>
    <div class="card"><div class="v">${f2(pit.ERA)}</div><div class="k">球隊防禦率</div>${full?cmp(pit.ERA,full.pit.ERA,f2,true):""}</div>
    <div class="card"><div class="v">${f2(pit.WHIP)}</div><div class="k">球隊 WHIP</div>${full?cmp(pit.WHIP,full.pit.WHIP,f2,true):""}</div>`;
  renderOvTrend(games);
  const agg = battingAgg(games);
  const ovAll = Object.entries(agg).filter(([pid,m])=>m.AB>0 && getP(pid))
    .sort((a,b)=> (b[1].OPS||0)-(a[1].OPS||0));
  const ovHasOut = ovAll.some(([pid])=>isOutOfLevel(getP(pid)));
  const ovActive = ovAll.filter(([pid])=>!isOutOfLevel(getP(pid))).slice(0,10);
  const ovOut = showPromoted ? ovAll.filter(([pid])=>isOutOfLevel(getP(pid))) : [];
  const rows = ovActive.concat(ovOut)
    .map(([pid,m],i)=>`<tr${isOutOfLevel(getP(pid))?' style="opacity:.55"':""}><td class="num">${isOutOfLevel(getP(pid))?"-":i+1}</td><td class="l">${avatarHTML(getP(pid))} ${nameLink(pid)}${promoTag(getP(pid))}</td>
      <td class="num">${m.gp}</td><td class="num">${m.AB}</td><td class="num">${m.H}</td>
      <td class="num">${f3(m.AVG)}</td><td class="num">${f3(m.OBP)}</td><td class="num">${f3(m.SLG)}</td>
      <td class="num"><b>${f3(m.OPS)}</b></td></tr>`).join("");
  document.getElementById("ovLeaders").innerHTML = rows ?
    promoToggleHTML(ovHasOut)+`<table><thead><tr><th>#</th><th class="l">球員</th><th>場次</th><th>打數</th><th>安打</th><th>打擊率</th><th>上壘率</th><th>長打率</th><th>OPS</th></tr></thead><tbody>${rows}</tbody></table>`
    : promoToggleHTML(ovHasOut)+`<div class="empty" style="border:none">此區間尚無打擊數據。</div>`;
  // 教練戰績
  const cmap = {};
  games.forEach(g=>{
    const c = (g.coach||"").trim(); if(!c) return;
    const m = cmap[c] = cmap[c]||{gp:0,W:0,L:0,T:0,rs:0,ra:0};
    m.gp++; m[gameResult(g)]++; m.rs+=g.us; m.ra+=g.them;
  });
  const crows = Object.entries(cmap).sort((a,b)=> (b[1].W/(b[1].gp||1))-(a[1].W/(a[1].gp||1)) || b[1].W-a[1].W)
    .map(([c,m])=>`<tr><td class="l"><b>${esc(c)}</b></td><td class="num">${m.gp}</td>
      <td class="num">${m.W}</td><td class="num">${m.L}</td><td class="num">${m.T}</td>
      <td class="num"><b>${m.gp?f3(m.W/m.gp):"-"}</b></td><td class="num">${m.rs} : ${m.ra}</td></tr>`).join("");
  document.getElementById("coachTable").innerHTML = crows ?
    `<div class="tblwrap"><table style="min-width:480px"><thead><tr><th class="l">教練</th><th>帶隊場次</th><th>勝</th><th>敗</th><th>和</th><th>勝率</th><th>得失分</th></tr></thead><tbody>${crows}</tbody></table></div>`
    : `<div class="empty">此區間的比賽尚未登錄帶隊教練。</div>`;
  // 更新教練 datalist
  const dl = document.getElementById("coachList");
  if(dl) dl.innerHTML = coachNames().map(c=>`<option value="${esc(c)}">`).join("");
}

/* ───────── 名單 ───────── */
const ROSTER_GETTERS = {
  num:r=>(r.p.num!==undefined && r.p.num!=="" ? Number(r.p.num) : NaN),
  name:r=>r.p.name,
  gp:r=>(r.b?r.b.gp:0)+(r.pi?r.pi.gp:0),
  AVG:r=>r.b?r.b.AVG:NaN,
  ERA:r=>r.pi?r.pi.ERA:NaN,
  mvp:r=>r.c.mvp||0
};
function renderRoster(){
  // 成績只算所選階級的比賽（與打擊／投球頁一致），球員轉階級後舊階級成績不會帶到新階級
  const allG = sortedGames().filter(g => lvl==="all" || (g.level||"U12")===lvl);
  const bat = battingAgg(allG), pit = pitchingAgg(allG);
  const inLvl = p => (p.level||"U12")===lvl;
  const hasOut = lvl!=="all" && state.players.some(p=>!inLvl(p) && (bat[p.id]||pit[p.id]));
  const list = state.players.filter(p => lvl==="all" || inLvl(p) || (showPromoted && (bat[p.id]||pit[p.id])));
  const base = list.map(p=>({p, b:bat[p.id], pi:pit[p.id], c:mvpCounts(p.id)}));
  const sorted = promoFilter(sortRows(base, "roster", ROSTER_GETTERS), r=>r.p);
  const rows = sorted.map(({p,b,pi,c})=>{
    return `<tr${isOutOfLevel(p)?' style="opacity:.55"':""}><td>${avatarHTML(p)}</td><td class="num">${esc(p.num)||"-"}</td>
      <td class="l">${nameLink(p.id)}${p.pos?`<span class="pos-badge">${esc(p.pos)}</span>`:""}${lvlBadge(p.level)}${handBadge(p)}${promoTag(p)}</td>
      <td class="num">${b?b.gp:0} / ${pi?pi.gp:0}</td>
      <td class="num">${b?f3(b.AVG):"-"}</td><td class="num">${pi?f2(pi.ERA):"-"}</td>
      <td class="num">${c.mvp?("⭐"+c.mvp):"-"}</td>
      <td><button class="del" onclick="delPlayer('${p.id}')" title="移除">✕</button></td></tr>`;
  }).join("");
  document.getElementById("rosterTable").innerHTML = promoToggleHTML(hasOut) + (rows ?
    `<div class="tblwrap"><table><thead><tr><th></th>${th_("roster","num","背號")}${th_("roster","name","球員（點姓名看歷程）","l")}${th_("roster","gp","打擊/投球 場次")}${th_("roster","AVG","打擊率")}${th_("roster","ERA","防禦率")}${th_("roster","mvp","單場MVP")}<th></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<div class="empty">此階級名單是空的，先加入球員或用「匯入資料」。</div>`);
}

/* ───────── 比賽 ───────── */
function playerOptions(sel, level){
  // 不剔除其他階級球員（可能跨階級支援），但該比賽階級的現役球員排前面
  const rank = p => (p.level||"U12")===(level||"U12") ? 0 : 1;
  return `<option value="">— 選擇球員 —</option>` + state.players
    .slice().sort((a,b)=> rank(a)-rank(b))
    .map(p=>`<option value="${p.id}" ${p.id===sel?"selected":""}>${esc(p.num?p.num+" ":"")}${esc(p.name)}（${esc(p.level||"U12")}）</option>`).join("");
}
function toggleGame(id){ const el=document.getElementById("gc-"+id); if(!el) return; if(openGames.has(id)){ openGames.delete(id); el.classList.remove("open"); } else { openGames.add(id); el.classList.add("open"); } }
function renderGames(){
  // 依比賽日期時間排序、最近的排最前面（同日再依時間，再依建立時間，新的在前）
  const games = lvlGames().slice().sort((a,b)=> b.date.localeCompare(a.date) || (b.time||"").localeCompare(a.time||"") || (b.created||0)-(a.created||0));
  if(!games.length){ document.getElementById("gameList").innerHTML = `<div class="empty">此範圍（${esc(scopeLabel())}）尚無比賽。</div>`; return; }
  document.getElementById("gameList").innerHTML = games.map(g=>{
    const r = gameResult(g);
    const editable = canEdit(g.level);
    const batRows = (g.batting||[]).map((l,i)=>{
      if(editable && editLine && editLine.gid===g.id && editLine.type==="batting" && editLine.i===i){
        return `<tr class="edit-row">
          <td class="l">${nameLink(l.pid)}</td>
          ${BKEYS.map(k=>`<td><input type="number" min="0" value="${l[k]||0}" id="eb${k}-${g.id}-${i}"></td>`).join("")}
          <td><select id="ebvsP-${g.id}-${i}"><option value=""${!l.vsP?" selected":""}>不明</option><option value="R"${l.vsP==="R"?" selected":""}>右</option><option value="L"${l.vsP==="L"?" selected":""}>左</option><option value="M"${l.vsP==="M"?" selected":""}>混</option></select></td>
          <td style="white-space:nowrap"><button class="btn sm" onclick="saveEditBatLine('${g.id}',${i})">✓存</button> <button class="del" onclick="cancelEditLine()">✕</button></td></tr>`;
      }
      return `<tr>
      <td class="l">${nameLink(l.pid)}</td><td class="num">${l.AB}</td><td class="num">${l.H}</td>
      <td class="num">${l.d2}</td><td class="num">${l.d3}</td><td class="num">${l.HR}</td>
      <td class="num">${l.BB}</td><td class="num">${l.SF}</td><td class="num">${l.R}</td><td class="num">${l.RBI}</td>
      <td class="num">${l.SO}</td><td class="num">${l.SB}</td><td>${VSP_TXT[l.vsP||""]}</td>
      <td style="white-space:nowrap"><button class="del edit-only" title="編輯" onclick="startEditLine('${g.id}','batting',${i})">✎</button><button class="del" onclick="delLine('${g.id}','batting',${i})">✕</button></td></tr>`;
    }).join("");
    const pitRows = (g.pitching||[]).map((l,i)=>{
      if(editable && editLine && editLine.gid===g.id && editLine.type==="pitching" && editLine.i===i){
        return `<tr class="edit-row">
          <td class="l">${nameLink(l.pid)}<label style="display:inline-flex;align-items:center;gap:2px;font-size:11px;margin-left:4px"><input type="checkbox" id="epST-${g.id}-${i}" ${lineIsStarter(g,i)?"checked":""}>先發</label></td>
          <td><input value="${ipStr(l.outs)}" id="epIP-${g.id}-${i}" style="width:44px"></td>
          ${["H","R","ER","BB","SO"].map(k=>`<td><input type="number" min="0" value="${l[k]||0}" id="ep${k}-${g.id}-${i}"></td>`).join("")}
          <td style="white-space:nowrap"><input type="number" min="0" value="${l.S||0}" id="epS-${g.id}-${i}" style="width:38px" title="好球">/<input type="number" min="0" value="${l.B||0}" id="epB-${g.id}-${i}" style="width:38px" title="壞球"></td>
          <td style="white-space:nowrap"><input type="number" min="0" value="${l.GO||0}" id="epGO-${g.id}-${i}" style="width:38px">/<input type="number" min="0" value="${l.AO||0}" id="epAO-${g.id}-${i}" style="width:38px"></td>
          <td><select id="epvsB-${g.id}-${i}"><option value=""${!l.vsB?" selected":""}>不明</option><option value="R"${l.vsB==="R"?" selected":""}>右</option><option value="L"${l.vsB==="L"?" selected":""}>左</option><option value="M"${l.vsB==="M"?" selected":""}>混</option></select></td>
          <td class="num">-</td>
          <td style="white-space:nowrap"><button class="btn sm" onclick="saveEditPitLine('${g.id}',${i})">✓存</button> <button class="del" onclick="cancelEditLine()">✕</button></td></tr>`;
      }
      return `<tr>
      <td class="l">${nameLink(l.pid)}${startBadge(lineIsStarter(g,i))}</td><td class="num">${ipStr(l.outs)}</td><td class="num">${l.H}</td>
      <td class="num">${l.R}</td><td class="num">${l.ER}${l.erAI?`<button style="cursor:pointer;background:none;border:none;padding:0 2px;font-size:14px" title="點看 AI 判定依據" onclick="showErReason('${g.id}',${i})">🤖</button>`:""}</td><td class="num">${l.BB}</td><td class="num">${l.SO}</td>
      <td class="num">${((l.S||0)+(l.B||0)) ? `${(l.S||0)+(l.B||0)}（${l.S||0}/${l.B||0}）` : "-"}</td>
      <td class="num">${(l.GO||0)}/${(l.AO||0)}</td>
      <td>${VSB_TXT[l.vsB||""]}</td>
      <td class="num">${l.outs?f2(l.ER*eraBaseOf(g.level)*3/l.outs):"-"}</td>
      <td style="white-space:nowrap"><button class="del edit-only" title="編輯" onclick="startEditLine('${g.id}','pitching',${i})">✎</button><button class="del" onclick="delLine('${g.id}','pitching',${i})">✕</button></td></tr>`;
    }).join("");
    const comments = (g.comments||[]).map((c,i)=>{
      if(editable && editLine && editLine.gid===g.id && editLine.type==="comment" && editLine.i===i){
        return `<div class="comment"><span class="t">${esc(c.t)}</span>
          <textarea id="ecm-${g.id}-${i}" style="width:100%;min-height:48px;margin:4px 0">${esc(c.text)}</textarea>
          <button class="btn sm" onclick="saveEditComment('${g.id}',${i})">✓存</button> <button class="del" onclick="cancelEditLine()">✕</button></div>`;
      }
      return `<div class="comment"><span class="t">${esc(c.t)}</span>${esc(c.text)}
      <span style="float:right"><button class="del edit-only" title="編輯" onclick="startEditLine('${g.id}','comment',${i})">✎</button>
      <button class="del" onclick="delComment('${g.id}',${i})">✕</button></span></div>`;
    }).join("");
    const cmtText = (g.comments||[]).map(c=>`${c.t} ${c.text}`).join("\n");
    const media = (g.media||[]).map((m,i)=>{
      const isImg = /^data:image\//.test(m.url) || /\.(jpe?g|png|gif|webp|avif|bmp|heic|heif)(\?|$)/i.test(m.url);
      const isData = /^data:image\//.test(m.url);
      const inner = isImg ? (isData ? `<img src="${m.url}" alt="${esc(m.cap)}">` : `<a href="${esc(m.url)}" target="_blank" rel="noopener"><img src="${esc(m.url)}" alt="${esc(m.cap)}"></a>`)
        : `<div class="vid-thumb">▶</div>`;
      return `<div class="media-item">${inner}<div class="cap">${isImg?"":`<a href="${esc(m.url)}" target="_blank" rel="noopener">開啟連結</a><br>`}${esc(m.cap)||""}
        <button class="del" style="float:right" onclick="delMedia('${g.id}',${i})">✕</button></div></div>`;
    }).join("");
    // 勝或和 → 單場 MVP；敗 → 單場 SVP（依比賽結果自動分流）
    const isWin = r !== "L";
    const awKey = isWin ? "mvp" : "svp";
    const aiKey = isWin ? "aiMvp" : "aiSvp";
    const awShort = isWin ? "MVP" : "SVP";
    const awIcon = isWin ? "⭐" : "🥈";
    const offPid = g[awKey];
    const aiAw = g[aiKey];
    const offTag = offPid ? `<span class="gh-mvp">${awIcon} ${awShort} ${esc(playerName(offPid))}</span>` : "";
    const aiTag = aiAw ? `<span class="gh-mvp gh-ai">🤖 ${awShort} ${esc(aiAw.name||playerName(aiAw.pid))}</span>` : "";
    return `<div class="game-card${openGames.has(g.id)?" open":""}${editable?"":" noedit"}" id="gc-${g.id}">
      <div class="game-head" onclick="toggleGame('${g.id}')">
        <span class="gh-date">${g.date}${g.time?` <span class="gh-time">${esc(g.time)}</span>`:""}</span>
        <span class="gh-vs">${lvlBadge(g.level)}${squadBadge(g.squad)} ${g.tour?`【${esc(g.tour)}】`:""} vs ${esc(g.opp)}${g.coach?` <span class="hint">· ${esc(g.coach)} 教練</span>`:""}</span>
        ${offTag}${aiTag}
        <span class="gh-score">${g.us} : ${g.them}</span>
        <span class="res ${r}">${r==="W"?"勝":r==="L"?"敗":"和"}</span>
      </div>
      <div class="game-body">
        <div class="frow" style="justify-content:space-between">
          <div class="frow edit-only">
            <div class="fld"><label>📅 比賽日期</label><input type="date" value="${g.date}" onchange="setGameDate('${g.id}',this.value)"></div>
            <div class="fld"><label>🕒 比賽時間</label><input type="time" value="${g.time||""}" onchange="setGameField('${g.id}','time',this.value)"></div>
            <div class="fld"><label>階級</label><select onchange="setGameField('${g.id}','level',this.value)">${LEVELS.map(x=>`<option ${g.level===x?"selected":""}>${x}</option>`).join("")}</select></div>
            <div class="fld"><label>🎽 分隊</label><select onchange="setGameField('${g.id}','squad',this.value)"><option value=""${!g.squad?" selected":""}>未分隊</option>${["藍","白","紅"].map(s=>`<option value="${s}"${g.squad===s?" selected":""}>${s}隊</option>`).join("")}</select></div>
            <div class="fld"><label>賽事名稱</label><input value="${esc(g.tour||"")}" placeholder="例：協會盃" style="width:110px" onchange="setGameField('${g.id}','tour',this.value)"></div>
            <div class="fld"><label>對手</label><input value="${esc(g.opp)}" style="width:110px" onchange="setGameField('${g.id}','opp',this.value)"></div>
            <div class="fld w60"><label>我方得分</label><input type="number" min="0" value="${g.us}" onchange="setGameField('${g.id}','us',this.value)"></div>
            <div class="fld w60"><label>對方得分</label><input type="number" min="0" value="${g.them}" onchange="setGameField('${g.id}','them',this.value)"></div>
            <div class="fld"><label>${awIcon} 單場 ${awShort}（官方/教練選出）</label><select onchange="setGameAward('${g.id}','${awKey}',this.value)">${playerOptions(offPid, g.level)}</select></div>
            <div class="fld"><label>👔 帶隊教練</label><input list="coachList" value="${esc(g.coach||"")}" placeholder="教練姓名" style="width:100px" onchange="setGameCoach('${g.id}',this.value)"></div>
          </div>
          <div class="frow" style="gap:8px">
            ${(state.scouts||[]).some(s=>s.opp===g.opp)?`<button class="btn gold sm" onclick="gotoScout('${(state.scouts.filter(s=>s.opp===g.opp).slice(-1)[0]).id}')">🔍 對手情蒐</button>`:""}
            <button class="btn ghost sm" onclick="copyGameReport('${g.id}')">複製單場戰報</button>
            <button class="btn warn sm" onclick="delGame('${g.id}')">刪除比賽</button>
          </div>
        </div>
        <div class="ai-award">
          ${aiAw
            ? `<span class="gh-mvp gh-ai">🤖 AI 單場 ${awShort}：<b>${esc(aiAw.name||playerName(aiAw.pid))}</b></span><span class="ai-reason">${esc(aiAw.reason||"")}</span><button class="del edit-only" title="清除 AI 評選" onclick="clearAiAward('${g.id}')">✕</button>`
            : `<span class="hint">尚無 AI 評選的單場 ${awShort}。</span>`}
          <button class="btn ghost sm edit-only" id="aiAwBtn-${g.id}" onclick="aiPickGameMvp('${g.id}')">🤖 AI 選出單場 ${awShort}</button>
        </div>

        <div class="ai-highlight" style="margin-top:6px">
          ${g.aiHighlight ? aiHighlightHTML(g) : `<span class="hint">尚無 AI 賽後焦點總結，適合直接貼到 LINE 群組給隊內選手/家長看。</span>`}
          <button class="btn ghost sm edit-only" id="hlBtn-${g.id}" style="margin-top:6px" onclick="aiGameHighlight('${g.id}')">🎙️ ${g.aiHighlight?"重新產生賽後焦點總結":"AI 賽後焦點總結"}</button>
          ${gamePdfRowHTML(g)}
        </div>

        <div class="subhead">打擊登錄（四死球含觸身球）</div>
        ${batRows?`<div class="tblwrap"><table><thead><tr><th class="l">球員</th><th>打數</th><th>安打</th><th>二安</th><th>三安</th><th>全壘打</th><th>四死</th><th>犧飛</th><th>得分</th><th>打點</th><th>三振</th><th>盜壘</th><th>面對投手</th><th></th></tr></thead><tbody>${batRows}</tbody></table></div>`:`<div class="hint">尚未登錄打擊數據。</div>`}
        <div class="frow edit-only" style="margin-top:6px">
          <div class="fld"><label>球員</label><select id="bp-${g.id}">${playerOptions("", g.level)}</select></div>
          ${["AB:打數","H:安打","d2:二安","d3:三安","HR:全壘打","BB:四死","SF:犧飛","R:得分","RBI:打點","SO:三振","SB:盜壘"].map(x=>{const[k,l]=x.split(":");return `<div class="fld w60"><label>${l}</label><input type="number" min="0" value="0" id="b${k}-${g.id}"></div>`;}).join("")}
          <div class="fld"><label>面對投手</label><select id="bvsP-${g.id}"><option value="">不明</option><option value="R">右投</option><option value="L">左投</option><option value="M">混合</option></select></div>
          <button class="btn sm" onclick="addBatLine('${g.id}')">＋ 登錄</button>
        </div>

        <div class="subhead">投球登錄（局數格式 2.1＝2又1/3局；四死含觸身）</div>
        ${pitRows?`<div class="tblwrap"><table><thead><tr><th class="l">球員</th><th>局數</th><th>被安打</th><th>失分</th><th>自責分</th><th>四死</th><th>三振</th><th>用球數(好球/壞球)</th><th>滾地/飛球</th><th>面對打線</th><th>單場ERA</th><th></th></tr></thead><tbody>${pitRows}</tbody></table></div>`:`<div class="hint">尚未登錄投球數據。</div>`}
        <div class="frow edit-only" style="margin-top:6px">
          <div class="fld"><label>球員</label><select id="pp-${g.id}">${playerOptions("", g.level)}</select></div>
          <div class="fld w60"><label>局數</label><input id="pIP-${g.id}" placeholder="2.1"></div>
          ${["H:被安打","R:失分","ER:自責分","BB:四死","SO:三振","GO:滾地出局","AO:飛球出局","S:好球","B:壞球"].map(x=>{const[k,l]=x.split(":");return `<div class="fld w60"><label>${l}</label><input type="number" min="0" value="0" id="p${k}-${g.id}"></div>`;}).join("")}
          <div class="fld"><label>面對打線</label><select id="pvsB-${g.id}"><option value="">不明</option><option value="R">右打為主</option><option value="L">左打為主</option><option value="M">混合</option></select></div>
          <div class="fld" style="justify-content:flex-end"><label style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="pST-${g.id}">先發</label></div>
          <button class="btn sm" onclick="addPitLine('${g.id}')">＋ 登錄</button>
          <button class="btn ghost sm" onclick="toggleErPanel('${g.id}')">🤖 AI 判斷自責分</button>
        </div>
        <div class="edit-only" id="erPanel-${g.id}" style="display:none;background:var(--info-bg);border:1px solid var(--info-line);border-radius:8px;padding:10px 12px;margin-top:6px">
          <div class="hint">描述該投手任內的失分過程（有無失誤、捕逸、非責任跑者等），AI 依棒球規則判定自責分並自動填入上方欄位。已自動帶入本場講評，可自行增刪修改。</div>
          <textarea id="erDesc-${g.id}" placeholder="例：三局下游擊失誤上壘，之後被二壘安打掉 1 分" style="width:100%;min-height:64px;margin:6px 0;font-size:13px">${esc(cmtText)}</textarea>
          <button class="btn gold sm" id="erBtn-${g.id}" onclick="aiJudgeER('${g.id}')">⚖️ AI 判定自責分</button>
          <div id="erOut-${g.id}"></div>
        </div>

        <div class="subhead">即時講評 / 賽況記錄</div>
        ${comments||`<div class="hint">尚無講評，可隨賽況隨時新增（自動附上時間）。</div>`}
        <div class="frow edit-only" style="margin-top:6px">
          <textarea id="cm-${g.id}" placeholder="例：三局下換投，OO 上場中繼，先抓下關鍵雙殺！" style="flex:1;min-width:220px"></textarea>
          <button class="btn sm" onclick="addComment('${g.id}')">＋ 新增講評</button>
        </div>

        <div class="subhead">照片 / 影片連結</div>
        ${media?`<div class="media-grid">${media}</div>`:`<div class="hint">貼上照片或影片網址（Google 相簿、YouTube 等分享連結皆可）。</div>`}
        <div class="frow edit-only" style="margin-top:6px">
          <div class="fld" style="flex:1;min-width:200px"><label>網址</label><input id="mu-${g.id}" placeholder="https://..."></div>
          <div class="fld" style="min-width:140px"><label>說明（選填）</label><input id="mc-${g.id}" placeholder="例：再見安打瞬間"></div>
          <button class="btn sm" onclick="addMedia('${g.id}')">＋ 加入連結</button>
          <label class="btn ghost sm" style="display:inline-flex;align-items:center">📷 上傳照片<input type="file" accept="image/*,.heic,.heif" style="display:none" onchange="uploadMediaFile(this,'${g.id}')"></label>
        </div>
      </div>
    </div>`;
  }).join("");
}
function openCard(gid){ openGames.add(gid); const el=document.getElementById("gc-"+gid); if(el) el.classList.add("open"); }
function showErReason(gid, i){
  const g = state.games.find(x=>x.id===gid); if(!g) return;
  const l = (g.pitching||[])[i]; if(!l || !l.erAI) return;
  const desc = l.erAI.desc ? `描述：${l.erAI.desc}\n\n` : "";
  confirmBox(`⚖️ AI 判定自責分依據\n\n${desc}${l.erAI.reason||"（無說明）"}`, {okText:"關閉", danger:false, single:true});
}

/* ───────── 打擊 / 投球表 ───────── */
const BAT_GETTERS = {
  name:r=>r.p.name, gp:r=>r.m.gp, PA:r=>r.m.PA, AB:r=>r.m.AB, H:r=>r.m.H,
  d2:r=>r.m.d2, d3:r=>r.m.d3, HR:r=>r.m.HR, BB:r=>r.m.BB, R:r=>r.m.R,
  RBI:r=>r.m.RBI, SO:r=>r.m.SO, SB:r=>r.m.SB,
  AVG:r=>r.m.AVG, OBP:r=>r.m.OBP, SLG:r=>r.m.SLG, OPS:r=>r.m.OPS
};
function renderBatting(){
  const games = windowGames(win.batting);
  const agg = battingAgg(games);
  const all = state.players.filter(p=>agg[p.id]).map(p=>({p, m:agg[p.id]}));
  const hasOut = all.some(r=>isOutOfLevel(r.p));
  const base = promoFilter(all, r=>r.p);
  if(!base.length){ document.getElementById("batTable").innerHTML = promoToggleHTML(hasOut)+`<div class="empty">此範圍（${esc(scopeLabel())}）與區間尚無打擊數據。</div>`; document.getElementById("batSplit").innerHTML = ""; if(charts.chartBat){charts.chartBat.destroy();delete charts.chartBat;} return; }
  const rows = promoFilter(sortRows(base, "bat", BAT_GETTERS), r=>r.p);
  const tot = sumBat(agg);
  const html = rows.map(({p,m})=>`<tr${isOutOfLevel(p)?' style="opacity:.55"':""}><td class="l">${avatarHTML(p)} ${nameLink(p.id)}${promoTag(p)}</td>
    <td class="num">${m.gp}</td><td class="num">${m.PA}</td><td class="num">${m.AB}</td><td class="num">${m.H}</td>
    <td class="num">${m.d2}</td><td class="num">${m.d3}</td><td class="num">${m.HR}</td><td class="num">${m.BB}</td>
    <td class="num">${m.R}</td><td class="num">${m.RBI}</td><td class="num">${m.SO}</td><td class="num">${m.SB}</td>
    <td class="num">${f3(m.AVG)}</td><td class="num">${f3(m.OBP)}</td><td class="num">${f3(m.SLG)}</td><td class="num"><b>${f3(m.OPS)}</b></td></tr>`).join("");
  document.getElementById("batTable").innerHTML = promoToggleHTML(hasOut)+`<div class="tblwrap"><table>
    <thead><tr>${th_("bat","name","球員","l")}${th_("bat","gp","場次")}${th_("bat","PA","打席")}${th_("bat","AB","打數")}${th_("bat","H","安打")}${th_("bat","d2","二安")}${th_("bat","d3","三安")}${th_("bat","HR","全壘打")}${th_("bat","BB","四死")}${th_("bat","R","得分")}${th_("bat","RBI","打點")}${th_("bat","SO","三振")}${th_("bat","SB","盜壘")}${th_("bat","AVG","打擊率")}${th_("bat","OBP","上壘率")}${th_("bat","SLG","長打率")}${th_("bat","OPS","OPS")}</tr></thead>
    <tbody>${html}<tr class="total"><td class="l">球隊合計</td><td class="num">${games.length}</td><td class="num">${tot.PA}</td><td class="num">${tot.AB}</td><td class="num">${tot.H}</td><td class="num">${tot.d2}</td><td class="num">${tot.d3}</td><td class="num">${tot.HR}</td><td class="num">${tot.BB}</td><td class="num">${tot.R}</td><td class="num">${tot.RBI}</td><td class="num">${tot.SO}</td><td class="num">${tot.SB}</td><td class="num">${f3(tot.AVG)}</td><td class="num">${f3(tot.OBP)}</td><td class="num">${f3(tot.SLG)}</td><td class="num">${f3(tot.OPS)}</td></tr></tbody></table></div>`;
  const chartBox = document.getElementById("chartBatBox");
  if(chartBox) chartBox.style.height = Math.max(220, rows.length*32+40)+"px";
  drawChart("chartBat", {
    type:"bar",
    data:{ labels: rows.map(r=>r.p.name),
      datasets:[
        {label:"上壘率",data:rows.map(r=>+ (r.m.OBP||0).toFixed(3)),backgroundColor:OV_C.W},
        {label:"長打率",data:rows.map(r=>+ (r.m.SLG||0).toFixed(3)),backgroundColor:"#f0b429"}]},
    options:{indexAxis:"y",responsive:true,maintainAspectRatio:false,
      plugins:{title:{display:true,text:"球員 OBP / SLG（疊加即為 OPS）"}},
      scales:{x:{stacked:true,beginAtZero:true},y:{stacked:true,ticks:{autoSkip:false}}}}
  });
  // 對左右投拆分
  const srows = rows.map(({p})=>{
    const s = batSplitAgg(games, p.id);
    if(!s.R.AB && !s.L.AB) return "";
    return `<tr><td class="l">${nameLink(p.id)}${handBadge(p)}</td>
      <td class="num">${s.R.AB?`${s.R.H}-${s.R.AB}`:"-"}</td><td class="num">${f3(s.R.AVG)}</td><td class="num">${f3(s.R.OPS)}</td>
      <td class="num">${s.L.AB?`${s.L.H}-${s.L.AB}`:"-"}</td><td class="num">${f3(s.L.AVG)}</td><td class="num">${f3(s.L.OPS)}</td></tr>`;
  }).filter(Boolean).join("");
  document.getElementById("batSplit").innerHTML = srows ?
    `<div class="tblwrap"><table style="min-width:560px"><thead><tr><th class="l">球員</th><th>對右投 安-打數</th><th>對右投 AVG</th><th>對右投 OPS</th><th>對左投 安-打數</th><th>對左投 AVG</th><th>對左投 OPS</th></tr></thead><tbody>${srows}</tbody></table></div>`
    : `<div class="empty">尚無拆分數據；打擊登錄時選「面對投手」右投/左投即可累積。</div>`;
}
const PIT_GETTERS = {
  name:r=>r.p.name, gp:r=>r.m.gp, GS:r=>r.m.GS, outs:r=>r.m.outs, H:r=>r.m.H, R:r=>r.m.R,
  ER:r=>r.m.ER, BB:r=>r.m.BB, SO:r=>r.m.SO, ERA:r=>r.m.ERA, WHIP:r=>r.m.WHIP,
  K9:r=>r.m.K9, BB9:r=>r.m.BB9, GOAO:r=>r.m.GOAO,
  NP:r=>r.m.NP, SPCT:r=>r.m.SPCT, PPI:r=>r.m.PPI
};
function renderPitching(){
  const eb = state.eraBases || {...ERA_BASE_DEFAULT};
  const e1=document.getElementById("ebU12"), e2=document.getElementById("ebU15"), e4=document.getElementById("ebU18"), e5=document.getElementById("ebOB"), e3=document.getElementById("ebOther");
  if(e1){ e1.value=String(eb.U12||6); e2.value=String(eb.U15||7); if(e4) e4.value=String(eb.U18||7); if(e5) e5.value=String(eb.OB||9); e3.value=String(eb["其他"]||9); }
  const games = windowGames(win.pitching);
  const agg = pitchingAgg(games);
  const all = state.players.filter(p=>agg[p.id]).map(p=>({p, m:agg[p.id]}));
  const hasOut = all.some(r=>isOutOfLevel(r.p));
  const base = promoFilter(all, r=>r.p);
  if(!base.length){ document.getElementById("pitTable").innerHTML = promoToggleHTML(hasOut)+`<div class="empty">此範圍（${esc(scopeLabel())}）與區間尚無投球數據。</div>`; return; }
  const rows = promoFilter(sortRows(base, "pit", PIT_GETTERS), r=>r.p);
  const tot = sumPit(agg);
  const html = rows.map(({p,m})=>`<tr${isOutOfLevel(p)?' style="opacity:.55"':""}><td class="l">${avatarHTML(p)} ${nameLink(p.id)}${promoTag(p)}</td>
    <td class="num">${m.gp}</td><td class="num">${m.GS||0}</td><td class="num">${ipStr(m.outs)}</td><td class="num">${m.H}</td>
    <td class="num">${m.R}</td><td class="num">${m.ER}</td><td class="num">${m.BB}</td><td class="num">${m.SO}</td>
    <td class="num"><b>${m.ERA===Infinity?"INF":f2(m.ERA)}</b></td><td class="num">${f2(m.WHIP)}</td>
    <td class="num">${f2(m.K9)}</td><td class="num">${f2(m.BB9)}</td>
    <td class="num">${m.GOAO===Infinity?"全滾地":f2(m.GOAO)}</td>
    <td class="num">${m.NP||"-"}</td><td class="num">${fpct(m.SPCT)}</td><td class="num">${f2(m.PPI)}</td></tr>`).join("");
  document.getElementById("pitTable").innerHTML = promoToggleHTML(hasOut)+`<div class="tblwrap"><table>
    <thead><tr>${th_("pit","name","球員","l")}${th_("pit","gp","場次")}${th_("pit","GS","先發")}${th_("pit","outs","局數")}${th_("pit","H","被安打")}${th_("pit","R","失分")}${th_("pit","ER","自責分")}${th_("pit","BB","四死")}${th_("pit","SO","三振")}${th_("pit","ERA","防禦率")}${th_("pit","WHIP","WHIP")}${th_("pit","K9","K/9")}${th_("pit","BB9","BB/9")}${th_("pit","GOAO","滾飛比")}${th_("pit","NP","用球數")}${th_("pit","SPCT","好球率")}${th_("pit","PPI","每局用球")}</tr></thead>
    <tbody>${html}<tr class="total"><td class="l">球隊合計</td><td class="num">${games.length}</td><td class="num">${tot.GS||0}</td><td class="num">${ipStr(tot.outs)}</td><td class="num">${tot.H}</td><td class="num">${tot.R}</td><td class="num">${tot.ER}</td><td class="num">${tot.BB}</td><td class="num">${tot.SO}</td><td class="num">${f2(tot.ERA)}</td><td class="num">${f2(tot.WHIP)}</td><td class="num">${f2(tot.K9)}</td><td class="num">${f2(tot.BB9)}</td><td class="num">${tot.GOAO===Infinity?"全滾地":f2(tot.GOAO)}</td><td class="num">${tot.NP||"-"}</td><td class="num">${fpct(tot.SPCT)}</td><td class="num">-</td></tr></tbody></table></div>
    <div class="hint">防禦率依各場比賽的階級局制換算（U12 ${ (state.eraBases||{}).U12||6 } 局、U15 ${ (state.eraBases||{}).U15||7 } 局、U18 ${ (state.eraBases||{}).U18||7 } 局、OB ${ (state.eraBases||{}).OB||9 } 局、其他 ${ (state.eraBases||{})["其他"]||9 } 局）；K/9、BB/9 固定以每 9 局換算；滾飛比＝滾地出局 ÷ 飛球出局，越高代表越會製造滾地球；用球數＝好球＋壞球，好球率＝好球 ÷ 用球數，每局用球＝用球數 ÷ 局數（僅列個別投手，未登錄好壞球者顯示 -）。</div>`;
}

/* ───────── 個人歷程 ───────── */
function openProfile(pid, tabLvl){
  const sameProfile = currentPid===pid;
  currentPid = pid;
  const p = getP(pid); if(!p) return;
  const fullG = sortedGames();
  const playedLvls = LEVELS.filter(l => fullG.some(g => (g.level||"U12")===l && ((g.batting||[]).some(x=>x.pid===pid) || (g.pitching||[]).some(x=>x.pid===pid))));
  // 成績分頁：點選優先；重繪同一人沿用上次；否則跨階級者預設目前階級，其餘看生涯
  let tab = tabLvl!==undefined ? tabLvl : sameProfile ? profTab : (playedLvls.length>1 && playedLvls.includes(p.level||"U12") ? (p.level||"U12") : "all");
  if(tab!=="all" && !playedLvls.includes(tab)) tab = "all";
  profTab = tab;
  const allG = tab==="all" ? fullG : fullG.filter(g => (g.level||"U12")===tab);
  const tabLabel = tab==="all" ? "生涯" : tab;
  const tabsHTML = playedLvls.length>1 ? `<div class="frow pdf-hide" style="margin:8px 0">${["all",...playedLvls].map(t=>`<button class="btn sm ${t===tab?"gold":"ghost"}" onclick="openProfile('${pid}','${t}')">${t==="all"?"生涯合計":t}</button>`).join("")}</div>` : "";
  const hist = p.levelHistory && p.levelHistory.length>1 ? `<div class="hint">階級歷程：${p.levelHistory.map(h=>esc(h.level)+(h.from?`（${esc(h.from)}）`:"")).join(" → ")}</div>` : "";
  const myG = allG.filter(g => (g.batting||[]).some(l=>l.pid===pid) || (g.pitching||[]).some(l=>l.pid===pid));
  const bat = battingAgg(allG)[pid], pit = pitchingAgg(allG)[pid];
  const c = mvpCounts(pid);
  const honorPills = [
    c.mvp ? `<span class="hpill">⭐ 單場 MVP × ${c.mvp}</span>` : "",
    c.svp ? `<span class="hpill">🥈 單場 SVP × ${c.svp}</span>` : "",
    ...c.ai.map(h=>{
      const role = h.mvp ? "" : h.pitcher&&h.pitcher.pid===pid ? "投手" : "野手";
      return `<span class="hpill">🏆 ${esc(h.period)} ${honorScopeLabel(h.type)}${role} MVP${honorSourceLabel(h)?`（${honorSourceLabel(h)}）`:""}</span>`;
    })
  ].filter(Boolean).join("") || `<span class="hint">尚無獲獎紀錄，繼續加油！</span>`;

  const batCards = bat ? `
    <div class="cards">
      <div class="card"><div class="v">${bat.gp}</div><div class="k">打擊出賽</div></div>
      <div class="card"><div class="v">${f3(bat.AVG)}</div><div class="k">打擊率</div></div>
      <div class="card"><div class="v">${f3(bat.OBP)}</div><div class="k">上壘率</div></div>
      <div class="card"><div class="v">${f3(bat.SLG)}</div><div class="k">長打率</div></div>
      <div class="card"><div class="v">${f3(bat.OPS)}</div><div class="k">OPS</div></div>
      <div class="card"><div class="v">${bat.H}/${bat.HR}</div><div class="k">安打/全壘打</div></div>
      <div class="card"><div class="v">${bat.RBI}</div><div class="k">打點</div></div>
      <div class="card"><div class="v">${bat.SB}</div><div class="k">盜壘</div></div>
    </div>` : `<div class="hint">尚無打擊數據。</div>`;
  const pitCards = pit ? `
    <div class="cards">
      <div class="card"><div class="v">${pit.gp}</div><div class="k">投球出賽</div></div>
      <div class="card"><div class="v">${pit.GS||0}</div><div class="k">先發次數</div></div>
      <div class="card"><div class="v">${ipStr(pit.outs)}</div><div class="k">投球局數</div></div>
      <div class="card"><div class="v">${pit.ERA===Infinity?"INF":f2(pit.ERA)}</div><div class="k">防禦率</div></div>
      <div class="card"><div class="v">${f2(pit.WHIP)}</div><div class="k">WHIP</div></div>
      <div class="card"><div class="v">${pit.SO}</div><div class="k">奪三振</div></div>
      <div class="card"><div class="v">${f2(pit.K9)}</div><div class="k">K/9</div></div>
      <div class="card"><div class="v">${pit.GOAO===Infinity?"全滾":isFinite(pit.GOAO)?f2(pit.GOAO):"-"}</div><div class="k">滾飛比</div></div>
      <div class="card"><div class="v">${pit.NP||"-"}</div><div class="k">用球數</div></div>
      <div class="card"><div class="v">${fpct(pit.SPCT)}</div><div class="k">好球率</div></div>
      <div class="card"><div class="v">${f2(pit.PPI)}</div><div class="k">每局用球</div></div>
    </div>` : `<div class="hint">尚無投球數據。</div>`;

  // 近況：以個人出賽為準，同時列近 5 場與近 3 場的精簡卡片（出賽 ≤3 場時只列一段，避免重複）
  const recentBlock = n => {
    const gs = myG.slice(-n); if(!gs.length) return "";
    const b = battingAgg(gs)[pid], pt = pitchingAgg(gs)[pid];
    const card = (v, k) => `<div class="card"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    let h = `<div class="recent-blk"><div class="recent-h">近 ${gs.length} 場<span class="hint">（${gs[0].date}～${gs[gs.length-1].date}）</span></div>`;
    if(b && b.PA) h += `<div class="cards mini"><div class="mini-lbl">打擊</div>${card(`${b.H}-${b.AB}`,"安打-打數")}${card(f3(b.AVG),"打擊率")}${card(f3(b.OPS),"OPS")}${card(b.RBI,"打點")}${card(b.SB,"盜壘")}</div>`;
    if(pt && pt.outs) h += `<div class="cards mini"><div class="mini-lbl">投球</div>${card(ipStr(pt.outs),"局數")}${card(pt.ERA===Infinity?"INF":f2(pt.ERA),"防禦率")}${card(pt.SO,"三振")}${card(pt.BB,"四死")}${card(fpct(pt.SPCT),"好球率")}</div>`;
    return h + `</div>`;
  };
  const trend = myG.length > 3 ? recentBlock(5) + recentBlock(3) : recentBlock(3);

  const logRows = myG.slice().reverse().map(g=>{
    const bl = (g.batting||[]).filter(l=>l.pid===pid);
    const pl = (g.pitching||[]).filter(l=>l.pid===pid);
    const bTxt = bl.map(l=>`${l.H}-${l.AB}${l.HR?`,${l.HR}轟`:""}${l.RBI?`,${l.RBI}打點`:""}${l.BB?`,${l.BB}四死`:""}`).join("；") || "-";
    const pTxt = pl.map(l=>`${ipStr(l.outs)}局,${l.SO}K,失${l.R}(責${l.ER})`).join("；") || "-";
    const award = g.mvp===pid ? "⭐MVP" : g.svp===pid ? "🥈SVP" : "";
    return `<tr><td class="num">${g.date}</td><td class="l">${lvlBadge(g.level)} vs ${esc(g.opp)}</td>
      <td class="num">${g.us}:${g.them} ${gameResult(g)==="W"?"勝":gameResult(g)==="L"?"敗":"和"}</td>
      <td class="l">${bTxt}</td><td class="l">${pTxt}</td><td>${award}</td></tr>`;
  }).join("");

  document.getElementById("modalBox").innerHTML = `
    <div class="modal-head${p.hero?" has-hero":""}">
      ${p.hero?`<div class="hero-wrap"><img src="${esc(p.hero)}" alt=""><div class="hero-fade"></div></div>`:""}
      ${avatarHTML(p, true)}
      <div>
        <h3>${esc(p.name)} <span style="font-family:var(--mono);color:var(--gold)">#${esc(p.num)||"-"}</span></h3>
        <div class="meta">${esc(p.level||"U12")}${p.pos?` · ${esc(p.pos)}`:""}${p.throws?` · ${esc(p.throws)}投`:""}${p.bats?` · ${p.bats==="兩"?"左右開弓":esc(p.bats)+"打"}`:""} · ${tabLabel}出賽 ${myG.length} 場</div>
        ${hist}
      </div>
      <button class="modal-close" onclick="closeProfile()">關閉 ✕</button>
    </div>
    <div class="modal-body">
      <div class="honor-pills">${honorPills}</div>
      <div class="frow pdf-hide" style="margin:8px 0">
        <label class="btn sm ghost edit-only" style="display:inline-flex;align-items:center">📷 上傳大頭照<input type="file" accept="image/*,.heic,.heif" style="display:none" onchange="uploadAvatarFor(this,'${pid}')"></label>
        <label class="btn sm ghost edit-only" style="display:inline-flex;align-items:center">🖼 上傳形象照<input type="file" accept="image/*,.heic,.heif" style="display:none" onchange="uploadHeroFor(this,'${pid}')"></label>
        ${p.hero?`<button class="btn sm ghost edit-only" onclick="removeHero('${pid}')">移除形象照</button>`:""}
        <button class="btn sm ghost edit-only" onclick="editPhoto('${pid}')">用網址設定</button>
        <button class="btn sm ghost edit-only" onclick="editPlayer('${pid}')">編輯基本資料</button>
        <button class="btn sm ghost edit-only" onclick="promotePlayer('${pid}')">⬆ 升級／轉階級</button>
        <button class="btn sm gold edit-only" id="advBtn" onclick="aiPlayerAdvice('${pid}')">🤖 AI 個人分析與建議</button>
      </div>
      <div id="advOut">${p.aiAdvice ? aiAdviceHTML(p.aiAdvice) : ""}</div>
      ${profPdfRowHTML(pid)}
      ${tabsHTML}
      <div class="subhead">特別紀錄（各階級・分隊的第一次）</div>
      ${profMilestonesHTML(pid, tab)}
      <div class="subhead">${tabLabel}打擊</div>${batCards}
      <div class="subhead">${tabLabel}投球</div>${pitCards}
      <div class="subhead">近況與逐場紀錄</div>
      ${trend}
      ${logRows?`<div class="tblwrap"><table style="min-width:560px"><thead><tr><th>日期</th><th class="l">對戰</th><th>比分</th><th class="l">打擊</th><th class="l">投球</th><th>獎項</th></tr></thead><tbody>${logRows}</tbody></table></div>`:`<div class="hint">尚無出賽紀錄。</div>`}
    </div>`;
  document.getElementById("modalBg").classList.add("show");
}
// 個人頁特別紀錄：列＝階級・分隊，欄＝首安/首轟/初登板/首K，格內為日期＋對手
function profMilestonesHTML(pid, tab){
  const mine = milestoneMap()[pid] || {};
  const keys = Object.keys(mine).filter(k => tab==="all" || k.split("|")[0]===tab).sort(msGroupOrder);
  if(!keys.length) return `<div class="hint">尚無特別紀錄。</div>`;
  const cell = g => g ? `<span class="num">${g.date}</span><br><span class="hint">vs ${esc(g.opp)}</span>` : `<span class="hint">—</span>`;
  return `<div class="tblwrap"><table style="min-width:480px"><thead><tr><th class="l">階級・分隊</th>${MS_KINDS.map(x=>`<th>${x.icon} ${x.label}</th>`).join("")}</tr></thead><tbody>
    ${keys.map(k=>`<tr><td class="l">${msGroupLabel(k)}</td>${MS_KINDS.map(x=>`<td>${cell(mine[k][x.k])}</td>`).join("")}</tr>`).join("")}
  </tbody></table></div>`;
}
function closeProfile(){ document.getElementById("modalBg").classList.remove("show"); currentPid = null; profTab = "all"; }
function renderScouts(){
  renderReportOptions();
  msUrlInit();
  renderOppStats();
  const list = visibleScouts().slice().reverse();
  const emptyTxt = `尚無情蒐報告。賽前先用上方任一方式建立，比賽卡片就會自動出現「對手情蒐」捷徑。`;
  document.getElementById("scoutList").innerHTML = list.length ? list.map(sc=>`
    <div class="scout-card" id="sc-${sc.id}">
      <div class="frow" style="justify-content:flex-end;gap:8px;float:right">
        <button class="btn ghost sm" onclick="copyScoutReport('${sc.id}')">複製報告</button>
        <button class="btn ghost sm edit-only" onclick="editScout('${sc.id}')">編輯文字</button>
        <button class="del" onclick="delScout('${sc.id}')">✕</button>
      </div>
      ${scoutCardHTML(sc,true)}
    </div>`).join("") : `<div class="empty">${emptyTxt}</div>`;
}
// 情蒐報告沒有分隊屬性：選特定分隊時，顯示「目前篩選範圍內曾交手過」的對手，
// 以及「還沒跟任何分隊交手過」的對手（賽前新建、尚未開打的情蒐，不能因為沒比過就藏起來）；
// 只有「別的分隊交手過、本分隊沒有」的對手才隱藏。全部分隊時全部顯示。
// 隊名比對忽略括號/空白並容許包含（情蒐的「敦化國中(紅)」與比賽記錄的「敦化國中」視為同一隊）
function visibleScouts(){
  const all = state.scouts||[];
  // 情蒐報告全分隊共享：某分隊（如紅）交手過的對手，其他分隊（如藍）也要看得到
  return all;
}
// 榮譽殿堂特別紀錄時間軸：「第一次」以全部比賽判定（不受賽事篩選影響），
// 再只列出發生在目前篩選（階級／賽事／分隊）比賽中的紀錄，新到舊，同人同場合併一列
function renderMilestones(){
  const el = document.getElementById("milestoneList"); if(!el) return;
  const inScope = new Set(lvlGames().map(g=>g.id));
  const rows = new Map();   // gid|pid -> {g, pid, kinds[]}
  Object.entries(milestoneMap()).forEach(([pid, grps])=>{
    Object.values(grps).forEach(s=>{
      MS_KINDS.forEach(x=>{
        const g = s[x.k]; if(!g || !inScope.has(g.id)) return;
        const key = g.id+"|"+pid;
        if(!rows.has(key)) rows.set(key, {g, pid, kinds:[]});
        rows.get(key).kinds.push(x);
      });
    });
  });
  const order = new Map(sortedGames().map((g,i)=>[g.id,i]));
  const list = [...rows.values()].sort((a,b)=> order.get(b.g.id)-order.get(a.g.id));
  el.innerHTML = list.length ? `<div class="tblwrap"><table>
    <thead><tr><th>日期</th><th class="l">對手</th><th class="l">球員</th><th class="l">紀錄</th></tr></thead>
    <tbody>${list.map(r=>`<tr><td class="num">${r.g.date}</td>
      <td class="l">${lvlBadge(r.g.level)}${squadBadge(r.g.squad)} vs ${esc(r.g.opp)}</td>
      <td class="l">${nameLink(r.pid)}</td>
      <td class="l">${r.kinds.map(x=>`<span class="hpill">${x.icon} ${x.label}</span>`).join(" ")}</td></tr>`).join("")}</tbody></table></div>`
    : `<div class="empty">目前篩選範圍內尚無特別紀錄。</div>`;
}
function renderHonors(){
  if(document.getElementById("aiScope")?.value==="tour") fillAiTour();
  fillOfficialForm();
  // 單場 MVP 列表
  const gm = lvlGames().filter(g=>g.mvp||g.svp||g.aiMvp||g.aiSvp).slice().reverse();
  const aiCell = a => a ? `${a.pid?nameLink(a.pid):esc(a.name)}${a.reason?`<span class="hint" title="${esc(a.reason)}"> ⓘ</span>`:""}` : "-";
  document.getElementById("gameMvpList").innerHTML = gm.length ? `<div class="tblwrap"><table>
    <thead><tr><th>日期</th><th class="l">對戰</th><th>比分</th><th class="l">⭐ MVP</th><th class="l">🥈 SVP</th><th class="l">🤖 AI 評選</th></tr></thead>
    <tbody>${gm.map(g=>`<tr><td class="num">${g.date}</td><td class="l">${lvlBadge(g.level)} ${g.tour?`【${esc(g.tour)}】`:""}vs ${esc(g.opp)}</td>
      <td class="num">${g.us}:${g.them}</td>
      <td class="l">${g.mvp?nameLink(g.mvp):"-"}</td><td class="l">${g.svp?nameLink(g.svp):"-"}</td>
      <td class="l">${aiCell(g.aiMvp||g.aiSvp)}</td></tr>`).join("")}</tbody></table></div>`
    : `<div class="empty">尚未選出任何單場 MVP，可在比賽卡片中選取。</div>`;
  renderMilestones();
  // 榮譽榜（AI 評選＋官方／教練選出）；後者只有一位 mvp，不分投手／野手
  const hs =state.honors.filter(h=> lvl==="all" || h.level==="all" || h.level===lvl).slice().reverse();
  document.getElementById("honorList").innerHTML = hs.length ? hs.map(h=>`
    <div class="honor">
      <span class="tag">${honorScopeLabel(h.type)} MVP · ${esc(h.period)}${h.level&&h.level!=="all"?` · ${esc(h.level)}`:""}${honorSourceLabel(h)?` · 🏅 ${honorSourceLabel(h)}`:""}</span>
      <button class="del" style="float:right" onclick="delHonor('${h.id}')">✕</button>
      ${h.mvp?`<div class="who">⭐ 賽事 MVP：<b>${getP(h.mvp.pid)?nameLink(h.mvp.pid):esc(h.mvp.name)}</b></div>`:`<div class="who">⚾ 投手 MVP：<b>${h.pitcher?(h.pitcher.pid?nameLink(h.pitcher.pid):esc(h.pitcher.name)):"從缺"}</b></div>
      ${h.pitcher?`<div class="why">${esc(h.pitcher.reason)}</div>`:""}
      <div class="who" style="margin-top:6px">🏏 野手 MVP：<b>${h.fielder?(h.fielder.pid?nameLink(h.fielder.pid):esc(h.fielder.name)):"從缺"}</b></div>
      ${h.fielder?`<div class="why">${esc(h.fielder.reason)}</div>`:""}`}
      ${h.summary?`<div class="why" style="margin-top:6px">📝 ${esc(h.summary)}</div>`:""}
    </div>`).join("") : `<div class="empty">榮譽榜還是空的，用上方的 AI 評選或官方／教練選出登錄第一筆吧。</div>`;
}

/* ───────── 匯入 ───────── */
function previewSeasonReport(){
  const p = document.getElementById("reportPreview");
  p.style.display = p.style.display==="none" ? "block" : "none";
  p.textContent = seasonReportText();
}
function drawChart(id, cfg){
  if(charts[id]) charts[id].destroy();
  const ctx = document.getElementById(id);
  if(!ctx || typeof Chart === "undefined") return;
  charts[id] = new Chart(ctx, cfg);
}
function renderAll(){
  renderTourFilter(); renderHeader(); renderOverview(); renderRoster(); renderGames(); renderBatting(); renderPitching(); renderHonors(); renderScouts();
}
// 依現有比賽的賽事名稱重建頂部篩選下拉（保留目前選取；選取的賽事已不存在則回到全部）
function renderTourFilter(){
  const sel = document.getElementById("tourSel"); if(!sel) return;
  const names = tourNames();
  if(tourFilter!=="all" && !names.includes(tourFilter)) tourFilter = "all";
  sel.innerHTML = `<option value="all"${tourFilter==="all"?" selected":""}>全部賽事</option>` +
    names.map(n=>`<option value="${esc(n)}"${tourFilter===n?" selected":""}>${esc(n)}</option>`).join("");
}
function setTourFilter(v){ tourFilter = v; renderAll(); }
function toast(msg){
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  setTimeout(()=>t.classList.remove("show"), 2400);
}
/* 內建對話框：取代原生 confirm()/prompt()（在 Artifact 沙箱 iframe 會被封鎖而失效）。回傳 Promise。 */
function confirmBox(msg, opts={}){
  return new Promise(resolve=>{
    const bg = document.createElement("div");
    bg.className = "dlg-bg";
    bg.innerHTML = `<div class="dlg" role="alertdialog">
      <div class="dlg-msg">${esc(msg)}</div>
      <div class="dlg-actions">
        ${opts.single ? "" : `<button class="btn ghost sm" data-act="cancel">${esc(opts.cancelText||"取消")}</button>`}
        <button class="btn ${opts.danger===false?"gold":"warn"} sm" data-act="ok">${esc(opts.okText||"確定")}</button>
      </div></div>`;
    document.body.appendChild(bg);
    const done = v => { bg.remove(); resolve(v); };
    bg.addEventListener("click", e=>{
      const act = e.target.getAttribute && e.target.getAttribute("data-act");
      if(act==="ok") done(true);
      else if(act==="cancel" || e.target===bg) done(false);
    });
  });
}
function promptBox(msg, def="", opts={}){
  return new Promise(resolve=>{
    const bg = document.createElement("div");
    bg.className = "dlg-bg";
    bg.innerHTML = `<div class="dlg" role="dialog">
      <div class="dlg-msg">${esc(msg)}</div>
      <input type="text" value="${esc(def)}">
      <div class="dlg-actions">
        <button class="btn ghost sm" data-act="cancel">${esc(opts.cancelText||"取消")}</button>
        <button class="btn gold sm" data-act="ok">${esc(opts.okText||"確定")}</button>
      </div></div>`;
    document.body.appendChild(bg);
    const input = bg.querySelector("input");
    const done = v => { bg.remove(); resolve(v); };
    input.focus();
    input.addEventListener("keydown", e=>{ if(e.key==="Enter") done(input.value); });
    bg.addEventListener("click", e=>{
      const act = e.target.getAttribute && e.target.getAttribute("data-act");
      if(act==="ok") done(input.value);
      else if(act==="cancel" || e.target===bg) done(null);
    });
  });
}
document.querySelectorAll(".tab").forEach(b => b.onclick = () => {
  document.querySelectorAll(".tab").forEach(x=>x.classList.remove("active"));
  document.querySelectorAll("main section").forEach(x=>x.classList.remove("active"));
  b.classList.add("active");
  document.getElementById(b.dataset.tab).classList.add("active");
  if(b.dataset.tab==="scout") oppLoad();
});
document.getElementById("lvlChips").addEventListener("click", e=>{
  if(!e.target.classList.contains("chip")) return;
  document.querySelectorAll("#lvlChips .chip").forEach(c=>c.classList.remove("active"));
  e.target.classList.add("active");
  lvl = e.target.dataset.lvl;
  renderAll();
});
document.getElementById("squadChips").addEventListener("click", e=>{
  if(!e.target.classList.contains("chip")) return;
  document.querySelectorAll("#squadChips .chip").forEach(c=>c.classList.remove("active"));
  e.target.classList.add("active");
  squadFilter = e.target.dataset.squad;
  renderAll();
});
[["ovChips","overview"],["batChips","batting"],["pitChips","pitching"]].forEach(([cid,key])=>{
  document.getElementById(cid).addEventListener("click", e => {
    if(!e.target.classList.contains("chip")) return;
    document.querySelectorAll("#"+cid+" .chip").forEach(c=>c.classList.remove("active"));
    e.target.classList.add("active");
    win[key] = e.target.dataset.win;
    renderAll();
  });
});
document.getElementById("aiScope").onchange = function(){
  document.getElementById("aiMonthFld").style.display = this.value==="month"?"":"none";
  document.getElementById("aiYearFld").style.display = this.value==="year"?"":"none";
  document.getElementById("aiTourFld").style.display = this.value==="tour"?"":"none";
  if(this.value==="tour") fillAiTour();
};
// 用目前的賽事名稱填入「賽事 MVP」下拉（保留原選取）
function fillAiTour(id="aiTour"){
  const sel = document.getElementById(id); if(!sel) return;
  const names = tourNames(), cur = sel.value;
  sel.innerHTML = names.length
    ? names.map(n=>`<option value="${esc(n)}"${n===cur?" selected":""}>${esc(n)}</option>`).join("")
    : `<option value="">（尚無賽事名稱）</option>`;
}
// 官方／教練選出表單：重繪時更新選項並保留原選取；球員以該賽事階級的現役排前面
function fillOfficialForm(){ fillAiTour("ofTour"); fillOfficialPlayers(); }
function fillOfficialPlayers(){
  const level = tourLevel(document.getElementById("ofTour").value);
  const sel = document.getElementById("ofMvp");
  sel.innerHTML = playerOptions(sel.value, level);
}

(async () => {
  document.getElementById("appVer").textContent = APP_VERSION;
  document.getElementById("appVerAuth").textContent = APP_VERSION;
  const now = new Date();
  document.getElementById("gDate").value = now.toISOString().slice(0,10);
  document.getElementById("aiMonth").value = now.toISOString().slice(0,7);
  document.getElementById("aiYear").value = now.getFullYear();
  showImpFormat();
  document.getElementById("permTab").style.display = "none";
  initAuth();   // Firebase Google 登入 + 成員核准（auth.js），登入後由 onAuthStateChanged 接手
})();

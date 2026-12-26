// jina-html：r.jina.ai 加 X-Return-Format: html 會回完整原始 HTML（表單、連結都保留），且允許跨網域；
// 其餘公開代理常掛（allorigins 522、corsproxy 要 key），放後面當備援。就是棒本身不給 CORS，一定要靠代理。
const PROXIES = [
  { name:"jina-html", make:u=>"https://r.jina.ai/"+u, kind:"text", headers:{"X-Return-Format":"html"} },
  { name:"allorigins", make:u=>"https://api.allorigins.win/raw?url="+encodeURIComponent(u), kind:"text" },
  { name:"allorigins2", make:u=>"https://api.allorigins.win/get?url="+encodeURIComponent(u), kind:"json" },
  { name:"corsproxy", make:u=>"https://corsproxy.io/?url="+encodeURIComponent(u), kind:"text" },
  { name:"jina", make:u=>"https://r.jina.ai/"+u, kind:"text" }
];

let netOK = null; // null=未測, true/false
const SCOUT_WEB_DOMAINS = ["myscore.games"];   // AI 網路情蒐限定搜尋的網域（就是棒）
// 「就是棒」myscore.games 等成績網站基於隱私會把球員姓名的「第二個字」遮蔽成 〇，不論 2/3/4 字姓名：
// 吳丞淏→吳〇淏、胡X→胡〇、杜X奇翰→杜〇奇翰。回傳 〇 與英文 O 兩種寫法（兩者字形相近，搜尋時視為同一人）
function maskNameVariants(name){
  if(!name || name.length < 2) return null;
  const rest = name.slice(2);
  return [name[0] + "〇" + rest, name[0] + "O" + rest];
}
const SCOUT_JSON_SPEC = `只回傳 JSON，不要任何其他文字或 markdown，格式：
{"found":true或false,"summary":"對手近況與打法風格，100字內","keyPlayers":[{"name":"姓名或背號","role":"投手或打者或其他","hand":"左或右或不明（投手指投、打者指打）","note":"需要留意的原因與特徵，40字內"}],"strategy":"我方應對建議，80字內","sources":"資料來源簡述，40字內"}
找不到可靠資訊時 found 填 false，summary 說明查詢狀況，keyPlayers 給空陣列，不可以編造球員或數據。`;

/* ───────── AI 設定 / 權限 / 配額 ─────────
   搬到 GitHub Pages 後沒有平台代墊 API 費用，改由管理者在「權限管理 → AI 功能設定」
   填入自己的 Anthropic API Key（存 Firestore teams/warriors/config/ai，
   安全規則限管理者/編輯者可讀）。瀏覽器直連 api.anthropic.com 需帶
   anthropic-dangerous-direct-browser-access 標頭啟用 CORS。*/
const AI_MODELS = [
  { id:"claude-haiku-4-5",  label:"Haiku 4.5（最省）" },
  { id:"claude-sonnet-4-6", label:"Sonnet 4.6（現行預設）" },
  { id:"claude-sonnet-5",   label:"Sonnet 5（較新較強）" },
  { id:"claude-opus-4-8",   label:"Opus 4.8（最強最貴）" },
  { id:"claude-opus-5",     label:"Opus 5" }
];
const AI_FEATURES = {
  scout:"AI 網路情蒐", urlscout:"成績網頁分析", gamemvp:"單場 MVP 評選",
  mvp:"月/年度 MVP 評選", advice:"球員個人分析", er:"AI 判定自責分",
  highlight:"AI 賽後焦點總結"
};
// AI 呼叫的 tokens 是即時算出來附進 logEvent 訊息文字（"功能｜model｜tokens 輸入X/輸出Y"），
// 沒有另外存結構化欄位；用量估算面板從這段文字反解析回來，見 auth.js 的 loadAiUsage()。
function parseAiLogMsg(msg){
  const m = String(msg||"").match(/^(.*)｜([\w.-]+)｜tokens 輸入(\d+)\/輸出(\d+)$/);
  if(!m) return null;
  return { feature: m[1], model: m[2], inTok: Number(m[3]), outTok: Number(m[4]) };
}
let aiConf = null, _aiConfUnsub = null;
function aiEnabled(){ return !!(aiConf && aiConf.apiKey); }
function subscribeAiConf(){
  if(_aiConfUnsub || !fs()) return;
  if(role!=="admin" && role!=="editor") return;   // 安全規則也只給這兩種身分讀
  _aiConfUnsub = db.doc("teams/warriors/config/ai").onSnapshot(d=>{
    aiConf = d.exists ? d.data() : {};
    if(typeof renderAiConf === "function") renderAiConf();
  }, e=>{ console.error("AI 設定讀取失敗（可能是 Firestore 安全規則尚未更新）", e); });
}
function localDay(){
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,"0")}${String(d.getDate()).padStart(2,"0")}`;
}
// 每個 AI 功能入口先過這關：身分 → Key → 編輯者每日配額（Firestore transaction 累計）
async function aiGate(feature){
  if(role!=="admin" && role!=="editor"){ toast("AI 功能僅開放管理者與編輯者使用"); return false; }
  if(!aiEnabled()){
    toast(role==="admin"
      ? "尚未設定 Anthropic API Key，請到「權限管理 → AI 功能設定」填入"
      : "AI 功能尚未啟用，請通知管理者設定 API Key");
    return false;
  }
  if(role==="admin") return true;   // 管理者不限次數
  const limit = aiConf.editorDaily === undefined ? 1 : Number(aiConf.editorDaily);
  if(limit <= 0){ toast("管理者目前未開放編輯者使用 AI 功能"); return false; }
  const ref = db.doc(`teams/warriors/aiUsage/${currentUser.uid}_${feature}_${localDay()}`);
  try{
    await db.runTransaction(async tx=>{
      const s = await tx.get(ref);
      const n = s.exists ? (s.data().count||0) : 0;
      if(n >= limit) throw new Error("QUOTA");
      tx.set(ref, { uid:currentUser.uid, email:currentUser.email||"",
        feature, day:localDay(), count:n+1, t:Date.now() });
    });
    return true;
  }catch(e){
    if(e.message === "QUOTA"){
      toast(limit === 1
        ? `因 TOKEN 有限，編輯者的「${AI_FEATURES[feature]||feature}」暫定每天只能呼叫 1 次，今日額度已用完`
        : `因 TOKEN 有限，「${AI_FEATURES[feature]||feature}」每天限 ${limit} 次，今日額度已用完`);
    }else{
      console.error(e); toast("AI 額度檢查失敗："+(e.code||e.message||"請檢查網路"));
    }
    return false;
  }
}

// temperature 預設 0.2：情蒐/整理/判定類求穩、少腦補、JSON 格式輸出更聽話；賽後焦點小編文另傳 0.9 求活潑
// webDomains：限定網路搜尋只在這些網域找（例 ["myscore.games"]），少搜無關頁面、省 token；省略則不限
async function callClaude(prompt, useWeb, feature, temperature = 0.2, webDomains = null){
  if(!aiEnabled()) throw new Error("尚未設定 API Key");
  const model = aiConf.model || "claude-sonnet-4-6";
  // Haiku 只支援基本版網路搜尋工具；4.6+ 用含動態過濾的新版
  const webTool = /haiku/.test(model) ? "web_search_20250305" : "web_search_20260209";
  const messages = [{role:"user", content: prompt}];
  let text = "", inTok = 0, outTok = 0;
  try{
    for(let round = 0; round < 2; round++){
      // max_tokens 留寬：Sonnet 5 / Opus 5 這類新模型預設會思考，思考 token 也算在內，1600 容易截斷 JSON
      const body = { model, max_tokens:3000, messages };
      // Sonnet 5 / Opus 4.8 / Opus 5 等新模型已移除取樣參數，帶 temperature 會直接 400；只有 Haiku 4.x / Sonnet 4.x 可送
      if(/^claude-(haiku|sonnet)-4/.test(model)) body.temperature = temperature;
      // max_uses 封頂單次呼叫的搜尋輪數：每多搜一次就要把前面全部結果重送一次當 input，
      // 不設上限容易被沒查到精準資料時瘋狂換關鍵字搜到爆量 token
      if(useWeb){
        const tool = {type:webTool, name:"web_search", max_uses:4};
        if(webDomains && webDomains.length) tool.allowed_domains = webDomains;
        body.tools = [tool];
      }
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method:"POST",
        headers:{
          "Content-Type":"application/json",
          "x-api-key": aiConf.apiKey,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true"
        },
        body: JSON.stringify(body)
      });
      let data;
      try{ data = await res.json(); }
      catch(e){ throw new Error("回應格式異常（HTTP "+res.status+"），請稍後再試"); }
      if(data.error){
        // 4xx（Key/模型/參數設定問題）重試或換備援都沒用，標記 fatal 讓呼叫端直接顯示錯誤、不要空轉
        const err = new Error(res.status === 401
          ? "API Key 無效或已被撤銷，請通知管理者更新"
          : (data.error.message || "API 錯誤"));
        err.fatal = res.status >= 400 && res.status < 500 && res.status !== 429;
        throw err;
      }
      if(!Array.isArray(data.content)) throw new Error("回應內容異常，請稍後再試");
      if(data.usage){ inTok += data.usage.input_tokens||0; outTok += data.usage.output_tokens||0; }
      text += data.content.filter(b=>b.type==="text").map(b=>b.text).join("\n");
      // 網路搜尋可能中途暫停或分段，需帶著先前內容續問
      if(data.stop_reason === "pause_turn" || (useWeb && data.stop_reason === "max_tokens")){
        messages.push({role:"assistant", content: data.content});
        if(data.stop_reason === "max_tokens")
          messages.push({role:"user", content:"請直接接續完成，只輸出先前要求的 JSON。"});
        continue;
      }
      break;
    }
    if(!text.trim()) throw new Error("AI 未回傳內容，請稍後再試");
    logEvent("ai", `${AI_FEATURES[feature]||feature||"AI"}｜${model}｜tokens 輸入${inTok}/輸出${outTok}`);
    return text;
  }catch(e){
    logEvent("ai", `${AI_FEATURES[feature]||feature||"AI"} 失敗：${e.message||"未知錯誤"}`);
    throw e;
  }
}
function parseAIJson(text){
  const clean = text.replace(/```json|```/g,"").trim();
  try{ return JSON.parse(clean); }catch(e){}
  const s = clean.indexOf("{"), e2 = clean.lastIndexOf("}");
  if(s<0||e2<0) throw new Error("AI 回覆中找不到結果資料，請再試一次");
  const body = clean.slice(s, e2+1);
  try{ return JSON.parse(body); }catch(e){}
  // 對話軟體常把直引號自動換成全形彎引號（“ ”），導致 JSON 無法解析：換回直引號再試一次
  try{ return JSON.parse(body.replace(/[“”„‟〝〞＂]/g,'"')); }
  catch(e){ throw new Error("AI 回覆的資料格式不完整，請再試一次"); }
}

/* ───────── 對戰情蒐 ───────── */
/* ── 備援網路搜尋（多代理 × 多引擎接力） ── */
async function probeNet(){
  try{
    const res = await fetch("https://api.allorigins.win/raw?url=" + encodeURIComponent("https://example.com"), {signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined});
    netOK = res.ok;
  }catch(e){ netOK = false; }
  renderNetBanner();
}
async function proxyFetchText(url, diag){
  for(const p of PROXIES){
    try{
      // 逾時 12 秒就換下一個代理（掛掉的代理可能卡 20 秒以上）
      const opt = {};
      if(p.headers) opt.headers = p.headers;
      if(AbortSignal.timeout) opt.signal = AbortSignal.timeout(12000);
      const res = await fetch(p.make(url), opt);
      if(!res.ok) throw new Error("HTTP "+res.status);
      let text;
      if(p.kind === "json"){ const j = await res.json(); text = j.contents || ""; }
      else text = await res.text();
      if(text && text.length > 200) return text;
      throw new Error("空回應");
    }catch(e){
      if(diag) diag.push(p.name + "→" + (e.message || "連線失敗"));
    }
  }
  throw new Error("所有代理通道皆失敗");
}
function stripHtmlToText(input, limit){
  let text;
  if(/<html|<body|<div/i.test(input)){
    const doc = new DOMParser().parseFromString(input, "text/html");
    doc.querySelectorAll("script,style,noscript,header,footer,nav,iframe").forEach(el=>el.remove());
    text = doc.body ? doc.body.innerText : "";
  }else{
    text = input; // jina 等回傳的純文字/markdown
  }
  return text.replace(/[ \t]+/g," ").replace(/\n{3,}/g,"\n\n").trim().slice(0, limit||6000);
}
function cleanRedirect(url){
  let m = url.match(/uddg=([^&]+)/);
  if(m){ try{ return decodeURIComponent(m[1]); }catch(e){} }
  m = url.match(/[?&]u=(https?[^&]+)/);
  if(m){ try{ return decodeURIComponent(m[1]); }catch(e){} }
  return url;
}
function extractResults(text, max){
  const out = [], seen = {};
  const skip = /bing\.com|duckduckgo\.com|microsoft\.com|go\.microsoft|\.bing\.|jina\.ai|allorigins|corsproxy/;
  const push = (title, url, snippet)=>{
    url = cleanRedirect(String(url||""));
    if(!/^https?:\/\//.test(url) || skip.test(url)) return;
    title = String(title||"").trim();
    if(title.length < 4 || seen[url] || out.length >= max) return;
    seen[url] = 1;
    out.push({title, url, snippet:String(snippet||"").trim().slice(0,300)});
  };
  if(/<html|<a /i.test(text)){
    const doc = new DOMParser().parseFromString(text, "text/html");
    doc.querySelectorAll("li.b_algo").forEach(r=>{                     // Bing
      const a = r.querySelector("h2 a");
      if(a) push(a.textContent, a.getAttribute("href"), (r.querySelector(".b_caption p, p")||{textContent:""}).textContent);
    });
    doc.querySelectorAll(".result").forEach(r=>{                        // DDG html
      const a = r.querySelector("a.result__a");
      if(a) push(a.textContent, a.getAttribute("href"), (r.querySelector(".result__snippet")||{textContent:""}).textContent);
    });
    if(!out.length){                                                     // 一般連結
      doc.querySelectorAll("a[href]").forEach(a=> push(a.textContent, a.getAttribute("href"), ""));
    }
  }
  if(out.length < 3){                                                    // markdown 連結（jina）
    const re = /\[([^\]]{4,})\]\((https?:[^)\s]+)\)/g; let m;
    while((m = re.exec(text)) && out.length < max) push(m[1], m[2], "");
  }
  return out;
}
async function webSearchFallback(query, max, diag){
  const engines = [
    "https://www.bing.com/search?q=" + encodeURIComponent(query) + "&setlang=zh-hant&count=10",
    "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query),
    "https://lite.duckduckgo.com/lite/?q=" + encodeURIComponent(query)
  ];
  for(const eu of engines){
    try{
      const text = await proxyFetchText(eu, diag);
      const r = extractResults(text, max||8);
      if(r.length) return r;
      if(diag) diag.push(eu.split("/")[2] + "→無法解析結果");
    }catch(e){}
  }
  return [];
}
async function gatherScoutIntel(targets, league, hint, setStatus, isPlayer){
  const main = targets[0];
  const queries = [];
  // 優先用「就是棒」三個字查成績站；賽事欄已填「就是棒」就不重複加
  const site = (league && league.includes("就是棒")) ? "" : " 就是棒";
  queries.push(targets.join(" ") + site + " 棒球" + (league ? " " + league : ""));
  queries.push(main + " 棒球 新聞" + (hint ? " " + hint : ""));
  if(targets[1]) queries.push(targets[1] + site + " 棒球" + (league ? " " + league : ""));
  // 就是棒等網站會把選手姓名第二字遮蔽成 〇，一併查遮蔽寫法（僅選手模式；球隊名不遮蔽）
  const maskedMain = isPlayer ? maskNameVariants(main) : null;
  if(maskedMain) maskedMain.forEach(m => queries.push(m + site + " 棒球" + (league ? " " + league : "")));
  const seen = {}, results = [], diag = [];
  for(const q of queries){
    setStatus("搜尋中：" + q.slice(0, 18));
    (await webSearchFallback(q, 8, diag)).forEach(r=>{
      if(!seen[r.url]){ seen[r.url] = 1; results.push(r); }
    });
    if(results.length >= 14) break;
  }
  if(!results.length){
    const d = [...new Set(diag)].slice(0, 6).join("；");
    throw new Error("備援搜尋失敗。診斷：" + (d || "無回應") + "。可改用「指定成績網頁分析」貼上 myscore.games 網址");
  }
  let digest = "【搜尋結果摘要】\n" + results.slice(0,14).map((r,i)=>`${i+1}. ${r.title}\n${r.url}\n${r.snippet}`).join("\n\n");
  const keys = targets.map(t=>t.slice(0,4)).filter(Boolean);
  const cand = results.filter(r => keys.some(k => (r.title + r.snippet).includes(k))).slice(0, 3);
  for(const r of cand){
    setStatus("讀取頁面：" + r.title.slice(0, 16));
    try{
      const t = stripHtmlToText(await proxyFetchText(r.url), 4500);
      if(t.length > 100) digest += `\n\n【頁面內容：${r.title}（${r.url}）】\n${t}`;
    }catch(e){}
  }
  return digest.slice(0, 18000);
}
function buildScoutPrompt(){
  const mode = document.getElementById("scMode").value;
  const opp = document.getElementById("scOpp").value.trim();
  const player = document.getElementById("scPlayer").value.trim();
  const league = document.getElementById("scLeague").value.trim();
  const hint = document.getElementById("scHint").value.trim();
  if(mode === "team" && !opp){ toast("請先填對手隊名"); return null; }
  if(mode === "player" && !player){ toast("請先填選手姓名"); return null; }
  const who = mode === "player"
    ? `棒球選手「${player}」${opp?`（所屬球隊：${opp}）`:""}`
    : `棒球隊「${opp}」`;
  const masked = mode === "player" ? maskNameVariants(player) : null;
  const maskHint = masked ? `就是棒等網站基於隱私會把姓名的第二個字遮蔽成「〇」，此人可能顯示為「${masked[0]}」（或「${masked[1]}」），請也嘗試搜尋這些寫法並視為同一人。` : "";
  return `請幫我做賽前情蒐：請用網路搜尋公開資訊（就是棒 myscore.games、賽事官網、新聞報導），調查台灣的${who}${league?`，賽事/聯盟：${league}`:""}${hint?`，補充線索：${hint}`:""}。${maskHint}我的球隊是「親子勇士」，即將與其對戰。
請整理：近況與風格、需要留意的指標球員（含左右投打）與原因、我方應對建議。
最後請「只」輸出一個 JSON 程式碼區塊（不要其他文字），格式：
{"found":true或false,"summary":"近況與風格100字內","keyPlayers":[{"name":"姓名","role":"投手或打者或其他","hand":"左或右或不明","note":"留意原因40字內"}],"strategy":"應對建議80字內","sources":"資料來源40字內"}
查不到可靠資訊時 found 填 false 並在 summary 說明，不可編造。`;
}
async function copyScoutPrompt(){
  const p = buildScoutPrompt();
  if(!p) return;
  await copyText(p, "提問已複製，貼到 Claude 對話送出即可");
}
async function parsePastedScout(){
  if(!guardEdit()) return;
  const raw = document.getElementById("scPaste").value.trim();
  const out = document.getElementById("scPasteOut");
  if(!raw){ out.innerHTML = `<div class="hint">請先貼上 Claude 的回覆。</div>`; return; }
  try{
    const r = parseAIJson(raw);
    const mode = document.getElementById("scMode").value;
    const opp = document.getElementById("scOpp").value.trim();
    const player = document.getElementById("scPlayer").value.trim();
    if(!r.found){
      out.innerHTML = `<div class="ai-out">Claude 回報查無可靠資訊：${esc(r.summary||"")}</div>`;
      return;
    }
    const sc = { id:uid(), opp: mode==="player" ? (opp || "選手："+player) : (opp || "未填對手"),
      source:"ai", created:Date.now(),
      summary:r.summary||"", keyPlayers:Array.isArray(r.keyPlayers)?r.keyPlayers:[],
      strategy:r.strategy||"", sources:r.sources||"" };
    // 由「對手數據」複製的提問：報告記下所屬分組；同分組同隊已有報告就直接更新，不累積
    const ctx = oppPasteCtx && mode==="team" && oppPasteCtx.opp===opp ? oppPasteCtx : null;
    oppPasteCtx = null;
    let old = null;
    if(ctx){
      sc.group = ctx.group;
      old = state.scouts.filter(s=>s.group===ctx.group && s.opp===opp).pop() || null;
      const legacy = old ? null : state.scouts.filter(s=>!s.group && s.opp===opp).pop();   // 舊報告沒有分組，無法確定是同一隊，要先問
      if(legacy && await confirmBox(`已有一份「${opp}」的舊報告（${new Date(legacy.created).toLocaleDateString("zh-TW")}），要直接更新它嗎？按取消會另存一份新報告。`)) old = legacy;
    }
    if(old){   // 沿用原 id 更新內容，並移到清單最前面
      sc.id = old.id;
      state.scouts.splice(state.scouts.indexOf(old), 1);
    }
    state.scouts.push(sc);
    document.getElementById("scPaste").value = "";
    out.innerHTML = "";
    save(); renderAll(); toast(old ? "情蒐報告已更新" : "情蒐報告已存檔"); gotoScout(sc.id);
  }catch(e){
    out.innerHTML = `<div class="ai-out">解析失敗：${esc(e.message||"格式不符")}。請確認貼上的是包含 JSON 區塊的完整回覆；也可改用「手動建立情蒐」。</div>`;
  }
}
async function aiScout(){
  const mode = document.getElementById("scMode").value;
  let opp = document.getElementById("scOpp").value.trim();       // let：選手/球隊填反時會自動對調
  let player = document.getElementById("scPlayer").value.trim();
  if(mode === "team" && !opp) return toast("請輸入對手隊名");
  if(mode === "player" && !player) return toast("請輸入選手姓名");
  if(!await aiGate("scout")) return;
  const league = document.getElementById("scLeague").value.trim();
  const hint = document.getElementById("scHint").value.trim();
  let target = mode === "player" ? player : opp;
  const btn = document.getElementById("scBtn");
  const setStatus = t => { btn.innerHTML = `<span class="spinner"></span>${esc(t)}`; };
  btn.disabled = true; setStatus("搜尋整理中…");
  document.getElementById("scOut").innerHTML = "";
  try{
    let text = null, directSrc = "", directNote = "";
    // 方案零：已記住就是棒賽事 + 有隊名 → 直接讀球隊頁/個人頁（不搜尋，token 最省）
    const msGid = msGidGet();
    if(msGid && (opp || (mode === "player" && player))){
      try{
        setStatus("讀取就是棒…");
        let team = opp ? await myscoreFindTeam(msGid, opp) : null;
        if(!team && mode === "player" && player){
          // 「選手姓名」與「所屬球隊」填反：若選手欄的字剛好是賽事裡的隊名，就自動對調
          const t2 = await myscoreFindTeam(msGid, player);
          if(t2){
            team = t2; [opp, player] = [player, opp]; target = player || opp;
            directNote = "偵測到「選手姓名」與「所屬球隊」填反了，已自動對調。";
          }
        }
        if(team){
          const teamUrl = `${MS_ORIGIN}/team_detail.php?cate=&type=&game_id=${msGid}&team_id=${team.tid}`;
          const m = await myscoreScout(teamUrl, parseMyscoreUrl(teamUrl), team.name, mode === "player" ? player : "");
          setStatus("AI 整理報告中…");
          text = await callClaude(m.prompt, false, "scout");
          directSrc = m.srcUrl;
        }else{
          directNote = `就是棒賽事（game_id ${msGid}）裡找不到「${opp || player}」，已改用網路搜尋（資料可能來自其他賽季）。若對手在別的賽事，請更新上方賽事網址。`;
        }
      }catch(e0){
        if(e0.fatal || e0.stop) throw e0;   // Key/模型錯誤，或隊名不明確/找不到球員：直接顯示原因
        // 其他（代理連不上等）→ 改走網路搜尋，並把原因告訴使用者（避免默默退回而不知道）
        directNote = `就是棒直連失敗（${e0.message || "連線錯誤"}），已改用網路搜尋。`;
      }
    }
    // 以下為網路搜尋用的任務描述（放在直連之後：直連可能已自動對調選手/球隊）
    const asPlayer = mode === "player" && !!player;
    const masked = asPlayer ? maskNameVariants(player) : null;
    const maskHint = masked
      ? `「就是棒」myscore.games 等成績網站基於隱私會把姓名的第二個字遮蔽成「〇」，這位選手可能顯示為「${masked[0]}」（或寫成「${masked[1]}」），請也嘗試用這些寫法搜尋，並視為同一人。`
      : "";
    const taskDesc = asPlayer
      ? `調查台灣的棒球選手「${player}」${opp?`（所屬球隊：${opp}）`:""}。${maskHint}我方球隊「${state.teamName}」即將與這位選手對戰，請整理：角色（投手/打者）、左右投打、近期表現與特徵、需要留意的原因，以及我方應對建議。keyPlayers 以這位選手為主，同隊其他值得留意者可一併列入。`
      : `調查台灣的棒球隊「${opp}」。我方球隊「${state.teamName}」即將與他們對戰，請整理：對手近況與打法風格、需要留意的指標球員（投手與打者）與原因、以及我方應對建議。`;
    // 方案一：內建網路搜尋
    if(text === null) try{
      // 搜尋限定在「就是棒」(myscore.games)：關鍵字用「${target} 就是棒」最準，查不到就回報 found:false，改走網址分析或手動建立
      text = await callClaude(`你是棒球隊的賽前情蒐分析師。請用網路搜尋「就是棒」(myscore.games) 上的公開成績與球員資料，搜尋關鍵字以「${target} 就是棒」為主，最多搜尋 2~3 次、盡量一次下精準關鍵字，查不到就直接回報 found:false，不要一直換關鍵字重試。${league?`賽事/聯盟：${league}。`:""}${hint?`補充線索：${hint}。`:""}
${taskDesc}
${SCOUT_JSON_SPEC}`, true, "scout", 0.2, SCOUT_WEB_DOMAINS);
    }catch(e1){
      if(e1.fatal) throw e1;   // Key/模型/參數錯誤：備援一樣會失敗，直接顯示原因
      // 方案二：自行搜尋後交給 AI 整理
      const digest = await gatherScoutIntel(mode==="player" ? [player, opp].filter(Boolean) : [opp], league, hint, setStatus, mode==="player");
      setStatus("AI 整理報告中…");
      text = await callClaude(`你是棒球隊的賽前情蒐分析師。以下是針對「${target}」的網路搜尋結果與頁面內容，只能依據這些內容整理，不可編造球員或數據；若內容與目標無關或不足，found 填 false 並說明。
${taskDesc}
${SCOUT_JSON_SPEC}

${digest}`, false, "scout");
    }
    const r = parseAIJson(text);
    if(!r.found){
      document.getElementById("scOut").innerHTML = `<div class="ai-out">查無可靠公開資訊：${esc(r.summary||"")}
建議改用「指定成績網頁分析」貼上成績頁網址，或手動建立情蒐。</div>`;
    }else{
      const sc = { id:uid(), opp: mode==="player" ? (opp || "選手："+player) : opp, source:"ai", created:Date.now(),
        summary:r.summary||"", keyPlayers:Array.isArray(r.keyPlayers)?r.keyPlayers:[],
        strategy:r.strategy||"", sources:directSrc || r.sources||"" };
      document.getElementById("scOut").innerHTML = `<div class="scout-card">${scoutCardHTML(sc,false)}
        <div style="margin-top:10px"><button class="btn gold sm" onclick='saveScout(${JSON.stringify(JSON.stringify(sc))})'>存成情蒐報告</button></div>
        <div class="hint" style="margin-top:6px">${directSrc ? "✅ 資料直接來自就是棒球隊頁（非網路搜尋）。" : "提醒：網路情蒐內容請自行核對，存檔後可再手動增修指標人物。"}</div>
        ${directNote ? `<div class="hint" style="margin-top:4px;color:var(--warn-ink)">⚠️ ${esc(directNote)}</div>` : ""}</div>`;
    }
  }catch(e){
    console.error(e);
    document.getElementById("scOut").innerHTML = `<div class="ai-out">情蒐失敗：${esc(e.message||"未知錯誤")}
可稍後再試，或改用網址分析／手動建立。</div>`;
  }
  btn.disabled = false; btn.textContent = "🔍 開始情蒐";
}
/* ───────── 就是棒直連 ─────────
   就是棒的「球隊頁」team_detail.php（文字約 3 千字：名單、賽程、全隊打擊/投球表）與
   「個人頁」record_player.php?game_id=&player_id=&team_id=（逐場+總計，GET 即可）都是伺服器直出的 HTML，
   不會被搜尋引擎收錄，網路搜尋找不到，所以直接用網址抓，不經搜尋、token 最省。
   個人頁需要 player_id，藏在球隊頁每位球員名字的表單裡；用姓名（第二字遮蔽成 〇）對應。
   沒帶參數的 record_player.php 會回 1.4MB 的預設頁，裡面沒有任何球員，不可直接使用。*/
function parseMyscoreUrl(u){
  try{
    const x = new URL(u);
    if(!/(^|\.)myscore\.games$/.test(x.hostname)) return null;
    const q = k => x.searchParams.get(k) || "";
    return { origin:x.origin, page:x.pathname.split("/").pop(), game_id:q("game_id"), team_id:q("team_id"), player_id:q("player_id") };
  }catch(e){ return null; }
}
// 解析就是棒頁面：roster = 顯示姓名 → {gid,pid,tid}（來自球員名字表單）；text = 去除雜訊後的緊湊文字
function myscoreParse(html){
  const doc = new DOMParser().parseFromString(html, "text/html");
  const roster = {};
  doc.querySelectorAll('form[action*="record_player"]').forEach(f=>{
    const v = n => { const i = f.querySelector(`input[name="${n}"]`); return i ? i.value : ""; };
    const name = f.textContent.trim();
    if(name && v("player_id") && !roster[name]) roster[name] = { gid:v("game_id"), pid:v("player_id"), tid:v("team_id") };
  });
  doc.querySelectorAll("script,style,noscript,iframe,nav,footer").forEach(el=>el.remove());
  if(doc.body){
    const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for(let n = w.nextNode(); n; n = w.nextNode()) n.nodeValue = n.nodeValue.replace(/\s+/g, " ");
    // 表格儲存格在原始碼裡常沒有空白（數字會黏成一串），補上分隔再取文字
    doc.body.querySelectorAll("td,th").forEach(el=>el.append(" "));
    doc.body.querySelectorAll("tr,h1,h2,h3,h4,p,br,li").forEach(el=>el.append("\n"));
  }
  const text = (doc.body ? doc.body.textContent : "").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
  return { title:(doc.title||"").trim(), roster, text };
}
// 用姓名找球員：比對時略過第二字（遮蔽字元可能是 〇 / O），輸入全名或遮蔽名皆可
function myscoreFindPlayer(roster, name){
  const key = s => s.length >= 2 ? s[0] + s.slice(2) : s;
  const names = Object.keys(roster);
  if(roster[name]) return [name];
  return names.filter(n => key(n) === key(name));
}
/* 只輸入中文隊名就能查：賽事頁 index.php?game_id=N 的「球隊」表列出該賽事所有隊伍與 team_id。
   賽事（game_id）貼一次網址就記在這台裝置，之後只要打隊名。找不到時回傳 null（改走網路搜尋）。*/
const MS_ORIGIN = "https://myscore.games";
const MS_GID_KEY = "scoutMsGid";
// 依目前頂部篩選的「階級＋分隊」各自記住賽事（全隊/全部分隊也是一組），存 Firestore teams/warriors 的 msGids 欄位跨裝置同步
// （寫入沿用 meta 文件規則：編輯者以上）。讀取順序：雲端 → 本機同組記錄 → 舊版單一本機記錄（備援）
function msGidKey(){ return `${MS_GID_KEY}:${lvl}:${squadFilter}`; }
function msCloudKey(){ return `${lvl}|${squadFilter}`; }
function msGidGet(){
  if(msCloud[msCloudKey()]) return String(msCloud[msCloudKey()]);
  try{ return localStorage.getItem(msGidKey()) || localStorage.getItem(MS_GID_KEY) || ""; }catch(e){ return ""; }
}
function msGidSet(v){
  try{ if(v) localStorage.setItem(msGidKey(), v); else{ localStorage.removeItem(msGidKey()); localStorage.removeItem(MS_GID_KEY); } }catch(e){}
  const k = msCloudKey();
  if(v) msCloud[k] = v; else delete msCloud[k];
  if(canEdit() && fs()){
    teamRef.set({msGids:{[k]: v || firebase.firestore.FieldValue.delete()}}, {merge:true})
      .catch(e=>{ console.error("就是棒賽事同步失敗", e); toast("賽事網址同步失敗："+(e.code||e.message||"請檢查網路")); });
  }
}
function msUrlChange(){
  const v = document.getElementById("scMsUrl").value.trim();
  if(!v){ msGidSet(""); return toast("已清除記住的就是棒賽事"); }
  const ms = parseMyscoreUrl(v);
  if(!ms || !ms.game_id) return toast("請貼就是棒賽事頁網址（要有 game_id），例：https://myscore.games/index.php?game_id=441");
  msGidSet(ms.game_id);
  toast(`已記住就是棒賽事（game_id ${ms.game_id}），之後只要輸入隊名即可`);
}
function msUrlInit(){
  const el = document.getElementById("scMsUrl"), g = msGidGet();
  if(el && document.activeElement !== el) el.value = g ? `${MS_ORIGIN}/index.php?game_id=${g}` : "";   // 切換階級/分隊時依該組合重填
}
msUrlInit();
const msStopErr = m => { const e = new Error(m); e.stop = true; return e; };   // 使用者可處理的錯誤：直接顯示，不要再花錢搜尋
async function myscoreFindTeam(gid, name){
  const html = await proxyFetchText(`${MS_ORIGIN}/index.php?game_id=${gid}`);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const teams = {};   // 隊名 → team_id
  doc.querySelectorAll('a[href*="team_detail.php"]').forEach(a=>{
    const m = (a.getAttribute("href")||"").match(/team_id=(\d+)/);
    if(!m) return;
    const tr = a.closest("tr");
    const txt = a.textContent.trim();
    const nm = txt === "連結" && tr && tr.firstElementChild ? tr.firstElementChild.textContent.trim() : txt;
    if(nm && !teams[nm]) teams[nm] = m[1];
  });
  const norm = s => s.replace(/[()（）\s]/g, "").toLowerCase();
  const q = norm(name), names = Object.keys(teams);
  if(!names.length) return null;
  let hits = names.filter(n => norm(n) === q);
  if(!hits.length) hits = names.filter(n => q.length >= 2 && (norm(n).includes(q) || q.includes(norm(n))));
  if(hits.length > 1) throw msStopErr(`這個賽事裡有多支符合「${name}」的隊伍：${hits.join("、")}。請輸入完整隊名（含括號）`);
  return hits.length ? { name:hits[0], tid:teams[hits[0]] } : null;
}
async function myscoreScout(url, ms, oppInput, playerInput){
  const fetchParse = async u => myscoreParse(await proxyFetchText(u));
  // 1) 決定要讀的個人頁（若有指定選手）；2) 否則整理球隊頁
  if(ms.page === "record_player.php" && !ms.player_id){
    throw msStopErr("這個網址沒有指定球員（缺 player_id），就是棒會回傳無關的整站頁面。請改貼「球隊頁」網址（team_detail.php?...game_id=...&team_id=...）並填選手姓名");
  }
  if(ms.page === "team_detail.php" && !ms.team_id) throw msStopErr("球隊頁網址缺少 team_id，請從就是棒球隊頁複製完整網址");
  const base = await fetchParse(url);
  const teamName = (base.title.split(/\s+球隊紀錄|\s*-\s*/)[0] || "").trim();
  let who, body, srcUrl = url;
  if(playerInput || ms.player_id){
    let pageUrl = url, pname = playerInput;
    if(!ms.player_id){
      const hits = myscoreFindPlayer(base.roster, playerInput);
      if(!hits.length) throw msStopErr(`球隊頁名單找不到「${playerInput}」。名單：${Object.keys(base.roster).join("、")}`);
      if(hits.length > 1) throw msStopErr(`「${playerInput}」符合多位：${hits.join("、")}，請輸入更完整的姓名`);
      const h = base.roster[hits[0]];
      pname = hits[0];
      pageUrl = `${ms.origin}/record_player.php?game_id=${h.gid}&player_id=${h.pid}&team_id=${h.tid}`;
      srcUrl = pageUrl;
    }
    const pp = ms.player_id ? base : await fetchParse(pageUrl);
    who = `選手「${pname || "（網址指定）"}」（所屬球隊：${oppInput || teamName || "不明"}）`;
    body = `【個人頁：逐場成績與總計】\n${pp.text.slice(0, 7000)}` + (ms.player_id ? "" : `\n\n【所屬球隊頁（名單、全隊表現，供參考）】\n${base.text.slice(0, 3500)}`);
  }else{
    who = `球隊「${oppInput || teamName || "不明"}」`;
    body = `【球隊頁：名單、賽程結果、全隊打擊/投球表】\n${base.text.slice(0, 7000)}`;
  }
  const prompt = `以下是「就是棒」(myscore.games) 網站擷取的內容（姓名第二字會被遮蔽成「〇」，屬正常現象，請沿用頁面上的寫法）。請整理台灣棒球${who}的賽前情蒐：近況與風格、需要留意的指標球員（投手/打者，須引用頁面上的實際數字）與原因、我方應對建議。只依據內容，不可編造；${playerInput || ms.player_id ? "keyPlayers 以這位選手為主" : "keyPlayers 挑 2~4 位最需留意者"}。
${SCOUT_JSON_SPEC}
【網頁內容開始】
${body}
【網頁內容結束】`;
  return { prompt, opp: oppInput || teamName || (playerInput ? "選手：" + playerInput : "就是棒"), srcUrl };
}
async function urlScout(){
  if(netOK === false){
    document.getElementById("scUrlOut").innerHTML = `<div class="ai-out">⚠️ 目前連不上外部代理服務，無法讀取外部網頁，已為你略過呼叫。
請把成績頁內容直接貼給 Claude 對話整理，再用上方「半自動情蒐」流程貼回解析存檔，或改用「手動建立情蒐」。</div>`;
    return;
  }
  const url = document.getElementById("scUrl").value.trim();
  let opp = document.getElementById("scUrlOpp").value.trim();
  const playerEl = document.getElementById("scUrlPlayer");
  const player = playerEl ? playerEl.value.trim() : "";
  if(!/^https?:\/\//i.test(url)) return toast("請輸入 http/https 開頭的網址");
  const ms = parseMyscoreUrl(url);
  const msDirect = ms && (ms.page === "team_detail.php" || ms.page === "record_player.php");
  if(!opp && !msDirect) return toast("請輸入對手隊名");   // 就是棒球隊頁/個人頁可從頁面取得隊名
  if(!await aiGate("urlscout")) return;
  const btn = document.getElementById("scUrlBtn");
  btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>讀取分析中…`;
  document.getElementById("scUrlOut").innerHTML = "";
  try{
    let prompt, srcUrl = url;
    if(msDirect){
      const m = await myscoreScout(url, ms, opp, player);
      prompt = m.prompt; srcUrl = m.srcUrl;
      if(!opp) opp = m.opp;
    }else{
      const pageText = stripHtmlToText(await proxyFetchText(url), 9000);
      if(pageText.length < 50) throw new Error("頁面內容過少或無法讀取");
      prompt = `以下是從網頁（${url}）擷取的文字內容，請從中整理台灣棒球隊「${opp}」的賽前情蒐：近況與風格、需要留意的指標球員（投手/打者）與原因、我方應對建議。只依據頁面內容，不可編造。
${SCOUT_JSON_SPEC}
【網頁內容開始】
${pageText}
【網頁內容結束】`;
    }
    const text = await callClaude(prompt, false, "urlscout");
    const r = parseAIJson(text);
    if(!r.found){
      document.getElementById("scUrlOut").innerHTML = `<div class="ai-out">此頁面找不到「${esc(opp)}」的可用資訊：${esc(r.summary||"")}</div>`;
    }else{
      const sc = { id:uid(), opp, source:"url", created:Date.now(),
        summary:r.summary||"", keyPlayers:Array.isArray(r.keyPlayers)?r.keyPlayers:[],
        strategy:r.strategy||"", sources:srcUrl };
      document.getElementById("scUrlOut").innerHTML = `<div class="scout-card">${scoutCardHTML(sc,false)}
        <div style="margin-top:10px"><button class="btn gold sm" onclick='saveScout(${JSON.stringify(JSON.stringify(sc))})'>存成情蒐報告</button></div></div>`;
    }
  }catch(e){
    console.error(e);
    document.getElementById("scUrlOut").innerHTML = `<div class="ai-out">讀取或分析失敗：${esc(e.message||"此網站可能擋代理或內容需登入")}。可改用「AI 網路情蒐」或手動建立。</div>`;
  }
  btn.disabled = false; btn.textContent = "讀取並分析";
}
function scoutReportText(sid){
  const sc = state.scouts.find(s=>s.id===sid); if(!sc) return "";
  let s = `🔍 ${state.teamName} 賽前情蒐：${sc.opp}\n━━━━━━━━━━━━\n`;
  if(sc.summary) s += `整體觀察：${sc.summary}\n`;
  if((sc.keyPlayers||[]).length){
    s += `\n⚠️ 指標人物\n`;
    sc.keyPlayers.forEach(k=>{ s += `・${k.name}（${k.role||"—"}${k.hand&&k.hand!=="不明"?"，"+k.hand:""}）：${k.note||""}\n`; });
  }
  if(sc.strategy) s += `\n🎯 應對建議：${sc.strategy}\n`;
  if(sc.sources) s += `\n來源：${sc.sources}\n`;
  return s;
}
function copyScoutReport(sid){ copyText(scoutReportText(sid), "情蒐報告已複製"); }
function statsDigest(games){
  const bAgg = battingAgg(games), pAgg = pitchingAgg(games);
  let s = "打者數據（姓名/階級：打數,安打,全壘打,四死,打點,得分,盜壘,AVG,OBP,SLG,OPS）\n";
  Object.entries(bAgg).forEach(([pid,m])=>{
    const p = getP(pid); if(!p || !m.PA) return;
    s += `${p.name}/${p.level||"U12"}：${m.AB},${m.H},${m.HR},${m.BB},${m.RBI},${m.R},${m.SB},${f3(m.AVG)},${f3(m.OBP)},${f3(m.SLG)},${f3(m.OPS)}\n`;
  });
  s += "\n投手數據（姓名/階級：局數,被安打,失分,自責分,四死,三振,ERA,WHIP,好球率）\n";
  Object.entries(pAgg).forEach(([pid,m])=>{
    const p = getP(pid); if(!p || !m.outs) return;
    s += `${p.name}/${p.level||"U12"}：${ipStr(m.outs)},${m.H},${m.R},${m.ER},${m.BB},${m.SO},${m.ERA===Infinity?"INF":f2(m.ERA)},${f2(m.WHIP)},${fpct(m.SPCT)}\n`;
  });
  return s;
}
function gameBoxDigest(g){
  let s = `本隊 ${g.us} : ${g.them} 對手 ${g.opp}\n`;
  if((g.batting||[]).length){
    s += "打擊（姓名：打數,安打,二安,三安,全壘打,四死,得分,打點,三振,盜壘）\n";
    g.batting.forEach(l=>{ const p = getP(l.pid); if(!p) return;
      s += `${p.name}：${l.AB},${l.H},${l.d2},${l.d3},${l.HR},${l.BB},${l.R},${l.RBI},${l.SO},${l.SB}\n`; });
  }
  if((g.pitching||[]).length){
    s += "投球（姓名：局數,被安打,失分,自責分,四死,三振,滾地,飛球）\n";
    g.pitching.forEach(l=>{ const p = getP(l.pid); if(!p) return;
      s += `${p.name}：${ipStr(l.outs)},${l.H},${l.R},${l.ER},${l.BB},${l.SO},${l.GO||0},${l.AO||0}\n`; });
  }
  return s;
}
async function aiPickGameMvp(gid){
  if(!guardEdit()) return;
  const g = state.games.find(x=>x.id===gid); if(!g) return;
  if(!(g.batting||[]).length && !(g.pitching||[]).length) return toast("本場尚無球員數據，請先登錄打擊/投球");
  if(!await aiGate("gamemvp")) return;
  const r = gameResult(g);
  const isWin = r !== "L";
  const awShort = isWin ? "MVP" : "SVP";
  const aiKey = isWin ? "aiMvp" : "aiSvp";
  const btn = document.getElementById("aiAwBtn-"+gid);
  if(btn){ btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>AI 評選中…`; }
  try{
    const resultTxt = r==="W"?"本隊獲勝":r==="T"?"雙方平手":"本隊落敗";
    const prompt = `你是少棒/青棒球隊的數據分析師。以下是「${state.teamName}」一場比賽（${g.date}，對 ${g.opp}，${resultTxt} ${g.us}:${g.them}）的單場數據。
請從本隊球員中評選一位「單場 ${awShort}」（${isWin?"獲勝／平手方最有價值球員":"落敗方表現最突出的球員"}），可綜合打擊與投球貢獻。
${gameBoxDigest(g)}
只回傳 JSON，不要任何其他文字或 markdown 標記，格式：
{"name":"球員姓名或null","reason":"40字內理由"}
若資料不足以評選，name 填 null 並在 reason 說明。`;
    const text = await callClaude(prompt, false, "gamemvp");
    const rj = parseAIJson(text);
    if(!rj.name){ toast("AI 判斷本場資料不足以評選"); if(btn){ btn.disabled=false; btn.textContent=`🤖 AI 選出單場 ${awShort}`; } return; }
    const p = state.players.find(x=>x.name===rj.name);
    g[aiKey] = { pid: p?p.id:null, name: rj.name, reason: rj.reason||"" };
    save(); renderAll(); openCard(gid);
    toast(`AI 單場 ${awShort}：${rj.name}`);
  }catch(e){
    console.error(e);
    toast("AI 評選失敗："+(e.message||"未知錯誤"));
    if(btn){ btn.disabled=false; btn.textContent = `🤖 AI 選出單場 ${awShort}`; }
  }
}
/* ───────── AI 賽後焦點總結（給隊內 LINE 分享用，非正式戰報） ───────── */
async function aiGameHighlight(gid){
  if(!guardEdit()) return;
  const g = state.games.find(x=>x.id===gid); if(!g) return;
  if(!(g.batting||[]).length && !(g.pitching||[]).length) return toast("本場尚無球員數據，請先登錄打擊/投球");
  if(!await aiGate("highlight")) return;
  const btn = document.getElementById("hlBtn-"+gid);
  if(btn){ btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>撰寫中…`; }
  try{
    const r = gameResult(g);
    const resultTxt = r==="W"?"獲勝":r==="T"?"平手":"落敗";
    const styleGuide = g.level==="U12"
      ? "對象是 U12 小朋友球員和家長，語氣要「可愛」：多用活潑逗趣的形容、簡單好懂的比喻，像在稱讚小朋友一樣溫暖鼓勵，避免太複雜的戰術術語。"
      : "對象是青少棒球員和家長，語氣要「輕鬆」：像運動主播熱血播報一樣，帶點幽默口語，有畫面感、有梗，但不失專業。";
    const cmts = (g.comments||[]).map(c=>`[${c.t}] ${c.text}`).join("\n");
    const prompt = `你是少棒/青少棒球隊的隨隊小編，要幫「${state.teamName}」寫一篇賽後焦點花絮，會直接貼到 LINE 群組給隊內選手與家長看，目的是娛樂、炒熱氣氛、增加大家對球隊的認同感，不是正式賽事報導。${styleGuide}
提到失誤、失分、被打爆這類負面畫面時，語氣要體諒、鼓勵，聚焦在球員如何撐住、調整、團隊互相補位，絕對不可以用揶揄、嘲諷、消遣、看笑話的方式描寫（例如不要把守備失誤講成好笑的段子、不要挖苦球員），球員或家長讀了不該覺得被消遣。
比賽：${g.date} vs ${g.opp}，${resultTxt} ${g.us}:${g.them}。
以下是本場數據與現場記錄，只能根據這些內容寫作，不可捏造沒發生的情節或數字：
${gameBoxDigest(g)}
${cmts?`\n現場講評記錄：\n${cmts}\n`:""}
請寫繁體中文，結構如下（可依實際亮點調整標題與人數，沒有亮點的部分就略過，不要硬湊）：
1.「本日最佳特寫」：挑一位表現最突出、能串聯打/投/守亮點的球員做重點特寫，下一個吸睛小標題。
2.「🔥 賽後焦點」：介紹其餘 2~4 位有亮點的球員，各自用一個有趣的暱稱/小標題帶出重點數據。
3.「🎙️ 總結」：簡短總結整場比賽氣氛與團隊精神，正向收尾。
每次寫作請換不同的開場方式與小標題風格，暱稱要貼合該場實際表現，不要用泛用詞或固定套路。
全文約 400~600 字，語氣活潑、可用表情符號，但提到的數字（打數/安打/打點等）必須跟上面提供的數據一致，不可加總或換算錯誤。直接輸出文章內容本身，不要加 markdown 符號（#、**），用換行分段即可。`;
    const text = await callClaude(prompt, false, "highlight", 0.9);
    g.aiHighlight = { text: text.trim(), created: Date.now(), level: g.level };
    save(); renderAll(); openCard(gid);
    toast("賽後焦點總結已產生");
  }catch(e){
    console.error(e);
    toast("撰寫失敗："+(e.message||"未知錯誤"));
    if(btn){ btn.disabled=false; btn.textContent = "🎙️ AI 賽後焦點總結"; }
  }
}
function aiHighlightHTML(g){
  const h = g.aiHighlight; if(!h) return "";
  return `<div class="hint" style="margin-bottom:4px">🤖 以下由 AI 小編自動生成，僅供隊內娛樂分享，非教練/管理者發言</div>
    <div class="ai-out">${esc(h.text)}</div>
    <div class="hint" style="margin-top:4px">AI 撰寫日期：${new Date(h.created).toLocaleDateString("zh-TW")}</div>
    <div class="frow" style="margin-top:6px">
      <button class="btn gold sm" onclick="copyHighlight('${g.id}')">📋 複製文字（貼到 LINE 分享）</button>
    </div>`;
}
/* 賽後總結 PDF 下載列：可勾選要不要含 AI 焦點花絮評論（輸球時有人只想看數據）。
   勾選狀態記在 localStorage 當個人偏好，renderAll 重繪後維持；沒有花絮時只能出純數據版。*/
const HL_PDF_INC_KEY = "hlPdfIncHighlight";
function hlPdfIncPref(){ try{ return localStorage.getItem(HL_PDF_INC_KEY) !== "0"; }catch(e){ return true; } }
function setHlPdfIncPref(on){ try{ localStorage.setItem(HL_PDF_INC_KEY, on?"1":"0"); }catch(e){} }
function gamePdfRowHTML(g){
  if(!g.aiHighlight && !(g.batting||[]).length && !(g.pitching||[]).length) return "";
  const inc = !!g.aiHighlight && hlPdfIncPref();
  return `<div class="frow" style="margin-top:6px;gap:10px;align-items:center">
      <button class="btn ghost sm" id="hlPdfBtn-${g.id}" onclick="downloadHighlightPDF('${g.id}')">📄 下載賽後總結 PDF</button>
      <label style="display:inline-flex;align-items:center;gap:4px;font-size:13px;cursor:${g.aiHighlight?"pointer":"default"};${g.aiHighlight?"":"opacity:.5"}"${g.aiHighlight?"":` title="尚未產生 AI 賽後焦點總結"`}>
        <input type="checkbox" id="hlPdfInc-${g.id}" ${inc?"checked":""} ${g.aiHighlight?"":"disabled"} onchange="setHlPdfIncPref(this.checked)"> 含 AI 焦點花絮評論
      </label>
    </div>`;
}
/* 賽後總結 PDF：跟球探報告共用 #pdfStage 離屏容器與 rp- 系列排版樣式（見 buildScoutReportHTML）、
   同一套 html2canvas+jsPDF 產生流程。incHighlight=false 時為純數據版：不放 AI 花絮文章與 AI 評選理由。*/
function buildHighlightPdfHTML(gid, incHighlight){
  const g = state.games.find(x=>x.id===gid); if(!g) return "";
  const inc = incHighlight && !!g.aiHighlight;
  const r = gameResult(g);
  const isWin = r !== "L";
  const awShort = isWin ? "MVP" : "SVP";
  const awIcon = isWin ? "⭐" : "🥈";
  const offPid = isWin ? g.mvp : g.svp;
  const aiAw = isWin ? g.aiMvp : g.aiSvp;
  const logo = document.querySelector(".sb-logo") ? document.querySelector(".sb-logo").src : "";
  let h = `<div class="rp-page">
    <div class="rp-head">
      ${logo?`<img src="${logo}" alt="">`:""}
      <div><h1>${esc(state.teamName)} ${inc?"賽後焦點":"賽後總結"}</h1>
        <div class="sub">${esc(g.date)}${g.tour?`【${esc(g.tour)}】`:""} vs ${esc(g.opp)}</div></div>
      <div class="rp-vs">比分<br><b>${g.us} : ${g.them}</b><br>${r==="W"?"勝":r==="L"?"敗":"和"}</div>
    </div>`;

  if(offPid || aiAw){
    h += `<div class="rp-sec">${awIcon} 單場 ${awShort}</div><p style="font-size:12.5px;line-height:1.8">`;
    if(offPid) h += `<b>官方/教練選出：</b>${esc(playerName(offPid))}<br>`;
    if(aiAw) h += `<b>🤖 AI 選出：</b>${esc(aiAw.name||playerName(aiAw.pid))}${inc&&aiAw.reason?`　${esc(aiAw.reason)}`:""}`;
    h += `</p>`;
  }

  if(inc) h += `<p style="font-size:11px;color:#999">🤖 以下由 AI 小編自動生成，僅供隊內娛樂分享，非教練/管理者發言</p>
    <div class="rp-note" style="font-size:13px;line-height:1.9">${esc(g.aiHighlight.text)}</div>`;

  if((g.batting||[]).length){
    h += `<div class="rp-sec">打擊登錄</div>
    <table><tbody><tr><th class="l">球員</th><th>打數</th><th>安打</th><th>二安</th><th>三安</th><th>全壘打</th><th>四死</th><th>犧飛</th><th>得分</th><th>打點</th><th>三振</th><th>盜壘</th></tr>`;
    g.batting.forEach(l=>{
      h += `<tr><td class="l">${esc(playerName(l.pid))}</td><td>${l.AB}</td><td>${l.H}</td><td>${l.d2}</td><td>${l.d3}</td><td>${l.HR}</td>
        <td>${l.BB}</td><td>${l.SF}</td><td>${l.R}</td><td>${l.RBI}</td><td>${l.SO}</td><td>${l.SB}</td></tr>`;
    });
    h += `</tbody></table>`;
  }
  if((g.pitching||[]).length){
    h += `<div class="rp-sec">投球登錄</div>
    <table><tbody><tr><th class="l">球員</th><th>局數</th><th>被安打</th><th>失分</th><th>自責分</th><th>四死</th><th>三振</th><th>用球數(好球/壞球)</th><th>滾地/飛球</th></tr>`;
    g.pitching.forEach((l,i)=>{
      const np = (l.S||0)+(l.B||0);
      h += `<tr><td class="l">${esc(playerName(l.pid))}${startBadge(lineIsStarter(g,i))}</td><td>${ipStr(l.outs)}</td><td>${l.H}</td><td>${l.R}</td><td>${l.ER}</td><td>${l.BB}</td><td>${l.SO}</td><td>${np ? `${np}（${l.S||0}/${l.B||0}）` : "-"}</td><td>${(l.GO||0)}/${(l.AO||0)}</td></tr>`;
    });
    h += `</tbody></table>`;
  }
  if((g.media||[]).length){
    h += `<div class="rp-sec">照片 / 影片連結</div><p style="font-size:11.5px;line-height:1.9">`;
    g.media.forEach(m=>{ h += `${m.cap?esc(m.cap)+"：":""}${esc(m.url)}<br>`; });
    h += `</p>`;
  }

  h += `<div class="rp-foot"><span>${esc(state.teamName)} · 攻守數據中心</span><span>${inc?"AI 生成內容，僅供隊內娛樂分享參考":"本場比賽數據"}</span></div></div>`;
  return h;
}
async function downloadHighlightPDF(gid){
  const g = state.games.find(x=>x.id===gid); if(!g) return;
  const cb = document.getElementById("hlPdfInc-"+gid);
  const inc = !!g.aiHighlight && (cb ? cb.checked : hlPdfIncPref());
  const btn = document.getElementById("hlPdfBtn-"+gid);
  if(btn){ btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>產生中…`; }
  try{
    const ok = await loadPdfLibs();
    if(!ok) throw new Error("PDF 函式庫載入失敗，請檢查網路後重試");
    const stage = document.getElementById("pdfStage");
    stage.innerHTML = buildHighlightPdfHTML(gid, inc);
    await new Promise(r=>setTimeout(r, 120));   // 等待圖片渲染
    const canvas = await html2canvas(stage, {scale:2, backgroundColor:"#ffffff", logging:false});
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({unit:"mm", format:"a4", orientation:"portrait"});
    addCanvasPages(pdf, canvas, stage);
    pdf.save(`${state.teamName}_${inc?"賽後焦點":"賽後總結"}_${g.date}.pdf`);
    stage.innerHTML = "";
    toast("PDF 已下載");
  }catch(e){
    console.error(e);
    toast("PDF 產生失敗："+(e.message||"請稍後再試"));
  }
  if(btn){ btn.disabled = false; btn.textContent = "📄 下載賽後總結 PDF"; }
}
/* 球員個人頁 PDF：直接複製目前開著的個人頁（含目前所選的階級分頁），
   去掉所有操作按鈕（.pdf-hide / .edit-only / 關閉鈕），
   再套 .rp-page（表頭 th 改 static，避開 html2canvas sticky 移位）走同一套分頁流程。
   AI 個人分析（內容＋日期，#advOut）由「PDF 含 AI 分析」開關決定，預設關閉；開關狀態記在 localStorage 當個人偏好。*/
const PROF_PDF_AI_KEY = "profPdfIncAi";
function profPdfAiPref(){ try{ return localStorage.getItem(PROF_PDF_AI_KEY) === "1"; }catch(e){ return false; } }
function setProfPdfAiPref(on){ try{ localStorage.setItem(PROF_PDF_AI_KEY, on?"1":"0"); }catch(e){} }
function profPdfRowHTML(pid){
  return `<div class="frow pdf-hide" style="margin:8px 0;gap:10px;align-items:center">
      <button class="btn sm ghost" id="profPdfBtn" onclick="downloadProfilePDF('${pid}')">📄 下載個人頁 PDF</button>
      <label style="display:inline-flex;align-items:center;gap:4px;font-size:13px;cursor:pointer">
        <input type="checkbox" id="profPdfAi" ${profPdfAiPref()?"checked":""} onchange="setProfPdfAiPref(this.checked)"> PDF 含 AI 分析
      </label>
    </div>`;
}
async function downloadProfilePDF(pid){
  const p = getP(pid); const src = document.getElementById("modalBox");
  if(!p || !src) return;
  const cb = document.getElementById("profPdfAi");
  const incAi = cb ? cb.checked : profPdfAiPref();
  const btn = document.getElementById("profPdfBtn");
  if(btn){ btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>產生中…`; }
  try{
    const ok = await loadPdfLibs();
    if(!ok) throw new Error("PDF 函式庫載入失敗，請檢查網路後重試");
    const clone = src.cloneNode(true);
    clone.querySelectorAll(".pdf-hide, .edit-only, .modal-close").forEach(e=>e.remove());
    if(!incAi) clone.querySelectorAll("#advOut").forEach(e=>e.remove());  // 開關關閉時不放 AI 個人分析
    clone.querySelectorAll("[id]").forEach(e=>e.removeAttribute("id"));   // 避免與畫面上的元素 id 重複
    const stage = document.getElementById("pdfStage");
    stage.innerHTML = `<div class="rp-page" style="padding:0">${clone.innerHTML}
      <div class="rp-foot" style="margin:0 16px;padding-bottom:16px"><span>${esc(state.teamName)} · 攻守數據中心</span><span>產出日期：${todayStr()}</span></div></div>`;
    await new Promise(r=>setTimeout(r, 120));   // 等待圖片渲染
    const canvas = await html2canvas(stage, {scale:2, backgroundColor:"#ffffff", logging:false});
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({unit:"mm", format:"a4", orientation:"portrait"});
    addCanvasPages(pdf, canvas, stage);
    pdf.save(`${state.teamName}_${p.name}_個人紀錄_${todayStr()}.pdf`);
    stage.innerHTML = "";
    toast("PDF 已下載");
  }catch(e){
    console.error(e);
    toast("PDF 產生失敗："+(e.message||"請稍後再試"));
  }
  if(btn){ btn.disabled = false; btn.textContent = "📄 下載個人頁 PDF"; }
}
async function aiPickMVP(){
  const scope = document.getElementById("aiScope").value;
  let period, games;
  if(scope==="month"){
    period = document.getElementById("aiMonth").value;
    if(!period) return toast("請選擇月份");
    games = lvlGames().filter(g=>g.date.startsWith(period));
  }else if(scope==="tour"){
    period = document.getElementById("aiTour").value;
    if(!period) return toast("請選擇賽事名稱");
    // 依賽事名稱評選，不受頂部賽事篩選影響（僅套用目前階級與分隊）
    games = sortedGames().filter(g=> (lvl==="all"||(g.level||"U12")===lvl) && (squadFilter==="all"||(g.squad||"")===squadFilter) && (g.tour||"").trim()===period);
  }else{
    period = String(document.getElementById("aiYear").value||"").trim();
    if(!/^\d{4}$/.test(period)) return toast("請輸入年度，例：2026");
    games = lvlGames().filter(g=>g.date.startsWith(period));
  }
  if(!games.length) return toast("該期間沒有比賽資料");
  const hasBat = games.some(g=>(g.batting||[]).length), hasPit = games.some(g=>(g.pitching||[]).length);
  if(!hasBat && !hasPit) return toast("該期間尚無球員數據，請先登錄或匯入");
  if(!await aiGate("mvp")) return;
  const btn = document.getElementById("aiBtn");
  btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>AI 評選中…`;
  document.getElementById("aiResult").innerHTML = "";
  try{
    const scopeDesc = scope==="tour" ? `「${period}」這項賽事` : `${period} 期間`;
    const prompt = `你是少棒/青棒球隊的數據分析師。以下是「${state.teamName}」${scopeDesc}（階級：${lvl==="all"?"全隊":lvl}）的球員累積數據。
請評選一位「投手 MVP」與一位「野手 MVP」（野手依打擊表現）。評選需兼顧數據品質與樣本量（局數/打席太少者謹慎給獎）。
${statsDigest(games)}
只回傳 JSON，不要任何其他文字或 markdown 標記，格式：
{"pitcher":{"name":"姓名或null","reason":"50字內理由"},"fielder":{"name":"姓名或null","reason":"50字內理由"},"summary":"整體評語60字內"}
若某類別無足夠數據，name 填 null 並在 reason 說明。`;
    const text = await callClaude(prompt, false, "mvp");
    const r = parseAIJson(text);
    const findPid = n => { const p = state.players.find(p=>p.name===n); return p?p.id:null; };
    const honor = { id:uid(), type: scope==="month"?"monthly":scope==="tour"?"tournament":"yearly", period, level:lvl,
      pitcher: r.pitcher&&r.pitcher.name ? {pid:findPid(r.pitcher.name), name:r.pitcher.name, reason:r.pitcher.reason} : null,
      fielder: r.fielder&&r.fielder.name ? {pid:findPid(r.fielder.name), name:r.fielder.name, reason:r.fielder.reason} : null,
      summary: r.summary||"", created: Date.now() };
    document.getElementById("aiResult").innerHTML = `
      <div class="honor">
        <span class="tag">${honorScopeLabel(honor.type)} MVP 評選結果 · ${esc(period)}</span>
        <div class="who">⚾ 投手 MVP：<b>${honor.pitcher?esc(honor.pitcher.name):"從缺"}</b></div>
        <div class="why">${esc(honor.pitcher?honor.pitcher.reason:(r.pitcher&&r.pitcher.reason)||"數據不足")}</div>
        <div class="who" style="margin-top:8px">🏏 野手 MVP：<b>${honor.fielder?esc(honor.fielder.name):"從缺"}</b></div>
        <div class="why">${esc(honor.fielder?honor.fielder.reason:(r.fielder&&r.fielder.reason)||"數據不足")}</div>
        <div class="why" style="margin-top:8px">📝 ${esc(honor.summary)}</div>
        <div style="margin-top:10px"><button class="btn gold sm" onclick='saveHonor(${JSON.stringify(JSON.stringify(honor))})'>存入榮譽榜</button></div>
      </div>`;
  }catch(e){
    console.error(e);
    document.getElementById("aiResult").innerHTML = `<div class="ai-out">AI 評選失敗：${esc(e.message||"未知錯誤")}，請稍後再試。</div>`;
  }
  btn.disabled = false; btn.textContent = "🏆 AI 開始評選";
}
async function aiPlayerAdvice(pid){
  const p = getP(pid); if(!p) return;
  const allG = sortedGames();
  const myG = allG.filter(g => (g.batting||[]).some(l=>l.pid===pid) || (g.pitching||[]).some(l=>l.pid===pid));
  if(!myG.length) return toast("此球員尚無數據可分析");
  if(!await aiGate("advice")) return;
  const bat = battingAgg(allG)[pid], pit = pitchingAgg(allG)[pid];
  const last5 = myG.slice(-5);
  const b5 = battingAgg(last5)[pid], p5 = pitchingAgg(last5)[pid];
  const btn = document.getElementById("advBtn");
  btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>分析中…`;
  try{
    let d = `球員：${p.name}（${p.level||"U12"}${p.pos?"，守位 "+p.pos:""}${p.throws?"，"+p.throws+"投":""}${p.bats?"，"+(p.bats==="兩"?"左右開弓":p.bats+"打"):""}），出賽 ${myG.length} 場。\n`;
    const bs = batSplitAgg(allG, pid), ps2 = pitSplitAgg(allG, pid);
    if(bs.R.AB||bs.L.AB) d += `打擊拆分：對右投 ${bs.R.H}-${bs.R.AB}（OPS ${f3(bs.R.OPS)}），對左投 ${bs.L.H}-${bs.L.AB}（OPS ${f3(bs.L.OPS)}）。\n`;
    if(ps2.R.outs||ps2.L.outs) d += `投球拆分：對右打為主打線 ${ipStr(ps2.R.outs)} 局 ERA ${ps2.R.ERA===Infinity?"INF":f2(ps2.R.ERA)}，對左打為主 ${ipStr(ps2.L.outs)} 局 ERA ${ps2.L.ERA===Infinity?"INF":f2(ps2.L.ERA)}。\n`;
    if(bat) d += `生涯打擊：${bat.AB} 打數 ${bat.H} 安（二安${bat.d2}/三安${bat.d3}/全壘打${bat.HR}），四死 ${bat.BB}，三振 ${bat.SO}，盜壘 ${bat.SB}，AVG ${f3(bat.AVG)}，OBP ${f3(bat.OBP)}，SLG ${f3(bat.SLG)}，OPS ${f3(bat.OPS)}。\n`;
    if(b5) d += `近5場打擊：${b5.H}-${b5.AB}，OPS ${f3(b5.OPS)}，三振 ${b5.SO}，四死 ${b5.BB}。\n`;
    if(pit) d += `生涯投球：${ipStr(pit.outs)} 局，被安打 ${pit.H}，四死 ${pit.BB}，三振 ${pit.SO}，自責 ${pit.ER}，ERA ${pit.ERA===Infinity?"INF":f2(pit.ERA)}（依 U12 六局 / U15 七局制換算），WHIP ${f2(pit.WHIP)}，K/9 ${f2(pit.K9)}，BB/9 ${f2(pit.BB9)}${isFinite(pit.GOAO)?"，滾飛比 "+f2(pit.GOAO):""}${isFinite(pit.SPCT)?"，好球率 "+fpct(pit.SPCT):""}。\n`;
    if(p5) d += `近5場投球：${ipStr(p5.outs)} 局，ERA ${p5.ERA===Infinity?"INF":f2(p5.ERA)}，${p5.SO} K，${p5.BB} 四死。\n`;
    // 分時段對照：同一組指標分別列「兩個月前（基準）／近兩個月／近5場／前次分析之後」，讓 AI 判斷是否進步
    d += advWindowsText(pid, myG, p.aiAdvice);
    const prev = p.aiAdvice && p.aiAdvice.text
      ? `\n【前次 AI 分析（${new Date(p.aiAdvice.created).toLocaleDateString("zh-TW")}）】\n${p.aiAdvice.text}\n` : "";
    const prompt = `你是親切的青少棒球隊教練兼數據分析師。根據以下球員數據，用繁體中文寫一段給球員與家長看的分析（300字內）：包含 1)近況與亮點 2)與先前比較的變化：對照「兩個月前（基準）」與「近兩個月／近5場／近12打數／近8局投球」（近12打數、近8局投球不受出賽場數影響，最能反映近況）${prev?"，並逐一檢視前次分析提到的待加強項目（例如四壞球偏高、好球率）在「前次分析之後」與近期數據是否有改善，明確說出改善、持平或退步，並引用具體數字":"，指出哪些指標有明顯進步或退步，並引用具體數字"} 3)目前仍需加強之處 4)一個具體練習建議。只使用下列提供的數字，不可自行推算或編造；某時段局數或打數太少（如投球少於 3 局、打數少於 8）時，說明樣本還少、僅供參考，不要下定論。語氣正面鼓勵、以成長為導向，不要用表格或markdown符號，直接輸出文字。\n${d}${prev}`;
    const text = await callClaude(prompt, false, "advice");
    p.aiAdvice = { text: text.trim(), created: Date.now() };
    await save();
    document.getElementById("advOut").innerHTML = aiAdviceHTML(p.aiAdvice);
  }catch(e){
    document.getElementById("advOut").innerHTML = `<div class="ai-out">分析失敗：${esc(e.message||"未知錯誤")}，請稍後再試。</div>`;
  }
  btn.disabled = false; btn.textContent = "🤖 AI 個人分析與建議";
}
// AI 個人分析的分時段數據：每段列相同指標，供比較進步/退步。沒有該球員出賽的時段不列。
function advWindowsText(pid, myG, prevAdv){
  const c = new Date(); c.setMonth(c.getMonth()-2);
  const cut2m = `${c.getFullYear()}-${String(c.getMonth()+1).padStart(2,"0")}-${String(c.getDate()).padStart(2,"0")}`;
  const era = v => v===Infinity ? "INF" : f2(v);
  // mode："bat" 只列打擊、"pit" 只列投球、省略則兩者都列
  const line = (label, games, mode) => {
    if(!games.length) return "";
    const ag = battingAgg(games)[pid], ap = pitchingAgg(games)[pid];
    const b = mode==="pit" ? null : ag, pt = mode==="bat" ? null : ap;
    let s = `・${label}（${games.length} 場，${games[0].date}～${games[games.length-1].date}）`;
    if(b && b.PA) s += `打擊 ${b.H}-${b.AB}，打席 ${b.PA}，AVG ${f3(b.AVG)}，OBP ${f3(b.OBP)}，OPS ${f3(b.OPS)}，三振 ${b.SO}（三振率 ${fpct(b.SO/b.PA)}），四死 ${b.BB}，盜壘 ${b.SB}`;
    if(pt && pt.outs) s += `${b&&b.PA?"；":""}投球 ${ipStr(pt.outs)} 局，ERA ${era(pt.ERA)}，WHIP ${f2(pt.WHIP)}，四死 ${pt.BB}（BB/9 ${f2(pt.BB9)}），三振 ${pt.SO}（K/9 ${f2(pt.K9)}）${isFinite(pt.SPCT)?`，好球率 ${fpct(pt.SPCT)}`:""}${isFinite(pt.PPI)?`，每局用球 ${f2(pt.PPI)}`:""}`;
    return s + "。\n";
  };
  let t = "\n【分時段對照（比較進步用）】\n";
  t += line("兩個月前（基準）", myG.filter(g=>g.date < cut2m));
  t += line("近兩個月", myG.filter(g=>g.date >= cut2m));
  t += line("近5場", myG.slice(-5));
  // 依累積量往回取整場：近 12 打數、近 8 局投球（不拆單場，實際量會略多，數字列在該行）
  const recentBy = (val, need) => { const out = []; let s = 0;
    for(let i = myG.length-1; i >= 0 && s < need; i--){ const v = val(myG[i]); if(v > 0){ out.unshift(myG[i]); s += v; } }
    return out; };
  const mine = (g, k) => (g[k]||[]).filter(l=>l.pid===pid);
  t += line("近12打數", recentBy(g => mine(g,"batting").reduce((a,l)=>a+(+l.AB||0),0), 12), "bat");
  t += line("近8局投球", recentBy(g => mine(g,"pitching").reduce((a,l)=>a+(+l.outs||0),0), 24), "pit");
  if(prevAdv && prevAdv.created){
    const d = new Date(prevAdv.created);
    const day = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
    const after = myG.filter(g=>g.date > day);
    t += after.length ? line("前次分析之後", after) : `・前次分析（${day}）之後尚無新的出賽紀錄。\n`;
  }
  return t;
}
function aiAdviceHTML(adv){
  return `<div class="ai-out">${esc(adv.text)}</div><div class="hint ai-date" style="margin-top:4px">AI 分析日期：${new Date(adv.created).toLocaleDateString("zh-TW")}</div>`;
}

/* ───────── AI 判斷自責分 ───────── */
function toggleErPanel(gid){
  const el = document.getElementById("erPanel-"+gid);
  if(el) el.style.display = el.style.display === "none" ? "" : "none";
}
async function aiJudgeER(gid){
  const g = state.games.find(x=>x.id===gid); if(!g) return;
  const desc = document.getElementById("erDesc-"+gid).value.trim();
  if(!desc) return toast("請先描述失分過程（或先在下方新增講評）");
  const R = Math.max(0, Number(document.getElementById("pR-"+gid).value)||0);
  if(!R) return toast("請先在上方填入該投手的「失分」，AI 會在失分範圍內判定自責分");
  if(!await aiGate("er")) return;
  const pid = document.getElementById("pp-"+gid).value;
  const btn = document.getElementById("erBtn-"+gid);
  const out = document.getElementById("erOut-"+gid);
  btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>判定中…`;
  out.innerHTML = "";
  try{
    const prompt = `你是棒球比賽的官方記錄員。請依正式棒球規則判定投手的自責分（earned run）：
- 因守備失誤、捕逸而上壘、進壘或延長局面（該局本應三出局結束）所形成的得分，不計自責分；判斷時採「重建無失誤與捕逸局面」原則。
- 安打、四死球、觸身球、暴投、犧牲打、盜壘、野手選擇造成的得分，計自責分。
- 中繼接手時，壘上繼承跑者的失分責任歸原投手。
比賽：${g.date} vs ${g.opp}${pid?`，投手：${playerName(pid)}`:""}，該投手任內共失 ${R} 分。
現場記錄描述如下：
${desc}
只回傳 JSON，不要任何其他文字或 markdown：{"er":自責分數字,"reason":"判定過程與依據，100字內"}
自責分介於 0 到 ${R} 之間；若描述不足以完整判斷，做最合理判定並在 reason 說明所做的假設。`;
    const text = await callClaude(prompt, false, "er");
    const r = parseAIJson(text);
    const er = Math.max(0, Math.min(R, Number(r.er)||0));
    document.getElementById("pER-"+gid).value = er;
    pendingErAI[gid] = {pid, reason: r.reason||"", desc};
    out.innerHTML = `<div class="ai-out" style="margin:8px 0 0">⚖️ 判定自責分：<b>${er}</b>（失分 ${R}）
${esc(r.reason||"")}
已自動填入上方「自責分」欄位，確認無誤後再按「＋ 登錄」；AI 判定僅供參考，可自行修改。</div>`;
  }catch(e){
    console.error(e);
    out.innerHTML = `<div class="ai-out" style="margin:8px 0 0">判定失敗：${esc(e.message||"未知錯誤")}，請稍後再試或手動填寫。</div>`;
  }
  btn.disabled = false; btn.textContent = "⚖️ AI 判定自責分";
}


/* ───────── 球探報告 PDF ───────── */
function scoutCardHTML(sc, saved){
  const kp = (sc.keyPlayers||[]).map((k,i)=>`<tr>
    <td class="l"><b>${esc(k.name)}</b></td><td>${esc(k.role||"")}${k.hand&&k.hand!=="不明"?`（${esc(k.hand)}）`:""}</td><td class="l">${esc(k.note||"")}</td>
    ${saved?`<td><button class="del" onclick="delKeyPlayer('${sc.id}',${i})">✕</button></td>`:"<td></td>"}</tr>`).join("");
  return `
    <div style="font-size:15px;font-weight:700">🔍 對手：${esc(sc.opp)}
      <span class="src-tag src-${sc.source}">${sc.source==="ai"?"網路情蒐":sc.source==="url"?"網頁分析":"手動"}</span>
      ${sc.group?`<span class="hint" style="font-weight:400;margin-left:8px">${esc(sc.group)}</span>`:""}
      ${saved?`<span class="hint" style="font-weight:400;margin-left:8px">${new Date(sc.created).toLocaleDateString("zh-TW")}</span>`:""}
    </div>
    <div style="font-size:14px;margin:8px 0">${esc(sc.summary||"")}</div>
    ${kp?`<div class="tblwrap"><table style="min-width:420px"><thead><tr><th class="l">指標人物</th><th>角色（左右）</th><th class="l">留意說明</th><th></th></tr></thead><tbody>${kp}</tbody></table></div>`
       :`<div class="hint">尚無指標人物。</div>`}
    ${saved?`<div class="frow edit-only" style="margin:6px 0">
      <input id="kn-${sc.id}" placeholder="姓名/背號" style="width:100px">
      <select id="kr-${sc.id}" style="width:84px"><option>投手</option><option>打者</option><option>其他</option></select>
      <select id="kh-${sc.id}" style="width:78px"><option>不明</option><option>右</option><option>左</option></select>
      <input id="kt-${sc.id}" placeholder="留意說明" style="flex:1;min-width:150px">
      <button class="btn sm" onclick="addKeyPlayer('${sc.id}')">＋ 指標人物</button>
    </div>`:""}
    ${sc.strategy?`<div class="comment" style="border-left-color:var(--edge)"><b>應對建議：</b>${esc(sc.strategy)}</div>`:""}
    ${sc.sources?`<div class="hint">資料來源：${esc(sc.sources)}</div>`:""}`;
}

function renderNetBanner(){
  const el = document.getElementById("netBanner");
  if(!el) return;
  if(netOK === true){
    el.innerHTML = `<div class="hint" style="background:var(--ok-bg);border:1px solid var(--ok-line);border-radius:8px;padding:8px 12px;margin:10px 0">✅ 外部連線正常，AI 網路情蒐與網頁分析可以使用。${(role==="admin"||role==="editor") && !aiEnabled() ? "（AI 功能尚未設定 API Key，請管理者到「權限管理 → AI 功能設定」啟用）" : ""}</div>`;
  }else if(netOK === false){
    el.innerHTML = `<div style="background:var(--gold-bg);border:1px solid var(--gold-line);border-radius:8px;padding:12px;margin:10px 0;font-size:14px">
      <b>⚠️ 目前連不上外部代理服務</b>，「指定成績網頁分析」與備援搜尋暫時無法使用；「AI 網路情蒐」不受影響（用 AI 內建網路搜尋）。<br><br>
      也可以改用半自動流程：<br>
      1️⃣ 在 Claude 對話中請 Claude 幫忙：「幫我情蒐○○隊／○○選手」<br>
      2️⃣ 把結果貼到下方「<b>半自動情蒐</b>」解析存檔，全隊即可查看，比賽卡片也會自動連結</div>`;
  }else{
    el.innerHTML = "";
  }
}
function scModeChange(){
  const isP = document.getElementById("scMode").value === "player";
  document.getElementById("scPlayerFld").style.display = isP ? "" : "none";
  document.getElementById("scOppLbl").textContent = isP ? "所屬球隊（選填）" : "對手隊名";
  document.getElementById("scOpp").placeholder = isP ? "例：向上" : "例：向上";
}
function gotoScout(sid){
  document.querySelector('[data-tab="scout"]').click();
  setTimeout(()=>{
    const el = document.getElementById("sc-"+sid);
    if(el){ el.scrollIntoView({behavior:"smooth",block:"center"}); el.classList.add("flash");
      setTimeout(()=>el.classList.remove("flash"), 2000); }
  }, 60);
}
function renderReportOptions(){
  const sel = document.getElementById("rpScout");
  if(!sel) return;
  const cur = rpScoutIds();
  const list = visibleScouts().slice().reverse();
  sel.innerHTML = list.length ? list.map(s=>
      `<label style="display:flex;align-items:center;gap:6px;font-size:14px;color:var(--ink);padding:4px 0;cursor:pointer"><input type="checkbox" style="width:auto;flex:none" value="${s.id}"${cur.includes(s.id)?" checked":""}>${esc(s.opp)}（${new Date(s.created).toLocaleDateString("zh-TW")}）</label>`).join("")
    : `<div class="hint">尚無情蒐報告（不含對手情蒐）</div>`;
}
// 目前勾選的對手情蒐 id（依情蒐清單順序）
function rpScoutIds(){
  const box = document.getElementById("rpScout");
  return box ? [...box.querySelectorAll("input:checked")].map(i=>i.value) : [];
}
function rpScoutSel(){
  const ids = rpScoutIds();
  return ids.map(id=>state.scouts.find(s=>s.id===id)).filter(Boolean);
}
function loadScript(src){
  return new Promise(res=>{ const s=document.createElement("script"); s.src=src; s.onload=res; s.onerror=res; document.head.appendChild(s); });
}
async function loadPdfLibs(){
  if(typeof html2canvas === "undefined")
    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js");
  if(!(window.jspdf && window.jspdf.jsPDF))
    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js");
  return (typeof html2canvas !== "undefined") && window.jspdf && window.jspdf.jsPDF;
}
function buildScoutReportHTML(){
  const w = document.getElementById("rpWin").value;
  const note = document.getElementById("rpNote").value.trim();
  const scs = rpScoutSel();
  const games = windowGames(w);
  const winTxt = w==="all" ? "全部賽事" : w==="1m" ? "近一個月" : "近 " + w + " 場";
  const lvlTxt = lvl==="all" ? "全隊" : lvl;
  const tourTxt = tourFilter==="all" ? "" : tourFilter;   // 頂部選取的賽事名稱，全部時不顯示
  const squadTxt = squadFilter==="all" ? "" : squadFilter+"隊";
  const logo = document.querySelector(".sb-logo") ? document.querySelector(".sb-logo").src : "";

  const wn = games.filter(g=>gameResult(g)==="W").length;
  const ln = games.filter(g=>gameResult(g)==="L").length;
  const tn = games.length - wn - ln;
  const rs = games.reduce((s,g)=>s+g.us,0), ra = games.reduce((s,g)=>s+g.them,0);
  const bAgg = battingAgg(games), pAgg = pitchingAgg(games);
  const tb = sumBat(bAgg), tp = sumPit(pAgg);
  // 區間不是「全部賽事」時，指標卡加「全季」比較（同階級/賽事/分隊篩選、區間=全部）
  let full = null;
  if(w!=="all"){ const fg = lvlGames(); full = {bat:sumBat(battingAgg(fg)), pit:sumPit(pitchingAgg(fg))}; }
  const cmp = (cur, base, fmt, lowerBetter) => full ? ovCmp(cur, base, fmt, lowerBetter) : "";
  // 章節動態編號：依實際輸出的章節依序給號（含/不含對手情蒐、無打者/投手資料時都不會跳號）
  let secNo = 0;
  const secNum = () => "一二三四五六七八九十"[secNo++] + "、";

  let h = `<div class="rp-page">
    <div class="rp-head">
      ${logo?`<img src="${logo}" alt="">`:""}
      <div><h1>親子勇士 球探報告</h1>
        <div class="sub">SCOUTING REPORT · ${lvlTxt}${tourTxt?" · "+esc(tourTxt):""}${squadTxt?" · "+squadTxt:""} · 產生日期 ${new Date().toLocaleDateString("zh-TW")}</div></div>
      ${scs.length?`<div class="rp-vs">對戰對手<br><b>${scs.map(s=>esc(s.opp)).join("、")}</b></div>`:""}
    </div>`;

  if(scs.length){
    const allManual = scs.every(s=>s.source==="manual");
    h += `<div class="rp-sec">${secNum()}對手情蒐${allManual?"（教練觀察）":"（AI 整理，請自行核對）"}</div>`;
    scs.forEach(sc=>{
      if(scs.length>1) h += `<p style="font-size:13px"><b>▍對手：${esc(sc.opp)}${sc.source==="manual"?"（教練觀察）":""}</b></p>`;
      h += oppReportHTML(sc);
      if(sc.summary) h += `<p><b>整體觀察：</b>${esc(sc.summary)}</p>`;
      if((sc.keyPlayers||[]).length){
        h += `<table><tbody><tr><th class="l">指標人物</th><th>角色</th><th>左右</th><th class="l">留意說明</th></tr>`;
        sc.keyPlayers.forEach(k=>{
          h += `<tr><td class="l"><b>${esc(k.name)}</b></td><td>${esc(k.role||"—")}</td><td>${esc(k.hand||"不明")}</td><td class="l">${esc(k.note||"")}</td></tr>`;
        });
        h += `</tbody></table>`;
      }
      if(sc.strategy) h += `<p><b>🎯 應對建議：</b>${esc(sc.strategy)}</p>`;
      if(sc.sources) h += `<p style="color:#999;font-size:10.5px">來源：${esc(sc.sources)}</p>`;
    });
  }

  h += `<div class="rp-sec">${secNum()}我方球隊近況（${winTxt}）</div>`;
  if(!games.length){
    h += ovTrendBlock(games, w, true).html;
  }else{
    // 近況圖表與總覽同一套：1–3 場比賽卡片／4 場以上得失分差圖 + 累計打擊率、防禦率
    h += `<div class="rp-cards">
      <div class="rp-card"><div class="v">${wn}-${ln}-${tn}</div><div class="k">戰績</div></div>
      <div class="rp-card"><div class="v">${rs} : ${ra}</div><div class="k">得失分</div></div>
      <div class="rp-card"><div class="v">${f3(tb.AVG)}</div><div class="k">團隊打擊率</div>${cmp(tb.AVG, full&&full.bat.AVG, f3)}</div>
      <div class="rp-card"><div class="v">${f3(tb.OPS)}</div><div class="k">團隊 OPS</div>${cmp(tb.OPS, full&&full.bat.OPS, f3)}</div>
      <div class="rp-card"><div class="v">${f2(tp.ERA)}</div><div class="k">團隊防禦率</div>${cmp(tp.ERA, full&&full.pit.ERA, f2, true)}</div>
      <div class="rp-card"><div class="v">${f2(tp.WHIP)}</div><div class="k">團隊 WHIP</div>${cmp(tp.WHIP, full&&full.pit.WHIP, f2, true)}</div>
    </div>
    ${ovTrendBlock(games, w, true).html}`;

    const bRows = state.players.filter(p=>bAgg[p.id] && bAgg[p.id].PA>0)
      .map(p=>({p,m:bAgg[p.id]})).sort((a,b)=>(b.m.OPS||0)-(a.m.OPS||0));
    if(bRows.length){
      h += `<div class="rp-sec">${secNum()}我方打者近況</div>
      <table><tbody><tr><th class="l">球員</th><th>投打</th><th>場次</th><th>打數</th><th>安打</th><th>全壘打</th><th>四死</th><th>打點</th><th>三振</th><th>盜壘</th><th>打擊率</th><th>上壘率</th><th>長打率</th><th>OPS</th></tr>`;
      bRows.forEach(({p,m})=>{
        const hand = (p.throws?p.throws+"投":"") + (p.bats?(p.bats==="兩"?"左右":p.bats)+"打":"") || "—";
        h += `<tr><td class="l"><b>${esc(p.name)}</b>${p.num?` #${esc(p.num)}`:""}</td><td>${hand}</td>
          <td>${m.gp}</td><td>${m.AB}</td><td>${m.H}</td><td>${m.HR}</td><td>${m.BB}</td><td>${m.RBI}</td><td>${m.SO}</td><td>${m.SB}</td>
          <td>${f3(m.AVG)}</td><td>${f3(m.OBP)}</td><td>${f3(m.SLG)}</td><td><b>${f3(m.OPS)}</b></td></tr>`;
      });
      h += `</tbody></table>`;
    }
    const pRows = state.players.filter(p=>pAgg[p.id] && pAgg[p.id].outs>0)
      .map(p=>({p,m:pAgg[p.id]})).sort((a,b)=>(isFinite(a.m.ERA)?a.m.ERA:1e9)-(isFinite(b.m.ERA)?b.m.ERA:1e9));
    if(pRows.length){
      h += `<div class="rp-sec">${secNum()}我方投手近況</div>
      <table><tbody><tr><th class="l">球員</th><th>投</th><th>場次</th><th>局數</th><th>被安打</th><th>四死</th><th>三振</th><th>防禦率</th><th>WHIP</th><th>K/9</th><th>滾飛比</th><th>用球數(好球/壞球)</th><th>好球率</th></tr>`;
      pRows.forEach(({p,m})=>{
        h += `<tr><td class="l"><b>${esc(p.name)}</b>${p.num?` #${esc(p.num)}`:""}</td><td>${p.throws?p.throws+"投":"—"}</td>
          <td>${m.gp}</td><td>${ipStr(m.outs)}</td><td>${m.H}</td><td>${m.BB}</td><td>${m.SO}</td>
          <td><b>${m.ERA===Infinity?"INF":f2(m.ERA)}</b></td><td>${f2(m.WHIP)}</td><td>${f2(m.K9)}</td><td>${m.GOAO===Infinity?"全滾":isFinite(m.GOAO)?f2(m.GOAO):"-"}</td><td>${m.NP ? `${m.NP}（${m.S||0}/${m.B||0}）` : "-"}</td><td>${fpct(m.SPCT)}</td></tr>`;
      });
      h += `</tbody></table>
      <p style="color:#999;font-size:10.5px">防禦率依比賽階級局制換算（U12 ${(state.eraBases||{}).U12||6} 局 / U15 ${(state.eraBases||{}).U15||7} 局 / U18 ${(state.eraBases||{}).U18||7} 局 / OB ${(state.eraBases||{}).OB||9} 局）。</p>`;
      h += pitcherGameLogHTML(games, pRows.map(r=>r.p), secNum());
    }
  }

  if(note) h += `<div class="rp-sec">教練註記</div><div class="rp-note">${esc(note)}</div>`;
  h += `<div class="rp-foot"><span>親子勇士 WARRIORS · 攻守數據中心</span><span>本報告數據僅供隊內參考</span></div></div>`;
  return h;
}
// 我方投手逐場明細：依彙總表的投手順序分組，每位投手的場次由新到舊（同日依建立順序反序）
function pitcherGameLogHTML(games, pitchers, secLabel){
  const dash = v => (v === undefined || v === null || v === "" || (typeof v === "number" && !isFinite(v))) ? "-" : v;
  // 每位投手的區塊前都重複一次表頭（第一格放投手姓名，跨頁補畫表頭時也看得出是誰），列數多時不用回頭找欄位名稱；同一張表內重複，欄寬才會對齊
  const head = p => `<tr><th class="l">${esc(p.name)}${p.num?` #${esc(p.num)}`:""}</th><th>日期</th><th class="l">對手</th><th>先發</th><th>局數</th><th>被安打</th><th>自責分</th><th>防禦率</th><th>四死</th><th>三振</th><th>滾飛比</th><th>用球數(好球/壞球)</th></tr>`;
  const byNew = [...games].sort((a,b)=> b.date.localeCompare(a.date) || (b.created||0)-(a.created||0));
  let rows = "";
  pitchers.forEach(p=>{
    const apps = [];
    byNew.forEach(g=>(g.pitching||[]).forEach((l,i)=>{ if(l.pid===p.id) apps.push({g,l,i}); }));
    if(!apps.length) return;
    if(rows) rows += `<tr><td colspan="12" style="border:none;padding:0;height:10px"></td></tr>`;   // 投手之間留白
    rows += head(p);
    apps.forEach(({g,l,i})=>{
      const outs = l.outs||0, er = l.ER, np = (l.S||0)+(l.B||0);
      const era = typeof er !== "number" ? "-" : outs ? f2(er*eraBaseOf(g.level)*3/outs) : (er>0 ? "INF" : "-");
      const go = l.GO||0, ao = l.AO||0;
      const goao = ao ? f2(go/ao) : go ? "全滾" : "-";
      rows += `<tr>
        <td class="l"></td>
        <td>${esc(g.date.replace(/-/g,"/"))}</td><td class="l">${esc(g.opp)}</td><td>${lineIsStarter(g,i)?startBadge(true):""}</td>
        <td>${ipStr(outs)}</td><td>${dash(l.H)}</td><td>${dash(er)}</td><td>${era}</td><td>${dash(l.BB)}</td><td>${dash(l.SO)}</td>
        <td>${goao}</td><td>${np ? `${np}（${l.S||0}/${l.B||0}）` : "-"}</td></tr>`;
    });
  });
  if(!rows) return "";
  return `<div class="rp-sec">${secLabel}我方投手逐場明細</div>
    <table><tbody>${rows}</tbody></table>
    <p style="color:#999;font-size:10.5px">單場防禦率依該場階級局制換算；滾飛比＝滾地出局 ÷ 飛球出局。</p>`;
}

// 把 html2canvas 畫好的整張長圖切成 A4 頁：切點避開表格列、段落、卡片中間，
// 章節標題與表頭列會和下一列黏在一起，不會單獨落在頁尾
function addCanvasPages(pdf, canvas, stage){
  const pageW = 210, pageH = 297, marginTop = 10, marginBottom = 10;   // mm；第 2 頁起加上邊界
  const ratio = canvas.width / stage.offsetWidth;                      // 畫布 px / CSS px
  const pxPerMm = canvas.width / pageW;
  const base = stage.getBoundingClientRect().top;
  const blocks = [];                                                   // [top, bottom]（CSS px）不可切斷的區塊
  const box = el => { const r = el.getBoundingClientRect(); return [r.top - base, r.bottom - base]; };
  // 表頭列（含 th 的 tr）與所屬表格底部：換頁落在表格中間時，新頁頂端補畫最近的表頭
  const heads = [...stage.querySelectorAll("tr")].filter(tr=>tr.querySelector("th")).map(tr=>{
    const [t, b] = box(tr);
    return {t: t * ratio, b: b * ratio, tableB: box(tr.closest("table"))[1] * ratio};
  });
  stage.querySelectorAll("tr, .rp-head, .rp-cards, .ov-chart, .ov-game, .ov-empty, .rp-note, .rp-foot, .rp-page > p, .rp-page > div > p, .rp-sec, img").forEach(el=>{
    let [t, b] = box(el);
    if(el.matches(".rp-sec")){                                         // 標題黏住後面：表格則黏到第一筆資料列
      const nx = el.nextElementSibling;
      if(nx){ const rows = nx.querySelectorAll ? nx.querySelectorAll("tr") : [];
        b = Math.max(b, (rows.length > 1 ? box(rows[1]) : box(nx))[1]); }
    }else if(el.matches("tr") && el.querySelector("th") && el.nextElementSibling){
      b = Math.max(b, box(el.nextElementSibling)[1]);                  // 表頭列黏住第一筆資料
    }
    blocks.push([t * ratio, b * ratio]);
  });
  let y = 0, page = 0;
  while(y < canvas.height - 1){
    const top = page ? marginTop : 0;
    // 本頁若從表格中段開始（且第一列不是表頭本身），取該段最近的表頭列在頂端重畫
    const rep = page ? heads.filter(h => h.b <= y + 1 && h.tableB > y + 1).pop() : null;
    const repH = (rep && !heads.some(h => Math.abs(h.t - y) < 2)) ? Math.round(rep.b - rep.t) : 0;
    const avail = (pageH - top - marginBottom) * pxPerMm - repH;
    let cut = Math.min(y + avail, canvas.height);
    if(cut < canvas.height){
      // 找出跨越切點的區塊，把切點往上提到它們的頂端（區塊本身比一頁還高時才硬切）
      let moved = true;
      while(moved){
        moved = false;
        for(const [t, b] of blocks){
          if(t < cut - 0.5 && b > cut + 0.5 && t > y + 1){ cut = t; moved = true; }
        }
      }
      if(cut <= y + 1) cut = Math.min(y + avail, canvas.height);
    }
    const sliceH = Math.ceil(cut - y);
    const slice = document.createElement("canvas");
    slice.width = canvas.width; slice.height = sliceH + repH;
    const ctx = slice.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, slice.width, slice.height);
    if(repH) ctx.drawImage(canvas, 0, Math.round(rep.t), canvas.width, repH, 0, 0, canvas.width, repH);
    ctx.drawImage(canvas, 0, y, canvas.width, sliceH, 0, repH, canvas.width, sliceH);
    if(page > 0) pdf.addPage();
    pdf.addImage(slice.toDataURL("image/jpeg", 0.92), "JPEG", 0, top, pageW, slice.height / pxPerMm);
    y += sliceH; page++;
  }
  return page;
}
function previewScoutPDF(){
  const box = document.getElementById("rpPreview");
  if(box.style.display !== "none"){ box.style.display = "none"; return; }
  box.innerHTML = `<div style="transform-origin:top left;background:#fff">${buildScoutReportHTML()}</div>`;
  box.style.display = "block";
}
async function downloadScoutPDF(){
  const btn = document.getElementById("rpBtn");
  btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>載入產生器…`;
  try{
    const ok = await loadPdfLibs();
    if(!ok) throw new Error("PDF 函式庫載入失敗，請檢查網路後重試");
    const stage = document.getElementById("pdfStage");
    stage.innerHTML = buildScoutReportHTML();
    btn.innerHTML = `<span class="spinner"></span>排版轉換中…`;
    await new Promise(r=>setTimeout(r, 120)); // 等待圖片渲染
    const canvas = await html2canvas(stage, {scale:2, backgroundColor:"#ffffff", logging:false});
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({unit:"mm", format:"a4", orientation:"portrait"});
    addCanvasPages(pdf, canvas, stage);
    const opps = rpScoutSel().map(s=>s.opp);
    const oppName = opps.slice(0,3).join("、") + (opps.length>3 ? "等" : "");
    pdf.save(`親子勇士球探報告${oppName?"-vs"+oppName:""}-${new Date().toISOString().slice(0,10)}.pdf`);
    stage.innerHTML = "";
    toast("PDF 已下載");
  }catch(e){
    console.error(e);
    toast("PDF 產生失敗：" + (e.message||"請稍後再試"));
  }
  btn.disabled = false; btn.textContent = "📄 產生並下載 PDF";
}

/* ───────── 榮譽殿堂 ───────── */
function showImpFormat(){
  document.getElementById("impFormat").textContent = IMP_FORMATS[document.getElementById("impType").value];
}

/* ───────── 對手數據（就是棒） ─────────
   資料由本機排程 tools/myscore-sync/sync.py 產生，編輯者在此匯入。
   結構：teams/warriors/oppStats/{gameId}，一個分組（聯盟）一份文件，內含全部隊伍。
   刻意不放進 COLLS / state：只在開啟情蒐頁時讀一次，不做即時訂閱，也不經過 save()。
   隊伍一律以「分組 + teamId」識別：同一隊名可能出現在不同分組。*/
const OPP_SCHEMA = 1;
const OPP_MAX_DOC = 900000;   // Firestore 單一文件上限 1MB，留一點餘裕
let oppGroups = null;         // null＝尚未載入
let oppLoading = false, oppLoadErr = "", oppGroupId = "", oppTeamId = 0;
let oppPending = null;        // 匯入預覽中的資料
let oppPasteCtx = null;       // 複製提問時的 {opp, group}，貼回報告時用來標記分組
async function oppLoad(force){
  if(oppLoading || (oppGroups && !force) || !fs()) return;
  oppLoading = true;
  try{
    const s = await col("oppStats").get();
    const rank = g => { const i = LEVELS.indexOf(g.level); return i<0 ? LEVELS.length : i; };
    oppGroups = s.docs.map(d=>d.data()).sort((a,b)=> rank(a)-rank(b) || a.gameId-b.gameId);
    oppLoadErr = "";
  }catch(e){
    console.error("對手數據讀取失敗", e);
    oppLoadErr = e.code==="permission-denied" ? "沒有讀取權限：Firebase 安全規則可能尚未更新。" : "對手數據讀取失敗："+(e.code||e.message||"請檢查網路");
  }
  oppLoading = false;
  renderOppStats();
}
function oppVisibleGroups(){ return (oppGroups||[]).filter(g=> lvl==="all" || g.level===lvl); }
function oppCurrentGroup(){ return oppVisibleGroups().find(g=>String(g.gameId)===oppGroupId) || null; }
function oppGroupChange(v){ oppGroupId = v; oppTeamId = 0; renderOppStats(); }
function oppPickTeam(id){ oppTeamId = oppTeamId===id ? 0 : id; renderOppStats(); }
const oppVal = (v, fn) => typeof v==="number" ? fn(v) : esc(v==null||v==="" ? "-" : v);
const oppNum2 = v => oppVal(v, x=>x.toFixed(2));
const oppNum3 = v => oppVal(v, x=>x.toFixed(3));
const oppRec = t => `${t.w}勝${t.l}敗${t.t?t.t+"和":""}`;
function oppRuns(t){
  return (t.games||[]).reduce((a,x)=>{ if(x.result){ a.rf += x.us; a.ra += x.them; } return a; }, {rf:0, ra:0});
}
function renderOppStats(){
  const sel = document.getElementById("oppGroup"), box = document.getElementById("oppView");
  if(!sel || !box) return;
  const list = oppVisibleGroups();
  if(!list.some(g=>String(g.gameId)===oppGroupId)){ oppGroupId = list.length ? String(list[0].gameId) : ""; oppTeamId = 0; }
  sel.innerHTML = list.length
    ? list.map(g=>`<option value="${g.gameId}"${String(g.gameId)===oppGroupId?" selected":""}>${esc(g.group)}</option>`).join("")
    : `<option value="">（尚無分組）</option>`;
  if(oppLoadErr){ box.innerHTML = `<div class="empty">${esc(oppLoadErr)}</div>`; return; }
  if(!oppGroups){ box.innerHTML = `<div class="hint" style="margin-top:8px">載入中…</div>`; return; }
  const g = oppCurrentGroup();
  if(!g){ box.innerHTML = `<div class="empty">${oppGroups.length?"目前階級沒有對手數據。":"尚未匯入對手數據。"}</div>`; return; }
  const rows = g.teams.slice().sort((a,b)=>a.rank-b.rank).map(t=>{
    const r = oppRuns(t), dec = t.w+t.l;
    return `<tr class="opp-row${t.teamId===oppTeamId?" on":""}" onclick="oppPickTeam(${Number(t.teamId)})">
      <td>${esc(t.rank)}</td><td class="l"><b>${esc(t.name)}</b>${t.stale?` <span class="hint">（舊資料）</span>`:""}</td>
      <td>${esc(t.w)}</td><td>${esc(t.l)}</td><td>${esc(t.t)}</td><td>${dec?(t.w/dec).toFixed(3):"-"}</td><td>${r.rf}</td><td>${r.ra}</td></tr>`;
  }).join("");
  const team = g.teams.find(t=>t.teamId===oppTeamId);
  box.innerHTML = `<div class="hint" style="margin-top:10px">${esc(g.tournament||"")}｜網站更新 ${esc(g.siteUpdated||"未知")}｜抓取 ${esc((g.syncedAt||"").replace("T"," ").slice(0,16))}</div>
    <div class="subhead">分組戰績（點隊伍看詳細）</div>
    <div class="tblwrap"><table style="min-width:440px"><thead><tr><th>排名</th><th class="l">球隊</th><th>勝</th><th>敗</th><th>和</th><th>勝率</th><th>得分</th><th>失分</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${team ? oppTeamHTML(team) : ""}`;
}
function oppTeamHTML(t){
  const G = {W:"勝",L:"敗",T:"和"};
  const games = (t.games||[]).map(x=>`<tr><td>${esc(x.date)}</td><td class="l">${esc(x.opp)}</td><td>${x.result?`${esc(x.us)} : ${esc(x.them)}`:"-"}</td><td>${x.result?G[x.result]:"未賽"}</td><td class="l">${esc(x.venue||"")}</td></tr>`).join("");
  const bat = (t.batting||[]).slice().sort((a,b)=>(b.PA||0)-(a.PA||0)).map(p=>`<tr><td>${esc(p.num)}</td><td class="l">${esc(p.name)}</td><td>${esc(p.G)}</td><td>${esc(p.PA)}</td><td>${esc(p.AB)}</td><td>${esc(p.H)}</td><td>${esc(p.d2)}</td><td>${esc(p.d3)}</td><td>${esc(p.HR)}</td><td>${esc(p.BB)}</td><td>${esc(p.SO)}</td><td>${esc(p.RBI)}</td><td>${esc(p.R)}</td><td>${oppNum3(p.AVG)}</td><td>${oppNum3(p.OBP)}</td><td>${oppNum3(p.SLG)}</td></tr>`).join("");
  const pit = (t.pitching||[]).slice().sort((a,b)=>parseFloat(b.IP||0)-parseFloat(a.IP||0)).map(p=>`<tr><td>${esc(p.num)}</td><td class="l">${esc(p.name)}</td><td>${esc(p.G)}</td><td>${esc(p.W)}</td><td>${esc(p.L)}</td><td>${esc(p.SV)}</td><td>${esc(p.IP)}</td><td>${esc(p.H)}</td><td>${esc(p.HR)}</td><td>${esc(p.BB)}</td><td>${esc(p.SO)}</td><td>${esc(p.R)}</td><td>${esc(p.ER)}</td><td>${oppNum3(p.AVG)}</td><td>${oppNum2(p.ERA)}</td></tr>`).join("");
  return `<div class="frow" style="justify-content:space-between;margin-top:14px;align-items:center">
      <div style="font-size:15px;font-weight:700">${esc(t.name)}（${oppRec(t)}）</div>
      <button class="btn ghost sm edit-only" onclick="oppCopyPrompt()">複製情蒐提問（含數據）</button>
    </div>
    <div class="subhead">賽程結果</div>
    ${games?`<div class="tblwrap"><table style="min-width:420px"><thead><tr><th>日期</th><th class="l">對手</th><th>比分</th><th>結果</th><th class="l">場地</th></tr></thead><tbody>${games}</tbody></table></div>`:`<div class="hint">尚無賽程。</div>`}
    <div class="subhead">打者</div>
    ${bat?`<div class="tblwrap"><table style="min-width:680px"><thead><tr><th>背號</th><th class="l">球員</th><th>場</th><th>打席</th><th>打數</th><th>安打</th><th>二安</th><th>三安</th><th>全壘打</th><th>四壞</th><th>三振</th><th>打點</th><th>得分</th><th>打擊率</th><th>上壘率</th><th>長打率</th></tr></thead><tbody>${bat}</tbody></table></div>`:`<div class="hint">尚無打擊數據。</div>`}
    <div class="subhead">投手</div>
    ${pit?`<div class="tblwrap"><table style="min-width:640px"><thead><tr><th>背號</th><th class="l">球員</th><th>場</th><th>勝</th><th>敗</th><th>救援</th><th>局數</th><th>被安打</th><th>被全壘打</th><th>四壞</th><th>三振</th><th>失分</th><th>自責分</th><th>被打擊率</th><th>防禦率</th></tr></thead><tbody>${pit}</tbody></table></div>`:`<div class="hint">尚無投球數據。</div>`}`;
}
function oppBuildPrompt(g, t){
  const G = {W:"勝",L:"敗",T:"和"};
  const stand = g.teams.slice().sort((a,b)=>a.rank-b.rank).map(x=>`${x.rank}. ${x.name} ${oppRec(x)}`).join("\n");
  const games = (t.games||[]).map(x=> x.result ? `${x.date} 對 ${x.opp} ${x.us}:${x.them}（${G[x.result]}）` : `${x.date} 對 ${x.opp}（未賽）`).join("\n");
  const bat = (t.batting||[]).map(p=>`${p.num} ${p.name}：${p.G}場 ${p.PA}打席 ${p.AB}打數 ${p.H}安 二安${p.d2} 三安${p.d3} 全壘打${p.HR} 四壞${p.BB} 三振${p.SO} 打點${p.RBI} 得分${p.R} 打擊率${p.AVG} 上壘率${p.OBP} 長打率${p.SLG}`).join("\n");
  const pit = (t.pitching||[]).map(p=>`${p.num} ${p.name}：${p.G}場 ${p.W}勝${p.L}敗${p.SV}救援 ${p.IP}局 被安${p.H} 被全壘打${p.HR} 四壞${p.BB} 三振${p.SO} 失分${p.R} 自責${p.ER} 防禦率${p.ERA}`).join("\n");
  return `請幫我做賽前情蒐。我的球隊是「${state.teamName}」，即將與「${t.name}」對戰。以下是「就是棒」(myscore.games) 網站的公開數據（姓名第二字遮蔽屬正常現象，請沿用原寫法）。
請只依據這些數據整理：近況與風格、需要留意的指標球員（投手/打者，須引用實際數字）與原因、我方應對建議。比較時請以同分組的隊伍為基準，不可編造。keyPlayers 挑 2~4 位最需留意者。
${SCOUT_JSON_SPEC}

【賽事】${g.tournament||""}
【分組】${g.group}
【資料更新】網站 ${g.siteUpdated||"未知"}

【分組戰績】
${stand}

【${t.name} 賽程結果】
${games||"無"}

【打者】
${bat||"無"}

【投手】
${pit||"無"}`;
}
async function oppCopyPrompt(){
  const g = oppCurrentGroup(), t = g && g.teams.find(x=>x.teamId===oppTeamId);
  if(!t || !guardEdit(g.level)) return;
  document.getElementById("scMode").value = "team";
  scModeChange();
  document.getElementById("scOpp").value = t.name;
  oppPasteCtx = { opp:t.name, group:g.group };
  await copyText(oppBuildPrompt(g, t), "提問已複製：貼到 Claude Desktop 對話，再把回覆貼回下方半自動情蒐");
}
function oppValidate(d){
  if(!d || d.schema!==OPP_SCHEMA || !Array.isArray(d.groups) || !d.groups.length || !d.syncedAt) throw new Error("這不是 sync.py 產生的對手數據檔");
  d.groups.forEach(g=>{
    const ok = Number.isInteger(g.gameId) && LEVELS.includes(g.level) && typeof g.group==="string" && g.group && Array.isArray(g.teams) && g.teams.length
      && g.teams.every(t=>Number.isInteger(t.teamId) && typeof t.name==="string" && Array.isArray(t.games) && Array.isArray(t.batting) && Array.isArray(t.pitching));
    if(!ok) throw new Error(`分組「${g.group||g.gameId}」資料不完整`);
    if(JSON.stringify(g).length > OPP_MAX_DOC) throw new Error(`分組「${g.group}」資料過大`);
  });
}
const oppPlayed = t => (t.games||[]).filter(x=>x.result).length;
function oppDiff(g, syncedAt){
  const cur = (oppGroups||[]).find(x=>x.gameId===g.gameId);
  if(!cur) return { older:false, text:"新分組" };
  if(syncedAt < (cur.syncedAt||"")) return { older:true, text:`⚠ 比線上資料舊（線上：${(cur.syncedAt||"").slice(0,10)}）` };
  const before = {}; cur.teams.forEach(t=>{ before[t.teamId] = oppPlayed(t); });
  const added = g.teams.reduce((n,t)=> n + Math.max(0, oppPlayed(t)-(before[t.teamId]||0)), 0);
  return { older:false, text: added ? `新增 ${added} 筆比賽紀錄` : "比賽場數無變化" };
}
function oppImportFile(input){
  if(!guardEdit()) return;
  const file = input.files[0]; if(!file) return;
  const out = document.getElementById("oppImportOut");
  const reader = new FileReader();
  reader.onload = async () => {
    input.value = "";
    try{
      const d = JSON.parse(reader.result);
      oppValidate(d);
      await oppLoad(true);
      if(oppLoadErr) throw new Error(oppLoadErr);
      oppPending = d;
      const rows = d.groups.map(g=>{
        const diff = oppDiff(g, d.syncedAt), can = canEdit(g.level);
        return `<label class="opp-imp"><input type="checkbox" data-gid="${g.gameId}"${can&&!diff.older?" checked":""}${can?"":" disabled"}>
          <span><b>${esc(g.group)}</b>　${g.teams.length} 隊・網站更新 ${esc(g.siteUpdated||"未知")}<br><span class="hint">${esc(diff.text)}${can?"":`　（你沒有 ${esc(g.level)} 的編輯權限，將略過）`}</span></span></label>`;
      }).join("");
      out.innerHTML = `<div class="ai-out" style="margin-top:10px">
        <div style="font-weight:700;margin-bottom:6px">匯入預覽（抓取時間 ${esc(d.syncedAt.replace("T"," ").slice(0,16))}）</div>
        ${rows}
        <div class="frow" style="margin-top:8px"><button class="btn sm" onclick="oppImportCommit()">確認匯入</button><button class="btn ghost sm" onclick="oppImportCancel()">取消</button></div></div>`;
    }catch(e){
      oppPending = null;
      out.innerHTML = `<div class="ai-out" style="margin-top:10px">無法匯入：${esc(e instanceof SyntaxError ? "檔案不是有效的 JSON" : e.message)}</div>`;
    }
  };
  reader.readAsText(file);
}
// 找情蒐報告對應的對手數據：有分組就在該分組找；舊報告沒分組時，只接受全部分組中唯一的同名隊伍
function oppFindForScout(sc){
  const hits = [];
  (oppGroups||[]).forEach(g=>{
    if(sc.group && g.group!==sc.group) return;
    g.teams.forEach(t=>{ if(t.name===sc.opp) hits.push({g, t}); });
  });
  return hits.length===1 ? hits[0] : null;
}
// PDF 用：該隊最新戰績 + 主力打者/投手。找不到數據時回傳空字串
function oppReportHTML(sc){
  const hit = oppFindForScout(sc);
  if(!hit) return "";
  const {g, t} = hit, r = oppRuns(t);
  const bat = (t.batting||[]).slice().sort((a,b)=>(b.PA||0)-(a.PA||0)).slice(0,5).map(p=>`<tr><td class="l"><b>${esc(p.name)}</b> #${esc(p.num)}</td><td>${esc(p.G)}</td><td>${esc(p.PA)}</td><td>${esc(p.H)}</td><td>${esc(p.HR)}</td><td>${esc(p.BB)}</td><td>${esc(p.SO)}</td><td>${esc(p.RBI)}</td><td>${oppNum3(p.AVG)}</td><td>${oppNum3(p.OBP)}</td><td>${oppNum3(p.SLG)}</td></tr>`).join("");
  const pit = (t.pitching||[]).slice().sort((a,b)=>parseFloat(b.IP||0)-parseFloat(a.IP||0)).slice(0,3).map(p=>`<tr><td class="l"><b>${esc(p.name)}</b> #${esc(p.num)}</td><td>${esc(p.G)}</td><td>${esc(p.W)}-${esc(p.L)}</td><td>${esc(p.IP)}</td><td>${esc(p.H)}</td><td>${esc(p.BB)}</td><td>${esc(p.SO)}</td><td>${esc(p.ER)}</td><td>${oppNum2(p.ERA)}</td></tr>`).join("");
  return `<p><b>最新數據：</b>${esc(g.group)}　第 ${esc(t.rank)} 名（共 ${g.teams.length} 隊）・${oppRec(t)}・得失分 ${r.rf} : ${r.ra}<span style="color:#999;font-size:10.5px">　就是棒網站更新 ${esc(g.siteUpdated||"未知")}</span></p>
    ${bat?`<table><tbody><tr><th class="l">主力打者（打席最多）</th><th>場</th><th>打席</th><th>安打</th><th>全壘打</th><th>四壞</th><th>三振</th><th>打點</th><th>打擊率</th><th>上壘率</th><th>長打率</th></tr>${bat}</tbody></table>`:""}
    ${pit?`<table><tbody><tr><th class="l">主力投手（局數最多）</th><th>場</th><th>勝-敗</th><th>局數</th><th>被安打</th><th>四壞</th><th>三振</th><th>自責分</th><th>防禦率</th></tr>${pit}</tbody></table>`:""}`;
}
function oppImportCancel(){ oppPending = null; document.getElementById("oppImportOut").innerHTML = ""; }
async function oppImportCommit(){
  if(!oppPending || !guardEdit()) return;
  const d = oppPending;
  const ids = [...document.querySelectorAll("#oppImportOut input[data-gid]:checked")].map(x=>Number(x.dataset.gid));
  const groups = d.groups.filter(g=>ids.includes(g.gameId) && canEdit(g.level));
  if(!groups.length) return toast("請至少勾選一個分組");
  const older = groups.filter(g=>oppDiff(g, d.syncedAt).older);
  if(older.length && !await confirmBox(`${older.map(g=>g.group).join("、")} 的線上資料比這個檔案新，確定要用舊資料覆蓋？`)) return;
  try{
    const batch = db.batch(), now = Date.now(), who = (currentUser && (currentUser.displayName||currentUser.email)) || "";
    groups.forEach(g=>batch.set(col("oppStats").doc(String(g.gameId)), clean({...g, syncedAt:d.syncedAt, importedAt:now, importedBy:who})));
    await batch.commit();
    logEvent("edit", `匯入對手數據：${groups.map(g=>g.group).join("、")}`);
    oppImportCancel();
    await oppLoad(true);
    toast(`已匯入 ${groups.length} 個分組`);
  }catch(e){
    console.error("對手數據匯入失敗", e);
    toast(e.code==="permission-denied" ? "匯入失敗：Firebase 安全規則可能尚未更新" : "匯入失敗："+(e.code||e.message||"請檢查網路"));
  }
}

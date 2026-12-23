export const cameraDisplay = String.raw`<!doctype html>
<html lang="zh-Hant-HK"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>相機驗票演練 · 主管控制台</title>
<style>
  * { box-sizing:border-box }
  [hidden] { display:none!important }
  body { margin:0; background:#0e2131; color:#f2f7fa; font:17px/1.6 system-ui,"PingFang HK",sans-serif }
  main,header { width:min(94%,1200px); margin:auto }
  header { display:flex; justify-content:space-between; border-bottom:1px solid #355061; padding:16px 0 }
  main { display:grid; grid-template-columns:minmax(330px,48%) 1fr; gap:5%; align-items:center;
    min-height:calc(100vh - 70px); padding:18px 0 }
  figure { margin:0; text-align:center }
  #qr { width:min(100%,max(320px,100vh - 192px)); aspect-ratio:1; margin:12px auto;
    display:grid; place-items:center; background:#192f40; border-radius:14px; overflow:hidden }
  #qr img { width:100%; display:block; image-rendering:pixelated }
  #qr span { font-size:44px; font-weight:600 }
  #clock, small { color:#c4d3e3; font-variant-numeric:tabular-nums }
  #step { font-weight:700; color:#74e2c1; letter-spacing:.1em }
  h1 { margin:6px 0 14px; line-height:1.35; font-size:clamp(24px,2.4vw,34px) }
  p { margin:0 0 14px }
  b, #caption { color:#95eacf }
  #caption.stale { color:#ffcc85 }
  #totals { border-top:1px solid #355061; padding:15px 0 6px; font-size:16px }
  button { font:inherit; font-weight:700; background:#95eacf; color:#0e2131;
    border:none; border-radius:10px; padding:12px 24px; margin-top:16px; cursor:pointer }
  @media(max-width:800px){main{grid-template-columns:1fr; gap:18px} #qr{width:min(84%,420px)}}
  @media print { body { display:none } }
</style>
<header><strong>實體相機驗票演練　·　Direct A</strong><span id="clock"></span></header>
<main>
 <figure>
   <strong id="caption"></strong>
   <div id="qr"></div>
   <small id="note">只供本輪演練，請勿截圖或分享</small>
 </figure>
 <section>
  <div id="step"></div>
  <h1 id="title" aria-live="polite">連線中…</h1>
  <div id="pair" hidden>
   <p>用手機<b>系統相機</b>掃描左方配對碼，直接在 Safari 或 Chrome 開啟。全程保持上網。</p>
   <p>選 <b>Direct · A → 開啟驗票器</b>。首次按「啟動相機」時，請刻意選<b>不允許</b>。</p>
  </div>
  <div id="expired" hidden>
   <p>在手機選 <b>Direct · A → 開啟驗票器</b>。按「啟動相機」，先選<b>不允許</b>並查看提示。</p>
   <p>在瀏覽器的網站設定中允許相機，回到驗票頁再按「啟動相機」。若頁面重載，重新開啟同一驗票器。</p>
   <p>看到左邊的過期碼後，用頁內相機掃描並按<b>正式核銷入場</b>。應拒絕入場，收據為 0。</p>
  </div>
  <div id="live" hidden>
   <p>已拒絕過期碼。請調暗環境燈光，讓螢幕保持可讀。觀察左邊動態碼<b>自動更新一次</b>。</p>
   <p>用手機再按<b>啟動相機</b>掃描新碼，立即按<b>正式核銷入場</b>。若已過期，掃描最新一版。</p>
  </div>
  <div id="retire" hidden>
   <p>核對入場 1、簽名收據 1。手機保持上網，在驗票頁底部按<b>停用此掃描器</b>並確認。</p>
  </div>
  <div id="ready" hidden>
   <p>閘口紀錄已核對。請按「完成演練」，另行回報手機相機權限及低光掃描結果。</p>
  </div>
  <div id="totals"></div>
  <small id="gate"></small><br>
  <button id="finish" hidden>完成演練 Finish</button>
  <p role="alert" id="problem"></p>
 </section>
</main>
<script>
const $ = id => document.getElementById(id);
const steps = ["pair","expired","live","retire","ready"];
let version = 0, last = "", nextLoad = 0, ended = false, busy = false;
function displayPhase(id,title) {
  for(const key of steps) $(key).hidden = key !== id;
  $("step").textContent = id ? "步驟 0" + (steps.indexOf(id)+1) + " / 05" : "";
  if($("title").textContent !== title) $("title").textContent = title;
  $("finish").hidden = id !== "ready";
}
function clear(text) {
  last = "";
  const span = document.createElement("span");
  span.textContent = text;
  $("qr").replaceChildren(span);
}
function end(ok) {
  ended = true;
  displayPhase("",ok ? "演練完成" : "演練已到時");
  clear(ok ? "完成" : "已結束");
  $("caption").textContent = $("clock").textContent = "";
  $("note").textContent = ok ? "可關閉手機驗票分頁" : "請核對現有紀錄";
}
async function paint(s) {
  if(s.finished || !s.remainingSeconds) return end(s.finished);
  $("clock").textContent = "餘下 " + Math.floor(s.remainingSeconds/60) + " 分 " + s.remainingSeconds%60 + " 秒";
  $("totals").textContent = "過期拒絕 " + Number(s.expired) + "　入場 " + s.admitted + "　簽名收據 " + s.receipts;
  $("gate").textContent = "待同步 " + s.pending + "　衝突 " + s.conflicts + "　已停用 " + s.retired + " / 1";
  const id = !s.paired ? "pair" : s.ready ? "ready" : s.admitted ? "retire" : s.expired ? "live" : "expired";
  const waiting = id === "expired" && s.wait > 0;
  displayPhase(id,({pair:"配對一部手機",expired:"拒絕權限，再恢復相機",live:"低光掃描動態新碼",
    retire:"已入場，請停用掃描器",ready:"已停用，可以結束"})[id]);
  $("caption").className = id === "expired" ? "stale" : "";
  $("caption").textContent = ({pair:"手機配對碼",expired:waiting ? "等候測試碼自然過期" : "已過期 · 應拒絕入場",
    live:"動態新碼 · 第 " + Math.max(1,s.generation) + " 版",retire:"核銷完成",ready:"紀錄已核對"})[id];
  $("note").textContent = id==="live" && s.refresh ? s.refresh+" 秒後自動更新" : "只供測試，請勿截圖或分享";
  if(waiting) return clear(s.wait+" 秒");
  if(s.admitted) return clear("入場 " + s.admitted);
  if(last === id && Date.now() < nextLoad && !(id === "live" && !s.refresh)) return;
  if(last !== id) clear("準備中");
  const image = new Image();
  image.alt = $("caption").textContent;
  image.src = (id === "pair" ? "/pair.png" : "/pass.png") + "?v=" + (++version);
  await image.decode();
  if(ended) return;
  $("qr").replaceChildren(image);
  nextLoad = Date.now()+8000;
  last = id;
}
$("finish").onclick = async () => {
  if(busy || ended || $("finish").hidden) return;
  busy = true;
  try {
    const r = await fetch("/finish",{method:"POST",headers:{"x-venue":"finish"},signal:AbortSignal.timeout(5000)});
    if (!r.ok) throw Error();
    end(true);
  } catch { $("problem").textContent = "未能確認完成，請重試。"; }
  finally { busy = false; }
};
async function poll(){
  try {
    const r=await fetch("/state",{cache:"no-store",signal:AbortSignal.timeout(5000)});
    if(!r.ok) throw Error();
    const state=await r.json();
    if(!ended) await paint(state);
  } catch {
    if(!ended){ clear("更新中"); displayPhase("","正在重新連線…"); }
  }
  if(!ended) setTimeout(poll,900);
}
poll();
</script></html>`;

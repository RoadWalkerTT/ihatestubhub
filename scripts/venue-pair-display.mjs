// This page only requests private PNGs and aggregate gate counts on loopback.
export const pairDisplay = String.raw`<!doctype html>
<html lang="zh-Hant-HK">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>雙閘口演練 · 主管控制台</title>
<style>
  * { box-sizing:border-box }
  [hidden] { display:none!important }
  body { margin:0; color:#12283f; background:#eef3f7; font:16px/1.55 system-ui,"PingFang HK",sans-serif }
  header { background:#11283d; color:white }
  header div,main { width:min(1240px,94%); margin:auto }
  header div { min-height:64px; display:flex; align-items:center; gap:16px }
  header strong { font-size:20px }
  #connection { margin-left:auto; color:#94ebd5 }
  #clock { font-variant-numeric:tabular-nums; border-left:1px solid #526577; padding-left:16px }
  main { min-height:calc(100vh - 64px); padding:22px 0; display:grid; grid-template-columns: minmax(400px,46%) 1fr;
    gap:clamp(20px,3vw,44px); align-items:center }
  main.pair { grid-template-columns:57% 1fr }
  #codes { display:grid; grid-template-columns:1fr 1fr; gap:16px }
  figure,#result,table { margin:0; border-radius:18px; background:white; box-shadow:0 8px 26px #2036500a }
  figure { padding:16px; text-align:center; min-width:0 }
  #codes figure { border-top:6px solid #06715c }
  #codes figure+figure { border-color:#2959a6 }
  figcaption { font-size:21px; font-weight:700 }
  .qr { width:100%; aspect-ratio:1; display:grid; grid-template-columns:minmax(0,1fr); place-items:center; margin:auto; color:#405971 }
  #pass { max-width:clamp(340px,100vh - 220px,560px) }
  img { width:100%; display:block; image-rendering:pixelated }
  small { font-size:14px; color:#53667c }
  #step,b { color:#076556; font-weight:700 }
  h1 { font-size:clamp(25px,2.4vw,33px); line-height:1.3; margin:6px 0 16px }
  ol { padding-left:1.5em; margin:0 }
  li { margin-bottom:11px; font-size:17px }
  li::marker { color:#076556; font-weight:bold }
  #result { padding:clamp(20px,3vw,40px) }
  #result strong { display:block; font-size:clamp(28px,3.4vw,48px); color:#076556; margin-bottom:12px }
  #result p { font-size:19px }
  table { border-spacing:0; width:100%; text-align:center; font-variant-numeric:tabular-nums; margin:18px 0 8px; padding:7px }
  th,td { padding:7px 4px }
  thead th { font-size:14px; color:#455f74 }
  tbody td,tbody th { border-top:1px solid #dee6ed }
  .warn { color:#a04016; font-weight:700 }
  #connection.warn { color:#ffd291 }
  button { cursor:pointer; color:white; background:#076556; border:none; border-radius:10px; padding:11px 18px; font:inherit; font-weight:650 }
  button:disabled { background:#d9e2ea; color:#506378; cursor:default }
  button:focus-visible { outline:3px solid #426ed5; outline-offset:3px }
  #actions { margin-top:14px; display:flex; gap:10px; flex-wrap:wrap; align-items:center }
  @media (max-width:930px) {
    main,main.pair { grid-template-columns:1fr; max-width:650px }
    header div { gap:10px; font-size:13px }
    header strong { font-size:16px }
    #codes { gap:8px }
    figure { padding:8px }
  }
  @media print { body { display:none } }
</style>
<header><div>
  <strong>雙閘口演練 · 主管控制台</strong>
  <span id="connection" role="status">連接中</span><span id="clock"></span>
</div></header>
<main id="main" class="pair">
  <section id="codes" aria-label="手機配對">
    <figure><figcaption>手機 A</figcaption><div class="qr" id="A"></div><small>Offline · A</small></figure>
    <figure><figcaption>手機 B</figcaption><div class="qr" id="B"></div><small>Offline · B</small></figure>
  </section>
  <figure id="ticket" hidden>
    <figcaption>Offline · 共用測試門票</figcaption><div class="qr" id="pass"></div>
    <small>兩部手機各掃一次，請勿截圖或分享</small>
  </figure>
  <section id="result" hidden>
    <strong id="winner"></strong>
    <p id="totals"></p>
    <p id="conflict" class="warn"></p>
    <small id="reviewed"></small>
  </section>
  <section>
    <div id="step"></div>
    <h1 id="title" aria-live="polite">配對兩部手機</h1>
    <ol id="pairing">
      <li>保持電腦獨立上網，請勿連接測試手機的個人熱點。</li>
      <li>兩部手機各用<b>系統相機</b>掃描對應的 A 或 B 配對碼，直接在瀏覽器開啟。請勿截圖或分享。</li>
      <li>分別開啟 <b>Offline · A</b> 和 <b>Offline · B</b> 的驗票器，允許相機權限並留在原分頁。</li>
    </ol>
    <ol id="scanning" hidden>
      <li>保持連線，分別選<b>開啟驗票器</b>。等兩機都見到「驗票資料更新時間」。</li>
      <li>兩機都開飛行模式、關閉 Wi-Fi，確認兩邊顯示<b>已離線</b>。不要重載分頁。</li>
      <li>分別按<b>啟動相機</b>掃同一張票，按<b>1. 離線驗證</b>，再按<b>暫存離線佇列</b>。請勿按正式核銷。</li>
      <li>兩機各有 <b>1 筆</b>才一起恢復網絡，兩邊都按<b>批次同步 1 筆離線驗票</b>。</li>
    </ol>
    <ol id="syncing" hidden>
      <li>兩部手機保持上網，在未同步的手機按<b>批次同步 1 筆離線驗票</b>。</li>
      <li>等候另一個閘口回報重複驗票。請勿重掃、登出或停用掃描器。</li>
    </ol>
    <ol id="reviewing" hidden>
      <li>核對已入場的閘口和簽名收據，確認另一部手機的同一張票被拒絕。</li>
      <li>主管核對後按下方的<b>確認拒絕重複驗票</b>。確認只會記錄處理結果，入場數維持 1。</li>
    </ol>
    <ol id="clearing" hidden>
      <li>保持兩機連線及驗票分頁開啟，等候裝置更新報告，約需 30 秒。</li>
      <li>待同步和衝突都歸零後，才可停用掃描器。</li>
    </ol>
    <ol id="retiring" hidden>
      <li>確認兩部手機上的待同步和衝突均為 0。</li>
      <li>在兩部手機的驗票頁底部按<b>停用此掃描器</b>並確認。</li>
    </ol>
    <ol id="complete" hidden>
      <li>核對一筆入場、一張收據、一次衝突審核和兩部已停用的掃描器。</li>
      <li>在這部電腦按<b>完成演練</b>。</li>
    </ol>
    <table aria-label="閘口最後報告">
      <thead><tr><th>閘口</th><th>狀態</th><th>待同步</th><th>衝突</th></tr></thead>
      <tbody>
        <tr><th>A</th><td id="stateA"></td><td id="pendingA"></td><td id="conflictsA"></td></tr>
        <tr><th>B</th><td id="stateB"></td><td id="pendingB"></td><td id="conflictsB"></td></tr>
      </tbody>
    </table>
    <small id="notice">只顯示最後收到的報告。斷網時請以手機上的佇列為準。</small>
    <div id="actions">
      <button id="review" hidden>確認拒絕重複驗票</button>
      <button id="finish" disabled hidden>完成演練 Finish</button>
      <span id="error" role="alert" class="warn"></span>
    </div>
  </section>
</main>
<script>
  const $ = id => document.getElementById(id);
  const guides = document.querySelectorAll("ol");
  const stages = {
    pairing:"配對兩部手機", scanning:"兩機同時斷網，各掃一次",
    syncing:"等候兩邊同步", reviewing:"主管核對重複驗票",
    clearing:"已確認，等候清空佇列", retiring:"停用兩部掃描器", complete:"核對完成，可以結束"
  };
  let ended = false, sending = false, online = false;
  let imageVersion = 0;
  const images = new Map();
  function display(id, url, text) {
    if (images.get(id)?.url === url) {
      if (!url && $(id).textContent !== text) $(id).textContent = text;
      return;
    }
    clearTimeout(images.get(id)?.timer);
    const slot = { url };
    images.set(id, slot);
    $(id).textContent = url ? "準備二維碼…" : text;
    if (!url) return;
    async function load() {
      const image = new Image();
      image.alt = id === "pass" ? "共用測試門票" : "手機 " + id + " 配對碼";
      // Chromium can reuse a decoded image while it is still displayed,
      // even when the server sent no-store. Always request the current QR.
      image.src = url + "?v=" + (++imageVersion);
      try {
        await image.decode();
        if (images.get(id) !== slot) return;
        $(id).replaceChildren(image);
      } catch {
        if (images.get(id) !== slot) return;
        $(id).textContent = "二維碼更新中，請稍候";
      }
      slot.timer = setTimeout(load, 8000);
    }
    load();
  }
  function hideCodes() {
    for (const id of ["A","B","pass"]) display(id, null, "");
    $("codes").hidden = $("ticket").hidden = true;
  }
  function end(ok) {
    ended = true;
    hideCodes();
    for (const guide of guides) guide.hidden = true;
    $("actions").hidden = true;
    $("connection").textContent = "已結束";
    $("title").textContent = ok ? "雙閘口演練完成" : "演練時間已到";
    $("notice").textContent = ok ? "可關閉兩部手機的驗票分頁。" : "如有未同步資料，請保留手機分頁。";
  }
  function draw(state) {
    const { lanes,remainingSeconds,finished,admitted,lane,receipts,conflicts,pending,reviewed,ready,canReview } = state;
    if (finished || !remainingSeconds) return end(finished);
    const paired = lanes.every(l => l.paired);
    const scan = paired && !admitted;
    $("clock").textContent = "餘下 " + Math.floor(remainingSeconds/60) + " 分 " + remainingSeconds%60 + " 秒";
    $("connection").textContent = "配對 " + lanes.filter(l => l.paired).length + " / 2";
    $("connection").className = "";
    $("main").className = paired ? "" : "pair";
    $("codes").hidden = paired;
    $("ticket").hidden = !scan;
    $("result").hidden = !admitted;
    for (const l of lanes) {
      const id = l.gateId;
      display(id, l.paired ? null : "/pair/" + id + ".png", "已配對 ✓");
      $("state"+id).textContent = l.retired ? "已停用" : l.reports ? "已回報" : l.paired ? "已配對" : "等候配對";
      $("pending"+id).textContent = l.reports ? l.pending : "—";
      $("conflicts"+id).textContent = l.reports ? l.conflicts : "—";
      $("conflicts"+id).className = l.conflicts ? "warn" : "";
    }
    display("pass", scan ? "/pass.png" : null, "");
    const rejected = lanes.find(l => l.conflicts);
    $("winner").textContent = "閘口 " + lane + " 已入場";
    $("totals").textContent = "入場 " + admitted + "　簽名收據 " + receipts;
    $("conflict").textContent = rejected ? "閘口 " + rejected.gateId + " · " + (canReview ? "DUPLICATE_SCAN" : "衝突 " + conflicts) : "";
    $("reviewed").textContent = "已審核 " + reviewed + "　已停用 " + lanes.filter(l => l.retired).length + " / 2";
    const phase = !paired ? "pairing" : scan ? "scanning" : ready ? "complete" : canReview ? "reviewing" :
      !reviewed ? "syncing" : (pending || conflicts) ? "clearing" : "retiring";
    for (const guide of guides) guide.hidden = guide.id !== phase;
    if ($("title").textContent !== stages[phase]) $("title").textContent = stages[phase];
    $("step").textContent = !paired ? "01　裝置配對" : scan ? "02　離線掃描" : reviewed ? "04　結束驗票" : "03　主管核對";
    $("review").hidden = !canReview;
    $("review").disabled = !canReview || sending;
    $("finish").hidden = !reviewed;
    $("finish").disabled = sending || !ready;
  }
  async function submit(action) {
    if (!online || sending || ended || $(action).disabled || $(action).hidden) return;
    sending = true;
    $("review").disabled = $("finish").disabled = true;
    $("error").textContent = "";
    try {
      const r = await fetch("/"+action, {method:"POST",headers:{"x-venue":action},signal:AbortSignal.timeout(7000)});
      if (!r.ok) throw new Error();
      if (action === "finish") end(true);
    } catch {
      $("error").textContent = "操作未確認，請核對最新報告後再試。";
    } finally {
      sending = false;
    }
  }
  $("review").onclick = () => submit("review");
  $("finish").onclick = () => submit("finish");
  async function poll() {
    try {
      const r = await fetch("/state",{cache:"no-store",signal:AbortSignal.timeout(5000)});
      if (!r.ok) throw new Error();
      const state = await r.json();
      if (ended) return;
      online = true;
      draw(state);
    } catch {
      if (ended) return;
      online = false;
      hideCodes();
      $("connection").className = "warn";
      $("connection").textContent = "更新中斷，正在重試";
      $("review").disabled = $("finish").disabled = true;
    }
    if (!ended) setTimeout(poll,1200);
  }
  poll();
</script>
</html>`;

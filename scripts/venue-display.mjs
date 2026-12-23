// Served only by the operator's loopback display. Pairing links and ticket
// payloads stay inside the PNG responses, outside the document and its state.
export const displayHtml = String.raw`<!doctype html>
<html lang="zh-Hant-HK">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>現場驗票演練</title>
<style>
  * { box-sizing:border-box }
  [hidden] { display:none!important }
  body { margin:0; background:#eef3f7; color:#12283f; font:16px/1.5 system-ui,"PingFang HK",sans-serif }
  header { background:#11283d; color:white }
  header div,main { width:min(1160px,94%); margin:auto }
  header div,.row { display:flex; align-items:center; gap:12px }
  header div { height:66px }
  header strong { font-size:21px; letter-spacing:.04em }
  #connection { margin-left:auto; color:#94ebd5 }
  #clock { border-left:1px solid #50667b; padding-left:14px; font-variant-numeric:tabular-nums }
  main { display:grid; grid-template-columns: minmax(420px,46%) 1fr; gap:clamp(22px,4vw,56px); align-items:center; min-height:calc(100vh - 66px); padding:20px 0 }
  figure { margin:0; padding:16px; background:white; border:1px solid #d8e2eb; border-radius:22px; box-shadow:0 10px 32px #2036500b }
  #code { width:min(100%,max(410px,100vh - 215px)); aspect-ratio:1; margin:auto; display:grid; place-items:center; color:#547084 }
  img { display:block; width:100%; height:auto; image-rendering:pixelated }
  figcaption { padding:11px 0 2px; text-align:center; font-size:15px; color:#455f74 }
  button { border:0; background:white; color:inherit; cursor:pointer; font:inherit; border-radius:10px; padding:10px 15px; font-weight:650 }
  button:focus-visible { outline:3px solid #426ed5; outline-offset:3px }
  button:disabled { cursor:default; background:#d9e2ea; color:#506378 }
  nav { display:flex; gap:7px; margin-bottom:17px }
  nav button { flex:1; border:1px solid #d1dce6; padding:10px 5px }
  nav button:hover { border-color:#087964 }
  nav button[aria-pressed="true"],#finish:enabled { background:#076556; color:white; border-color:#076556 }
  #stage { color:#066958; font-size:14px; font-weight:750; letter-spacing:.08em }
  h1 { font-size:clamp(26px,2.45vw,36px); line-height:1.25; margin:6px 0 16px }
  ol { margin:0; padding:0; list-style:none; counter-reset:step }
  li { position:relative; padding-left:36px; margin:0 0 12px; font-size:17px; line-height:1.52 }
  li:before { position:absolute; left:0; top:1px; content:counter(step); counter-increment:step; background:#d3e9e5; color:#07594d; font:bold 14px/25px system-ui; width:25px; text-align:center; border-radius:50% }
  b { color:#054f45 }
  small { color:#465e72; font-size:14px }
  #stats { display:grid; grid-template-columns:repeat(4,1fr); background:white; border-radius:14px; padding:12px 0; margin:18px 0 12px }
  #stats div { text-align:center; color:#4d6074; font-size:14px }
  #stats div+div { border-left:1px solid #dee6ed }
  #stats strong { display:block; color:#11283d; font-size:22px; font-variant-numeric:tabular-nums }
  #progress { flex:1; font-size:15px }
  .warn { color:#a04016 }
  #connection.warn { color:#ffd291 }
  #finish { flex:none }
  @media(max-width:940px) {
    main { grid-template-columns:1fr; max-width:570px; gap:20px }
    #code { width:min(100%,440px) }
    header strong { font-size:17px }
    header div { font-size:13px; gap:7px }
  }
</style>
<header><div>
  <strong>現場驗票演練</strong>
  <span id="connection" role="status">連接中</span><span id="clock"></span>
</div></header>
<main>
  <figure>
    <div id="code">準備二維碼</div>
    <figcaption id="caption">只供測試手機掃描，請勿截圖或分享</figcaption>
  </figure>
  <section>
    <nav id="tabs" aria-label="選擇場次" hidden>
      <button>直接購票 Direct</button><button>抽籤 Lottery</button><button>離線 Offline</button>
    </nav>
    <div id="stage">準備工作</div>
    <h1 id="title" aria-live="polite">配對一部手機</h1>
    <ol id="guide">
      <li>用手機的<b>系統相機</b>掃描左方配對碼，開啟連結。</li>
      <li>若配對失敗，重新掃描最新的配對碼。配對後請保持同一分頁開啟。</li>
      <li>接下來在手機的<b>驗票器</b>內掃描每張票。請勿截圖或分享任何二維碼。</li>
    </ol>
    <div id="stats" hidden>
      <div>入場<strong id="entries"></strong></div>
      <div>簽名收據<strong id="receipts"></strong></div>
      <div>離線同步<strong id="offline"></strong></div>
      <div>已停用<strong id="retired"></strong></div>
    </div>
    <div class="row">
      <span id="progress" role="status"></span>
      <button id="finish" disabled hidden>完成演練 Finish</button>
    </div>
  </section>
</main>
<script>
  const $ = id => document.getElementById(id);
  const tabs = Array.from($("tabs").children);
  const names = ["Direct","Lottery","Offline"];
  const labels = tabs.map(tab => tab.textContent);
  let state, selected = 0, online = false, sending = false, ended = false, finishError = false;
  let source = "", generation = 0, refresh, imageVersion = 0;
  const pairCaption = "手機配對碼　·　請勿截圖或分享";

  // Swap only a fully decoded replacement. Discard late loads on tab changes.
  function showCode(path, caption) {
    if (source === path) return;
    source = path;
    const current = ++generation;
    clearTimeout(refresh);
    $("code").textContent = "準備二維碼";
    $("caption").textContent = caption;
    async function load() {
      if (generation !== current) return;
      const image = new Image();
      image.alt = path === "/pair.png" ? "配對碼" : names[selected] + " 測試門票";
      // Browsers can reuse a still-visible image even with Cache-Control: no-store.
      image.src = path + "?v=" + ++imageVersion;
      try {
        await image.decode();
        if (current !== generation) return;
        $("code").replaceChildren(image);
        $("caption").textContent = caption;
      } catch {
        if (current !== generation) return;
        $("caption").textContent = "二維碼更新失敗，正在重試";
      }
      refresh = setTimeout(load, 8000);
    }
    load();
  }

  function end(success) {
    ended = true;
    ++generation;
    clearTimeout(refresh);
    $("tabs").hidden = $("finish").hidden = true;
    $("guide").replaceChildren();
    $("code").textContent = success ? "演練完成" : "演練已到期";
    $("caption").textContent = "二維碼已隱藏";
    $("stage").textContent = success ? "完成" : "已停止";
    $("title").textContent = success ? "三個場次已完成驗票" : "測試時間已結束";
    $("progress").textContent = success ? "可關閉手機驗票頁面。" : "如有未同步資料，請保留手機分頁。";
    $("connection").textContent = "已結束";
  }

  function draw() {
    if (!state || ended) return;
    const seconds = Math.max(0, Math.floor(state.remainingSeconds));
    $("clock").textContent = "餘下 " + Math.floor(seconds/60) + " 分 " + String(seconds%60).padStart(2,"0") + " 秒";
    if (state.finished || !seconds) return end(state.finished);
    $("connection").textContent = state.paired ? "手機已配對" : "等候手機配對";
    if (!state.paired) return showCode("/pair.png", pairCaption);
    const rows = state.events;
    if (rows.length !== 3) return;
    $("tabs").hidden = $("stats").hidden = $("finish").hidden = false;
    const total = key => rows.reduce((n,row) => n + Number(row[key]), 0);
    const completed = rows.map((row,i) => row.orders === 1 && row.tickets === 1 &&
      row.admitted === 1 && row.receipts === 1 && !row.pending && !row.conflicts &&
      (i !== 0 || row.duplicates > 0) && Number(row.offline) === (i === 2 ? 1 : 0));
    const passed = completed.every(Boolean);
    const retired = total("retired");
    const remaining = names.filter((_,i) => !rows[i].retired);
    const ready = passed && retired === 3 && !remaining.length && state.ready !== false;
    for (const [i,tab] of tabs.entries()) {
      tab.setAttribute("aria-pressed", String(selected === i));
      const text = labels[i] + (completed[i] ? " ✓" : "");
      if (tab.textContent !== text) tab.textContent = text;
    }
    $("entries").textContent = total("admitted") + " / 3";
    $("receipts").textContent = total("receipts") + " / 3";
    $("offline").textContent = total("offline") + " / 1";
    $("retired").textContent = retired + " / 3";
    const current = rows[selected];
    const name = names[selected];
    showCode("/pass/" + selected + ".png", name + " 測試門票　·　只用驗票器掃描");
    const open = "在手機選 " + name + "，按<b>開啟驗票器</b> <small>Open scanner</small>。";
    const camera = "<b>啟動相機</b> <small>Start Camera</small>";
    const commit = "<b>正式核銷入場</b> <small>Commit Entry (Staff)</small>";
    const allGates = "<b>所有閘口</b> <small>All gates</small>";
    let title, steps;
    if (passed) {
      title = ready ? "核對完成，可以結束" : "逐一停用驗票任務 · 餘下 " + remaining.length;
      steps = ready ? ["確認下方入場和收據各 3 筆，離線同步 1 筆。", "在這部 Mac 按<b>完成演練</b>。"] : [
        "保持手機連線，確認待同步與衝突均為 0。",
        "在驗票頁底部按<b>停用此掃描器</b> <small>Retire this scanner</small> 並確認。",
        "按" + allGates + "，開啟尚未停用的驗票器。餘下場次為 <b>" + remaining.join("、") + "</b>。"
      ];
    } else if (completed[selected]) {
      const next = names[completed.indexOf(false)];
      title = name + " 驗票完成";
      steps = ["這張票已入場 1 次，簽名收據 1 筆。", "手機按" + allGates + "，在這部 Mac 選上方的 <b>" + next + "</b>。"];
    } else if (selected === 0 && current.admitted === 1 && !current.duplicates) {
      title = "重掃同一張 Direct 門票";
      steps = ["留在 Direct 驗票器，再按" + camera + "掃描左方同一張票。", "按" + commit + "。", "應顯示重複驗票，入場人數保持 1。"];
    } else if (current.admitted || current.conflicts) {
      title = "暫停掃描，核對同步狀態";
      steps = ["保持手機連線和分頁開啟，等候驗票報告更新。", "如入場方式不符或有衝突，請保留紀錄，勿重複入場。"];
    } else if (selected === 2) {
      title = "離線掃描，再連線同步";
      steps = [
        open + "等候「驗票資料更新時間」<small>Gate data updated</small>。",
        "開啟飛行模式並關閉 Wi-Fi。保持分頁開啟，按" + camera + "掃碼。",
        "按<b>1. 離線驗證</b> <small>1. Offline Verify</small>，再按<b>暫存離線佇列</b> <small>Queue Offline</small>。",
        "再掃同一張票並按離線驗證，確認被拒且佇列只有 1 筆。",
        "恢復網絡，按<b>批次同步 1 筆離線驗票</b> <small>Sync 1 Offline Scans</small>。"
      ];
    } else {
      title = "在線驗票 · " + name;
      steps = [open, "按" + camera + "，允許相機權限並掃描左方測試票。", "讀取成功後按" + commit + "，等候入場確認。"];
      if (selected === 0) steps.push("首次入場後留在 Direct，立即重掃同一張票並再次核銷。");
    }
    $("stage").textContent = passed ? "最後核對" : "驗票進度　" + completed.filter(Boolean).length + " / 3";
    if ($("title").textContent !== title) {
      $("title").textContent = title;
      $("guide").innerHTML = steps.map(step => "<li>" + step + "</li>").join("");
    }
    const issue = total("pending") + total("conflicts");
    const missedRepeat = selected !== 0 && rows[0].admitted === 1 && !rows[0].duplicates;
    $("progress").className = issue || finishError || missedRepeat ? "warn" : "";
    $("progress").textContent = finishError ? "尚未確認完成，請核對數字後再試。" :
      (missedRepeat ? "請返回 Direct 重掃並再次核銷。　" : "") +
      "待同步 " + total("pending") + "　衝突 " + total("conflicts") + "　Direct 重複拒絕 " + rows[0].duplicates;
    $("finish").disabled = !online || sending || !ready;
  }
  tabs.forEach((tab,i) => tab.onclick = () => { selected = i; draw(); });
  $("finish").onclick = async () => {
    if (!online || sending || $("finish").disabled) return;
    $("finish").disabled = sending = true;
    try {
      const result = await fetch("/finish", { method:"POST", headers:{"x-venue":"finish"}, signal:AbortSignal.timeout(5000) });
      if (!result.ok) throw new Error();
      end(true);
    } catch {
      sending = false;
      finishError = true;
      draw();
    }
  };
  async function poll() {
    try {
      const result = await fetch("/state",{ cache:"no-store", signal:AbortSignal.timeout(4000) });
      if (!result.ok) throw new Error();
      state = await result.json();
      if (ended) return;
      online = true;
      $("connection").className = "";
      draw();
    } catch {
      if (ended) return;
      online = false;
      $("connection").className = "warn";
      $("connection").textContent = "狀態更新中斷，正在重試";
      $("finish").disabled = true;
    }
    if (!ended) setTimeout(poll,1200);
  }
  poll();
</script>
</html>`;

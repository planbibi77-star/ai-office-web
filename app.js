"use strict";

const CONFIG = window.AI_OFFICE_CONFIG;
// 기본 참가는 현재 4인. 추후 연결 4인(bird·gemini·gpt·codex)은 정식 슬롯(토글 OFF 기본, 언제든 켜서 사용).
// 구 슬롯(rok·claude)은 과거 기록 표시 호환용으로만 남긴다.
const CORE_AGENTS = ["pickle", "muse", "click", "butjjang"];
const STANDBY_AGENTS = ["bird", "gemini", "gpt", "codex"];
const LEGACY_AGENTS = ["rok", "claude"];
const ROSTER_AGENTS = [...CORE_AGENTS, ...STANDBY_AGENTS];
// 사용자 지시(2026-12-20): 붓짱=뮤즈(뮤즈1)와 겹치지 않게 똑똑이(뮤즈1), 똑순이(뮤즈2), 플랜비(피클2)로 병기.
const NAMES = {
  web: "대표님", pickle: "윙", muse: "똑똑이(뮤즈1)", click: "플랜비(피클2)",
  butjjang: "똑순이(뮤즈2)", bird: "버드",
  gemini: "제미나이", gpt: "지피티", codex: "코덱스",
  rok: "록비서", claude: "클로드",
};
const AVATARS = { web: "👑", pickle: "윙", muse: "똑", click: "플", butjjang: "순", bird: "버", gemini: "제", gpt: "지", codex: "코", rok: "록", claude: "클" };
const AGENT_ROLES = { web: "지시", pickle: "총괄·실행", muse: "리서치·요약", click: "기획·조율", butjjang: "SNS·창작", bird: "신입 보조", gemini: "추후 연결", gpt: "추후 연결", codex: "추후 연결", rok: "구 슬롯", claude: "구 슬롯" };

const SESSION_KEY = "ai-office-session";

// 세션 토큰은 localStorage에 둔다 — 새로고침은 물론 브라우저·앱을 닫았다 열어도 로그인이 유지된다.
// 서버 토큰은 24시간 만료이며, 만료됐거나 401이 오면 스스로 지우고 로그인 화면으로 돌아간다.
function readSession() {
  try {
    const saved = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY) || "";
    if (localStorage.getItem(SESSION_KEY)) sessionStorage.removeItem(SESSION_KEY);
    return saved;
  } catch (err) { return ""; }
}

function sessionClaim(token) {
  try {
    const body = token.split(".")[0];
    const pad = body + "=".repeat((4 - (body.length % 4)) % 4);
    return JSON.parse(atob(pad.replace(/-/g, "+").replace(/_/g, "/")));
  } catch (err) { return null; }
}

function saveSession(token) {
  try { localStorage.setItem(SESSION_KEY, token); } catch (err) {}
  try { sessionStorage.removeItem(SESSION_KEY); } catch (err) {}
}

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (err) {}
  try { sessionStorage.removeItem(SESSION_KEY); } catch (err) {}
}

function validSession() {
  const token = readSession();
  if (!token) return "";
  const claim = sessionClaim(token);
  if (!claim || !claim.exp || claim.exp * 1000 <= Date.now()) {
    clearSession();
    return "";
  }
  return token;
}

let sessionToken = validSession();
let mode = "meeting";           // "meeting" | "one-on-one"
let oneOnOneTarget = null;
let meetingTurns = Number(sessionStorage.getItem("ai-office-turns") || 12);
let discussionMode = sessionStorage.getItem("ai-office-discuss") || "free"; // "free" | "round"
let activeMeetingId = null;
let pollTimer = null;
let lastItems = [];             // 대화 저장용 최근 피드
let replyTarget = null;         // {id, name, text} 답글 대상 말풍선
let selectedAgendaId = null;    // 회의 시작 시 연동할 안건
let lastAgendas = [];
let pendingAttachments = [];    // 업로드 완료, 전송 대기 중인 첨부 메타데이터
let conclusionExpanded = sessionStorage.getItem("ai-office-conclusion-expanded") === "1";
// 부서·업무 진행 대시보드: activeDeptId가 null이면 대화실, 값이 있으면 그 부서 대시보드
let deptData = null;            // {departments, summary, upcoming}
let activeDeptId = null;
let deptAddOpen = false;        // 새 업무 추가 폼이 열려 있으면 주기 갱신 시 입력을 지우지 않는다

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

async function api(path, options = {}) {
  const resp = await fetch(CONFIG.RELAY_URL + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionToken}`,
      ...(options.headers || {}),
    },
  });
  if (resp.status === 401) { logout(); throw new Error("세션 만료"); }
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw new Error(data.detail || `요청 실패 (${resp.status})`);
  }
  return resp.json();
}

// ------------------------------------------------------------------ 로그인

function showRoom(email) {
  $("#login-gate").hidden = true;
  $("#room").hidden = false;
  $("#who").textContent = email || "";
  refreshFeed();
  loadDepartments();
  pollTimer = setInterval(refreshFeed, 5000);
}

function logout() {
  sessionToken = "";
  clearSession();
  clearInterval(pollTimer);
  resetDeptView();
  $("#room").hidden = true;
  $("#login-gate").hidden = false;
}

async function onGoogleCredential(response) {
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    });
    if (!resp.ok) throw new Error("허용되지 않은 계정이거나 로그인에 실패했습니다.");
    const data = await resp.json();
    sessionToken = data.session_token;
    saveSession(sessionToken);
    showRoom(data.email);
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
}

window.addEventListener("load", () => {
  $$(".pill").forEach((p) =>
    p.classList.toggle("on", Number(p.dataset.turns) === meetingTurns));
  $$(".discuss").forEach((b) =>
    b.classList.toggle("on", b.dataset.discuss === discussionMode));
  if (sessionToken) {
    showRoom(sessionClaim(sessionToken)?.email || "");
    return;
  }
  const init = () => {
    if (!window.google?.accounts?.id) { setTimeout(init, 300); return; }
    google.accounts.id.initialize({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      callback: onGoogleCredential,
      // 구글에 로그인된 계정이 하나뿐이면 클릭 없이 자동 로그인
      auto_select: true,
      cancel_on_tap_outside: true,
    });
    google.accounts.id.renderButton($("#google-btn"),
      { theme: "outline", size: "large", text: "signin_with" });
    // 저장된 세션이 없을 때 조용한 재로그인 시도. 브라우저가 막으면 버튼 로그인만 남는다.
    try { google.accounts.id.prompt(() => {}); } catch (err) {}
  };
  init();
});

$("#logout").addEventListener("click", () => {
  // 직접 로그아웃한 경우엔 구글 자동 선택도 꺼서 바로 다시 로그인되지 않게 한다.
  // (다음에 로그인 버튼으로 들어오면 다시 켜진다)
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch (err) {}
  logout();
});

// ------------------------------------------------------------------ 컨트롤

$$(".toggle").forEach((btn) =>
  btn.addEventListener("click", () => btn.classList.toggle("on")));

$("#mode-meeting").addEventListener("click", () => {
  mode = "meeting"; oneOnOneTarget = null;
  $$(".mode").forEach((b) => b.classList.toggle("on", b.id === "mode-meeting"));
  $("#turn-row").style.display = "";
  $("#discussion-row").style.display = "";
});

$$(".one-on-one").forEach((btn) =>
  btn.addEventListener("click", () => {
    mode = "one-on-one"; oneOnOneTarget = btn.dataset.agent;
    $$(".mode").forEach((b) => b.classList.toggle("on", b === btn));
    $("#turn-row").style.display = "none";
    $("#discussion-row").style.display = "none";
  }));

$$(".pill").forEach((btn) =>
  btn.addEventListener("click", () => {
    meetingTurns = Number(btn.dataset.turns);
    sessionStorage.setItem("ai-office-turns", meetingTurns);
    $$(".pill").forEach((p) => p.classList.toggle("on", p === btn));
  }));

$$(".discuss").forEach((btn) =>
  btn.addEventListener("click", () => {
    discussionMode = btn.dataset.discuss;
    sessionStorage.setItem("ai-office-discuss", discussionMode);
    $$(".discuss").forEach((b) => b.classList.toggle("on", b === btn));
  }));

$("#end-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  try {
    await api("/api/chat/end", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

$("#extend-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  try {
    await api("/api/chat/extend", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId, add_turns: 4 }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

function selectedParticipants() {
  return $$(".toggle.on").map((b) => b.dataset.agent);
}

// ------------------------------------------------------------------ 피드

function setStatus(text) {
  const el = $("#status-line");
  el.textContent = text || "";
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => {
    if (el.textContent === text) el.textContent = "";
  }, 12000);
}
let statusTimer = null;

function renderFeed(data) {
  lastItems = data.items || [];
  renderBriefing(data);
  renderConclusion(data);
  renderAgendas(data.agendas || []);
  const feed = $("#feed");
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  feed.innerHTML = "";

  if (!lastItems.length && !(data.active_meetings || []).length) {
    feed.appendChild(emptyFeed());
  }

  for (const item of data.items) {
    if (item.kind === "conclusion") {
      feed.appendChild(conclusionFeedCard(item));
    } else if (item.kind === "summary") {
      feed.appendChild(summaryCard(item));
    } else if (item.source === "web") {
      feed.appendChild(bubble("web", item.message, item));
    } else if (item.passed) {
      feed.appendChild(passBadge(item.source));
    } else if (item.reply || (item.attachments || []).length) {
      feed.appendChild(bubble(item.source, item.reply || "", item));
    } else if (item.status === "pending") {
      feed.appendChild(bubble(item.source, "답변을 준비하고 있어요…", item, true));
    }
  }

  const active = data.active_meetings || [];
  activeMeetingId = active.length ? active[active.length - 1].meeting_id : null;
  $("#extend-btn").hidden = !activeMeetingId;
  $("#end-btn").hidden = !activeMeetingId;
  renderMeetingBar(data);
  renderRoster(data);
  if (nearBottom) feed.scrollTop = feed.scrollHeight;

  const unacked = data.items.filter((i) => !i.acked && i.status === "done").map((i) => i.id);
  if (unacked.length) {
    api("/api/chat/ack", { method: "POST", body: JSON.stringify({ ids: unacked }) })
      .catch(() => {});
  }
}

function emptyFeed() {
  const box = document.createElement("div");
  box.className = "feed-empty";
  box.innerHTML = `<div class="feed-empty-icon">💬</div>
    <h2>아직 대화가 없어요</h2>
    <p>아래 입력창에 지시를 적고 <b>보내기</b>를 누르면 네 비서가 회의를 시작합니다.</p>
    <div class="feed-empty-tips"><span>@똑똑이 요약해줘</span><span>@윙 진행 상황 알려줘</span><span>@플랜비 일정 정리해줘</span></div>`;
  return box;
}

// 비서별 활동 상태: 대기 / 응답 대기 / 회의 참여 / 지목 / 손들기 · 추후 연결 4인은 기본 '연결 전'
function renderRoster(data) {
  const statuses = {};
  for (const agent of CORE_AGENTS) statuses[agent] = { state: "idle", label: "대기" };
  for (const agent of STANDBY_AGENTS) statuses[agent] = { state: "standby", label: "연결 전" };
  const pendingCounts = {};
  for (const item of data.items || []) {
    if (item.status === "pending" && ROSTER_AGENTS.includes(item.source)) {
      pendingCounts[item.source] = (pendingCounts[item.source] || 0) + 1;
    }
  }
  const active = data.active_meetings || [];
  const meeting = active.length ? active[active.length - 1] : null;
  for (const agent of ROSTER_AGENTS) {
    const st = statuses[agent];
    if (pendingCounts[agent]) {
      st.state = "pending";
      st.label = "응답 준비 중";
      continue;
    }
    if (!meeting) continue;
    const queue = meeting.claim_queue || [];
    const idx = queue.indexOf(agent);
    if (idx >= 0) {
      st.state = "claim";
      st.label = `손들기 ${idx + 1}번째`;
    } else if ((meeting.mentioned || []).includes(agent)) {
      st.state = "mentioned";
      st.label = "지목됨";
    } else if ((meeting.participants || []).includes(agent)) {
      st.state = "meeting";
      st.label = "회의 참여 중";
    }
  }
  $$("#team-roster .roster-item").forEach((el) => {
    const st = statuses[el.dataset.agent];
    if (!st) return;
    const pill = el.querySelector(".roster-status");
    if (pill) {
      pill.dataset.status = st.state;
      const label = pill.querySelector("span");
      if (label) label.textContent = st.label;
      return;
    }
    // 추후 연결 4인: 상태 배지 대신 이름 아래 작은 메모를 상태에 맞춰 바꾼다
    const note = el.querySelector(".standby-note");
    if (note) {
      note.textContent = st.state === "standby" ? "추후 연결" : st.label;
      el.classList.toggle("is-active", st.state !== "standby");
    }
  });
}

// 진행 중 회의 진행 바 (자유 토론 발언 수 / 순서제 턴)
function renderMeetingBar(data) {
  const bar = $("#meeting-bar");
  const active = data.active_meetings || [];
  if (!active.length) {
    bar.hidden = true;
    return;
  }
  const m = active[active.length - 1];
  bar.hidden = false;
  const modeEl = $("#meeting-mode");
  modeEl.textContent = m.mode === "free" ? "자유 토론" : "순서제 회의";
  modeEl.dataset.mode = m.mode || "free";
  const parts = $("#meeting-participants");
  parts.innerHTML = "";
  for (const p of m.participants || []) {
    const chip = document.createElement("span");
    chip.className = `mp-chip ${p}`;
    const av = document.createElement("span");
    av.className = "mp-avatar";
    av.textContent = AVATARS[p] || (NAMES[p] || p).slice(0, 1);
    const nm = document.createElement("span");
    nm.textContent = NAMES[p] || p;
    chip.append(av, nm);
    parts.appendChild(chip);
  }
  const pendingTurns = lastItems
    .filter((i) => i.meeting_id === m.meeting_id && i.turn_index)
    .map((i) => i.turn_index);
  const current = m.mode === "round"
    ? Math.max(0, ...pendingTurns)
    : (m.speech_count || 0);
  const total = m.meeting_turns || 0;
  $("#meeting-count").textContent = m.mode === "round"
    ? `턴 ${current}/${total}` : `발언 ${current}/${total}`;
  const pct = total ? Math.min(100, Math.max(4, Math.round(current / total * 100))) : 0;
  $("#meeting-progress-fill").style.width = `${pct}%`;
  $("#meeting-topic").textContent = m.topic || "";
  const stateEl = $("#meeting-state");
  stateEl.innerHTML = "";
  const addChip = (text, kind) => {
    const chip = document.createElement("span");
    chip.className = `state-chip ${kind}`;
    chip.textContent = text;
    stateEl.appendChild(chip);
  };
  if ((m.mode || "free") === "free") {
    (m.claim_queue || []).forEach((p, i) => addChip(`✋ ${i + 1} ${NAMES[p] || p}`, "claim"));
    (m.mentioned || []).forEach((p) => addChip(`@${NAMES[p] || p} 지목`, "mention"));
    if (!(m.claim_queue || []).length && !(m.mentioned || []).length) {
      addChip(m.waiting_for_claim ? "손들기 대기 중" : "발언 진행 중", "idle");
    }
  } else {
    addChip("다음 차례 답변을 기다리는 중", "idle");
  }
}

function quoteBlock(item) {
  const quote = item.reply_quote ||
    (item.reply_to ? (() => {
      const original = lastItems.find((i) => i.id === item.reply_to);
      if (!original) return null;
      const text = original.source === "web" ? original.message
        : (original.reply || "");
      return { name: NAMES[original.source], text: snippet(text, 120) };
    })() : null);
  if (!quote) return null;
  const el = document.createElement("div");
  el.className = "reply-quote";
  const who = document.createElement("strong");
  who.textContent = `↩ ${quote.name}에게 답글`;
  const body = document.createElement("span");
  body.textContent = quote.text;
  el.append(who, body);
  return el;
}

function replyButton(item, name, text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "reply-btn";
  btn.textContent = "↩ 답글";
  btn.addEventListener("click", () => setReplyTarget(item.id, name, text));
  return btn;
}

function setReplyTarget(id, name, text) {
  replyTarget = { id, name, text: snippet(text, 80) };
  $("#reply-bar-text").textContent = `↩ ${name}: ${replyTarget.text}`;
  $("#reply-bar").hidden = false;
  $("#input").focus();
}

function clearReplyTarget() {
  replyTarget = null;
  $("#reply-bar").hidden = true;
  $("#reply-bar-text").textContent = "";
}

$("#reply-cancel").addEventListener("click", clearReplyTarget);

function fmtClock(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function bubble(source, text, item, pending = false) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${source}`;
  const avatar = document.createElement("span");
  avatar.className = `avatar ${source}`;
  avatar.textContent = AVATARS[source] || (NAMES[source] || source).slice(0, 1);
  const inner = document.createElement("div");
  inner.className = "msg-body";
  const meta = document.createElement("div");
  meta.className = "meta";
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = NAMES[source] || source;
  const role = document.createElement("span");
  role.className = "role";
  role.textContent = AGENT_ROLES[source] || "비서";
  meta.append(name, role);
  const at = source === "web" ? item.created_at : (item.replied_at || item.created_at);
  if (at && !pending) {
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = fmtClock(at);
    meta.appendChild(time);
  }
  if (item.turn_index && item.meeting_turns > 1) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = item.mode === "free"
      ? `발언 ${item.turn_index}/${item.meeting_turns}`
      : `회의 ${item.turn_index}/${item.meeting_turns}`;
    meta.appendChild(badge);
  }
  if (!pending) meta.appendChild(replyButton(item, NAMES[source], text));
  const body = document.createElement("div");
  body.className = "bubble" + (pending ? " pending" : "");
  const quote = quoteBlock(item);
  if (quote) body.appendChild(quote);
  const textEl = document.createElement("span");
  // 첨부만 보낸 메시지의 자리표시 문구는 숨긴다
  const showText = !(text === "(첨부 파일)" && (item.attachments || []).length);
  if (showText && text) {
    textEl.innerHTML = highlightMentions(text);
    body.appendChild(textEl);
  }
  const attached = attachmentBlock(item);
  if (attached) body.appendChild(attached);
  inner.append(meta, body);
  wrap.append(avatar, inner);
  return wrap;
}

function passBadge(source) {
  const wrap = document.createElement("div");
  wrap.className = "pass-line";
  wrap.textContent = `${NAMES[source]} 패스`;
  return wrap;
}

function highlightMentions(text) {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 이름 뒤 \b는 한글에서 경계가 잡히지 않아(@뮤즈 다음이 공백·조사) 하이라이트가 되지 않았다.
  // 이름 뒤에 영문·숫자가 이어질 때만 제외하는 lookahead로 바꿔 한글 이름도 강조된다.
  // 옛 이름(뮤즈·피클·플랜B·뮤즈2·붓짱·클릭)은 지난 메시지 호환용으로 함께 남긴다.
  return esc.replace(/@(똑똑이|똑순이|플랜비|플랜B|피클2|피클|윙|뮤즈2|뮤즈1|뮤즈|록비서|클릭|붓짱|버드|제미나이|지피티|챗지피티|코덱스|클로드|muse|pickle|rok|click|butjjang|bird|gemini|gpt|chatgpt|codex)(?![A-Za-z0-9_])/gi,
    '<mark class="mention">@$1</mark>');
}

async function refreshFeed() {
  if (!sessionToken) return;
  try {
    renderFeed(await api("/api/chat/feed"));
    // 부서 대시보드를 보고 있는 동안에도 최신 현황을 유지한다(입력 중엔 다시 그리지 않음)
    if (activeDeptId) loadDepartments(true);
  } catch (err) {
    if (err.message !== "세션 만료") setStatus("연결 확인 중… " + err.message);
  }
}

// ------------------------------------------------------------------ 첨부 파일

const ATTACH_LIMITS = { image: 10, video: 50, file: 20 }; // MB

function attachKind(file) {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  return "file";
}

function fmtSize(bytes) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + "MB";
  return Math.max(1, Math.round(bytes / 1024)) + "KB";
}

function attachmentBlock(item) {
  const list = item.attachments || [];
  if (!list.length) return null;
  const wrap = document.createElement("div");
  wrap.className = "attachments";
  for (const meta of list) {
    const url = CONFIG.RELAY_URL + meta.url;
    if (meta.kind === "image") {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener";
      link.className = "attach-preview";
      const img = document.createElement("img");
      img.src = url;
      img.alt = meta.filename;
      img.loading = "lazy";
      img.className = "attach-image";
      link.appendChild(img);
      wrap.appendChild(link);
    } else if (meta.kind === "video") {
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.preload = "metadata";
      video.className = "attach-video";
      wrap.appendChild(video);
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener";
      link.className = "attach-file";
      const icon = document.createElement("span");
      icon.className = "attach-icon";
      icon.textContent = "📄";
      const info = document.createElement("span");
      info.className = "attach-info";
      const fname = document.createElement("strong");
      fname.textContent = meta.filename;
      const sub = document.createElement("small");
      sub.textContent = `파일 · ${fmtSize(meta.size)}`;
      info.append(fname, sub);
      const dl = document.createElement("span");
      dl.className = "attach-dl";
      dl.textContent = "다운로드 ↓";
      link.append(icon, info, dl);
      wrap.appendChild(link);
    }
  }
  return wrap;
}

function renderAttachBar() {
  const bar = $("#attach-bar");
  bar.innerHTML = "";
  bar.hidden = !pendingAttachments.length;
  for (const meta of pendingAttachments) {
    const chip = document.createElement("span");
    chip.className = "attach-chip";
    if (meta.kind === "image" && meta.url) {
      const img = document.createElement("img");
      img.src = CONFIG.RELAY_URL + meta.url;
      img.alt = meta.filename;
      chip.appendChild(img);
    }
    const icon = meta.kind === "image" ? "🖼️" : meta.kind === "video" ? "🎬" : "📄";
    const label = document.createElement("span");
    label.textContent = `${icon} ${meta.filename} (${fmtSize(meta.size)})`;
    chip.appendChild(label);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attach-remove";
    remove.textContent = "✕";
    remove.title = "첨부 취소";
    remove.addEventListener("click", () => {
      pendingAttachments = pendingAttachments.filter((m) => m.id !== meta.id);
      renderAttachBar();
    });
    chip.appendChild(remove);
    bar.appendChild(chip);
  }
}

async function uploadFiles(files) {
  for (const file of files) {
    const kind = attachKind(file);
    const limit = ATTACH_LIMITS[kind];
    const label = kind === "image" ? "사진" : kind === "video" ? "영상" : "파일";
    if (file.size > limit * 1024 * 1024) {
      setStatus(`${label}은 ${limit}MB까지 올릴 수 있어요: ${file.name} (${fmtSize(file.size)})`);
      continue;
    }
    if (pendingAttachments.length >= 10) {
      setStatus("첨부는 메시지당 최대 10개까지예요.");
      break;
    }
    setStatus(`업로드 중… ${file.name}`);
    try {
      const form = new FormData();
      form.append("file", file);
      const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionToken}` },
        body: form,
      });
      if (resp.status === 401) { logout(); return; }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || `업로드 실패 (${resp.status})`);
      pendingAttachments.push(data.attachment);
      renderAttachBar();
      setStatus(`첨부 준비 완료: ${file.name}. 보내기를 누르면 함께 전송돼요.`);
    } catch (err) {
      setStatus(err.message);
    }
  }
  $("#input").focus();
}

$("#attach-btn").addEventListener("click", () => $("#file-input").click());
$("#file-input").addEventListener("change", (event) => {
  uploadFiles([...event.target.files]);
  event.target.value = "";
});

// 끌어다 놓기
const roomEl = $("#room");
roomEl.addEventListener("dragover", (event) => {
  event.preventDefault();
  roomEl.classList.add("dragging");
});
roomEl.addEventListener("dragleave", (event) => {
  if (!roomEl.contains(event.relatedTarget)) roomEl.classList.remove("dragging");
});
roomEl.addEventListener("drop", (event) => {
  event.preventDefault();
  roomEl.classList.remove("dragging");
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length) uploadFiles(files);
});

// 붙여넣기 (스크린샷 등)
$("#input").addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.files || [])];
  if (files.length) {
    event.preventDefault();
    uploadFiles(files);
  }
});

// ------------------------------------------------------------------ 전송

$("#composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#input");
  const message = input.value.trim();
  if (!message && !pendingAttachments.length) return;

  let payload;
  if (mode === "one-on-one") {
    payload = { message, participants: [oneOnOneTarget], meeting_turns: 1,
                target: oneOnOneTarget, agenda_id: selectedAgendaId };
  } else {
    const participants = selectedParticipants();
    if (!participants.length) { setStatus("참가 비서를 한 명 이상 선택하세요."); return; }
    payload = { message, participants, mode: discussionMode,
                meeting_turns: meetingTurns, target: null,
                meeting_id: activeMeetingId,
                // 진행 중 회의 개입에는 안건을 새로 붙이지 않는다
                agenda_id: activeMeetingId ? null : selectedAgendaId };
  }
  if (replyTarget) payload.reply_to = replyTarget.id;
  if (pendingAttachments.length) {
    payload.attachments = pendingAttachments.map((m) => m.id);
  }

  input.value = "";
  try {
    await api("/api/chat/send", { method: "POST", body: JSON.stringify(payload) });
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    if (payload.agenda_id) selectedAgendaId = null;
    refreshFeed();
  } catch (err) {
    input.value = message;
    setStatus(err.message);
  }
});

// Enter 전송 (Shift+Enter 줄바꿈, 한글 조합 중에는 전송 안 함)
$("#input").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("#composer").requestSubmit();
  }
});

// ------------------------------------------------------------------ 아침 브리핑 카드

const DECISION_WORDS = /결정|합의|확정|승인|하기로|채택/;
const TODO_WORDS = /일정|할 일|할일|마감|예정|오늘|내일|준비/;

function sameDay(iso, ref) {
  if (!iso) return false;
  const d = new Date(iso);
  return d.getFullYear() === ref.getFullYear() &&
         d.getMonth() === ref.getMonth() &&
         d.getDate() === ref.getDate();
}

function visibleMessages(items) {
  // 대표님 지시 + 비서 발언만 (패스·대기 제외)
  const msgs = [];
  for (const item of items) {
    if (item.kind === "summary" || item.kind === "conclusion") continue;
    if (item.source === "web") {
      msgs.push({ name: NAMES.web, at: item.created_at, text: item.message });
    } else if (item.reply) {
      msgs.push({ name: NAMES[item.source], at: item.replied_at, text: item.reply });
    }
  }
  return msgs;
}

function snippet(text, max = 90) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "…" : flat;
}

function briefList(el, lines, emptyText) {
  el.innerHTML = "";
  if (!lines.length) {
    const span = document.createElement("span");
    span.className = "brief-empty";
    span.textContent = emptyText;
    el.appendChild(span);
    return;
  }
  const ul = document.createElement("ul");
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = line;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

function renderBriefing(data) {
  const items = data.items || [];
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const msgs = visibleMessages(items);
  const todayMsgs = msgs.filter((m) => sameDay(m.at, today));

  // ① 오늘 일정·할 일: 오늘 메시지 중 일정·할 일 키워드 포함
  const todos = todayMsgs
    .filter((m) => TODO_WORDS.test(m.text))
    .slice(-3)
    .map((m) => `${m.name}: ${snippet(m.text)}`);
  briefList($("#brief-today"), todos, "없음");

  // ② 새 결정: 오늘 결정 키워드 포함 메시지. 없으면 '새 결정 없음' 배지
  const cardDecisions = (data.latest_conclusion &&
      sameDay(data.latest_conclusion.created_at, today))
    ? (data.latest_conclusion.decided || []).slice(-3)
    : [];
  const decisions = cardDecisions.length ? cardDecisions : todayMsgs
    .filter((m) => DECISION_WORDS.test(m.text))
    .slice(-3)
    .map((m) => `${m.name}: ${snippet(m.text)}`);
  const decEl = $("#brief-decisions");
  if (!decisions.length) {
    decEl.innerHTML = "";
    const badge = document.createElement("span");
    badge.className = "no-decision-badge";
    badge.textContent = "새 결정 없음";
    decEl.appendChild(badge);
  } else {
    briefList(decEl, decisions, "새 결정 없음");
  }

  // ③ 진행 중 회의·대기
  const active = data.active_meetings || [];
  const pendingCount = items.filter((i) => i.status === "pending").length;
  const activeLines = active.map((m) => {
    const names = m.participants.map((p) => NAMES[p]).join(" · ");
    const modeLabel = m.mode === "free" ? "자유 토론" : "순서제";
    return `${modeLabel} (${names}) 발언 ${m.speech_count || 0}/${m.meeting_turns} — ${snippet(m.topic, 50)}`;
  });
  if (pendingCount) activeLines.push(`답변 대기 ${pendingCount}건`);
  briefList($("#brief-active"), activeLines, "없음");

  // ④ 어제 요약: 어제 요약 카드, 없으면 가장 최근 요약 카드
  const summaries = items.filter((i) => i.kind === "summary" && i.reply);
  const ySummary = summaries.filter((i) => sameDay(i.replied_at, yesterday)).pop();
  const latest = ySummary || summaries[summaries.length - 1];
  if (latest) {
    const firstLine = latest.reply.split("\n").map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) || latest.reply;
    const label = ySummary ? "" : `(${fmtTime(latest.replied_at).slice(0, 10)} 요약) `;
    briefList($("#brief-yesterday"), [label + snippet(firstLine, 140)], "없음");
  } else {
    briefList($("#brief-yesterday"), [], "없음");
  }
}

$("#briefing-toggle").addEventListener("click", () => {
  const grid = $("#briefing-grid");
  const collapsed = grid.hidden = !grid.hidden;
  $("#briefing-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#briefing-arrow").textContent = collapsed ? "▸" : "▾";
  sessionStorage.setItem("ai-office-briefing-collapsed", collapsed ? "1" : "");
});

// 모바일은 기본 접힘(대화부터 보이게), 사용자가 펼친 적 있으면 그 선택 유지
const briefingPref = sessionStorage.getItem("ai-office-briefing-collapsed");
if (briefingPref === "1" || (briefingPref === null && window.matchMedia("(max-width: 640px)").matches)) {
  $("#briefing-grid").hidden = true;
  $("#briefing-toggle").setAttribute("aria-expanded", "false");
  $("#briefing-arrow").textContent = "▸";
}

// 설정 패널(참가·방식·토론·상한·기록) 숨기기: 기본 보이기, 숨기면 선택 유지
function setControlsHidden(hidden) {
  $("#controls").hidden = hidden;
  $("#controls-toggle").setAttribute("aria-expanded", String(!hidden));
  $("#controls-toggle-label").textContent = hidden ? "설정 보이기" : "설정 숨기기";
  $("#controls-arrow").textContent = hidden ? "▸" : "▾";
}
$("#controls-toggle").addEventListener("click", () => {
  const hidden = !$("#controls").hidden;
  setControlsHidden(hidden);
  localStorage.setItem("ai-office-controls-hidden", hidden ? "1" : "");
});
// 설정 패널(참가·방식·토론·상한·기록) 숨기기: 대화 공간을 넓히려 기본은 접힘,
// 펼침/접힘 선택은 기기에 유지한다.
const controlsPref = localStorage.getItem("ai-office-controls-hidden");
setControlsHidden(controlsPref === null ? true : controlsPref === "1");

// 빠른 멘션 칩: 입력창 커서 자리에 @이름 추가
$$(".mention-chip").forEach((btn) =>
  btn.addEventListener("click", () => {
    const input = $("#input");
    const insert = `@${btn.dataset.mention} `;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = input.value.slice(0, start) + insert + input.value.slice(end);
    const pos = start + insert.length;
    input.setSelectionRange(pos, pos);
    input.focus();
  }));

// ------------------------------------------------------------------ 기록 (저장·요약·비우기)

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
         `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
         `-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function downloadMarkdown(filename, text) {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function conversationMarkdown(items) {
  const lines = [`# AI 비서실 대화 기록`, ``, `저장 시각: ${fmtTime(new Date().toISOString())}`, ``];
  for (const item of items) {
    if (item.kind === "conclusion" && item.conclusion) {
      const c = item.conclusion;
      lines.push(`## 📌 결론 카드 (${fmtTime(item.created_at)})`, ``,
        `- 결정된 것: ${(c.decided || []).join(" / ") || "없음"}`,
        `- 보류된 것: ${(c.held || []).join(" / ") || "없음"}`,
        `- 담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}`,
        `- 대표님 승인 필요: ${approvalText(c.approval_needed)}`, ``);
    } else if (item.kind === "summary") {
      if (item.reply) lines.push(`## 📝 대화 요약 (${fmtTime(item.replied_at)})`, ``, item.reply, ``);
    } else if (item.source === "web") {
      if (item.reply_quote) lines.push(`> ↩ ${item.reply_quote.name}: ${item.reply_quote.text}`, ``);
      lines.push(`**👑 대표님** (${fmtTime(item.created_at)})`, ``, item.message, ``);
      for (const m of item.attachments || []) {
        lines.push(`- 첨부: ${m.filename} (${m.kind}, ${fmtSize(m.size)}) ${CONFIG.RELAY_URL}${m.url}`, ``);
      }
    } else if (item.passed) {
      lines.push(`> ${NAMES[item.source]} 패스`, ``);
    } else if (item.reply || (item.attachments || []).length) {
      if (item.reply_quote) lines.push(`> ↩ ${item.reply_quote.name}: ${item.reply_quote.text}`, ``);
      lines.push(`**${AVATARS[item.source]} ${NAMES[item.source]}** (${fmtTime(item.replied_at)})`,
                 ``, item.reply || "", ``);
      for (const m of item.attachments || []) {
        lines.push(`- 첨부: ${m.filename} (${m.kind}, ${fmtSize(m.size)}) ${CONFIG.RELAY_URL}${m.url}`, ``);
      }
    }
  }
  return lines.join("\n");
}

function summaryCard(item) {
  const card = document.createElement("div");
  card.className = "summary-card";
  const title = document.createElement("div");
  title.className = "summary-title";
  title.textContent = item.reply
    ? `📝 대화 요약 · ${fmtTime(item.replied_at)}`
    : "📝 요약 준비 중… 똑똑이가 정리하고 있어요";
  card.appendChild(title);
  if (item.reply) {
    const body = document.createElement("div");
    body.className = "summary-body";
    body.textContent = item.reply;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tool";
    btn.textContent = "요약 파일 다운로드";
    btn.addEventListener("click", () =>
      downloadMarkdown(`ai-office-summary-${stamp()}.md`,
        `# AI 비서실 대화 요약\n\n${item.reply}\n`));
    card.append(body, btn,
      replyButton(item, "요약", item.reply.split("\n")[0] || "대화 요약"));
  }
  return card;
}

$("#save-btn").addEventListener("click", () => {
  if (!lastItems.length) { setStatus("저장할 대화가 없습니다."); return; }
  downloadMarkdown(`ai-office-${stamp()}.md`, conversationMarkdown(lastItems));
  setStatus("대화를 마크다운 파일로 저장했어요.");
});

$("#summarize-btn").addEventListener("click", async () => {
  try {
    const data = await api("/api/chat/summarize", { method: "POST", body: "{}" });
    setStatus(data.duplicate
      ? "이미 요약을 준비 중이에요."
      : "똑똑이에게 요약을 요청했어요. 잠시만 기다려주세요.");
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

$("#clear-btn").addEventListener("click", async () => {
  if (!confirm("화면을 비울까요? 원본은 서버에 그대로 보존되고, 화면에서만 숨겨집니다.\n비운 뒤 새 대화부터 다시 표시돼요.")) return;
  try {
    const data = await api("/api/chat/clear", { method: "POST", body: "{}" });
    lastItems = [];
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    await refreshFeed();
    setStatus(`화면을 비웠어요. 이전 대화 ${data.hidden_items ?? 0}건은 서버에 보존돼 있습니다.`);
  } catch (err) { setStatus(err.message); }
});

// ------------------------------------------------------------------ 결론 카드

function approvalText(value) {
  if (value === true) return "필요";
  if (typeof value === "string" && value.trim()) return value;
  return "불필요";
}

function conclList(el, lines) {
  el.innerHTML = "";
  if (!lines.length) {
    const span = document.createElement("span");
    span.className = "brief-empty";
    span.textContent = "없음";
    el.appendChild(span);
    return;
  }
  const ul = document.createElement("ul");
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = line;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

$("#conclusion-toggle").addEventListener("click", () => {
  conclusionExpanded = !conclusionExpanded;
  sessionStorage.setItem("ai-office-conclusion-expanded",
    conclusionExpanded ? "1" : "");
  renderConclusion({ latest_conclusion: lastConclusion, ended_meetings: lastEndedMeetings });
});

let lastConclusion = null;
let lastEndedMeetings = [];

function renderConclusion(data) {
  lastConclusion = data.latest_conclusion || null;
  lastEndedMeetings = data.ended_meetings || [];
  const card = data.latest_conclusion;
  const ended = data.ended_meetings || [];
  const lastEnded = ended[ended.length - 1];
  const missing = !!(lastEnded && lastEnded.conclusion_missing &&
    (!card || card.meeting_id !== lastEnded.meeting_id));
  const section = $("#conclusion");
  section.hidden = !card && !missing;
  // 기본 한 줄 접힘: 대화창을 좁히지 않게. 펼침 선택은 세션에 유지.
  $("#conclusion-grid").hidden = !card || !conclusionExpanded;
  $("#conclusion-toggle").setAttribute("aria-expanded",
    String(!!card && conclusionExpanded));
  $("#conclusion-arrow").textContent =
    card && conclusionExpanded ? "▾" : "▸";
  $("#conclusion-missing").hidden = !missing;
  if (!card) {
    $("#conclusion-approval").hidden = true;
    $("#conclusion-summary").textContent = "";
    $("#conclusion-meta").textContent = "";
    return;
  }
  const needApproval = card.approval_needed === true ||
    (typeof card.approval_needed === "string" && card.approval_needed.trim() !== "");
  $("#conclusion-approval").hidden = !needApproval;
  section.classList.toggle("needs-approval", needApproval);
  $("#conclusion-summary").textContent = conclusionExpanded ? "" :
    snippet((card.decided || [])[0] || (card.held || [])[0] || "", 60);
  $("#conclusion-meta").textContent =
    `${NAMES[card.source] || card.source} · ${fmtTime(card.created_at)}`;
  conclList($("#concl-decided"), card.decided || []);
  conclList($("#concl-held"), card.held || []);
  conclList($("#concl-owners"),
    Object.entries(card.owners || {}).map(([k, v]) => `${k} — ${v}`));
  const approvalEl = $("#concl-approval");
  approvalEl.innerHTML = "";
  const span = document.createElement("span");
  span.className = needApproval ? "approval-yes" : "brief-empty";
  span.textContent = approvalText(card.approval_needed);
  approvalEl.appendChild(span);
}

function conclusionFeedCard(item) {
  const c = item.conclusion || {};
  const card = document.createElement("div");
  card.className = "conclusion-card";
  const title = document.createElement("div");
  title.className = "summary-title";
  title.textContent = `📌 결론 카드 · ${NAMES[item.source] || item.source} · ${fmtTime(item.created_at)}`;
  const body = document.createElement("div");
  body.className = "summary-body";
  body.textContent =
    `결정된 것: ${(c.decided || []).join(" / ") || "없음"}\n` +
    `보류된 것: ${(c.held || []).join(" / ") || "없음"}\n` +
    `담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}\n` +
    `대표님 승인 필요: ${approvalText(c.approval_needed)}`;
  card.append(title, body,
    replyButton(item, "결론 카드",
      (c.decided || []).join(" / ") || "결론 카드"));
  return card;
}

// ------------------------------------------------------------------ 안건

const AGENDA_STATUS = { waiting: "대기", active: "진행", done: "완료" };
const AGENDA_NEXT = { waiting: "active", active: "done", done: "waiting" };

// 안건 접기: 모바일은 기본 접힘(대화창 확보), 펼침/접힘 선택은 기기에 유지
function setAgendaCollapsed(collapsed) {
  $("#agenda-body").hidden = collapsed;
  $("#agenda-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#agenda-arrow").textContent = collapsed ? "▸" : "▾";
}
$("#agenda-toggle").addEventListener("click", () => {
  const collapsed = !$("#agenda-body").hidden;
  setAgendaCollapsed(collapsed);
  localStorage.setItem("ai-office-agenda-collapsed", collapsed ? "1" : "0");
});
const agendaPref = localStorage.getItem("ai-office-agenda-collapsed");
if (agendaPref === "1" ||
    (agendaPref === null &&
     window.matchMedia("(max-width: 640px)").matches)) {
  setAgendaCollapsed(true);
}

function renderAgendas(agendas) {
  lastAgendas = agendas;
  if (selectedAgendaId &&
      !agendas.some((a) => a.id === selectedAgendaId && a.status !== "done")) {
    selectedAgendaId = null;
  }
  $("#agenda-count").textContent = agendas.length ? `${agendas.length}건` : "";
  const list = $("#agenda-list");
  list.innerHTML = "";
  if (!agendas.length) {
    const li = document.createElement("li");
    li.className = "agenda-empty";
    li.textContent = "등록된 안건이 없습니다. 아래에서 추가하세요.";
    list.appendChild(li);
  }
  for (const agenda of agendas) {
    const li = document.createElement("li");
    li.className = "agenda-item" +
      (agenda.id === selectedAgendaId ? " selected" : "");
    const badge = document.createElement("span");
    badge.className = `agenda-status ${agenda.status}`;
    badge.textContent = AGENDA_STATUS[agenda.status] || agenda.status;
    const title = document.createElement("span");
    title.className = "agenda-title";
    title.textContent = agenda.title;
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "tool agenda-pick";
    pick.textContent = agenda.id === selectedAgendaId
      ? "선택됨 ✓" : "이 안건으로 회의";
    pick.disabled = agenda.status === "done";
    pick.addEventListener("click", () => {
      selectedAgendaId = agenda.id === selectedAgendaId ? null : agenda.id;
      renderAgendas(lastAgendas);
      if (selectedAgendaId) $("#input").focus();
    });
    const cycle = document.createElement("button");
    cycle.type = "button";
    cycle.className = "tool agenda-cycle";
    cycle.textContent = `${AGENDA_STATUS[AGENDA_NEXT[agenda.status]]}으로`;
    cycle.addEventListener("click", async () => {
      try {
        const data = await api("/api/chat/agenda/status", {
          method: "POST",
          body: JSON.stringify({ id: agenda.id,
                                 status: AGENDA_NEXT[agenda.status] }),
        });
        renderAgendas(data.agendas || []);
      } catch (err) { setStatus(err.message); }
    });
    li.append(badge, title, pick, cycle);
    list.appendChild(li);
  }
  const selected = agendas.find((a) => a.id === selectedAgendaId);
  const label = $("#agenda-selected");
  label.hidden = !selected;
  label.textContent = selected ? `선택한 안건: ${selected.title}` : "";
}

$("#agenda-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#agenda-input");
  const title = input.value.trim();
  if (!title) return;
  try {
    const data = await api("/api/chat/agenda", {
      method: "POST", body: JSON.stringify({ title }),
    });
    input.value = "";
    renderAgendas(data.agendas || []);
    setStatus("안건을 추가했어요.");
  } catch (err) { setStatus(err.message); }
});

// ------------------------------------------------------------------ 부서·업무 진행 대시보드

// 상단 네비바의 부서명을 누르면 그 부서의 업무 진행 대시보드가 열리고,
// '💬 대화실' 또는 '대시보드 닫기'를 누르면 바로 대화실로 돌아온다.
const DEPT_MENTION = {
  pickle: "윙", muse: "똑똑이", click: "플랜비", butjjang: "똑순이",
  bird: "버드", gemini: "제미나이", gpt: "지피티", codex: "코덱스",
  rok: "록비서", claude: "클로드",
};
const TASK_STATUSES = ["대기", "진행중", "완료"];
const STATUS_CLASS = { "대기": "waiting", "진행중": "doing", "완료": "done" };
const PRIORITY_CLASS = { "높음": "high", "보통": "mid", "낮음": "low" };

function mkEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function deptById(id) {
  return (deptData?.departments || []).find((d) => d.id === id) || null;
}

function applyDeptData(data) {
  if (!data || !Array.isArray(data.departments)) return false;
  const next = {
    departments: data.departments,
    summary: data.summary || {},
    upcoming: data.upcoming || [],
  };
  const changed = JSON.stringify(next) !== JSON.stringify(deptData);
  deptData = next;
  return changed;
}

async function loadDepartments(silent = false) {
  if (!sessionToken) return;
  try {
    const changed = applyDeptData(await api("/api/departments"));
    renderDeptNav();
    if (activeDeptId && changed && !deptAddOpen) {
      if (!deptById(activeDeptId) && deptData.departments.length) {
        activeDeptId = deptData.departments[0].id;
      }
      renderDepartmentView();
    }
  } catch (err) {
    if (err.message === "세션 만료") return;
    if (!silent) setStatus("부서 현황을 불러오지 못했어요: " + err.message);
  }
}

function renderDeptNav() {
  $$("#dept-nav [data-dept-pct]").forEach((el) => {
    const dept = deptById(el.dataset.deptPct);
    el.textContent = dept ? `${dept.progress}%` : "";
  });
  $$("#dept-nav .dept-tab[data-dept]").forEach((tab) => {
    const dept = deptById(tab.dataset.dept);
    if (!dept) return;
    const c = dept.counts || {};
    tab.title = `${dept.name} · 진행중 ${c["진행중"] ?? 0} · 대기 ${c["대기"] ?? 0} · 완료 ${c["완료"] ?? 0}`;
  });
}

function resetDeptView() {
  activeDeptId = null;
  deptData = null;
  deptAddOpen = false;
  $("#room")?.classList.remove("dept-view");
  const dash = $("#dept-dashboard");
  if (dash) dash.hidden = true;
  const ws = $("#workspace");
  if (ws) ws.hidden = false;
  $$("#dept-nav .dept-tab").forEach((tab) => {
    const active = tab.dataset.view === "chat";
    tab.classList.toggle("active", active);
    if (tab.dataset.dept) tab.setAttribute("aria-pressed", "false");
    else if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
}

function setDeptView(deptId) {
  const inDept = !!deptId;
  activeDeptId = inDept ? deptId : null;
  deptAddOpen = false;
  $("#room").classList.toggle("dept-view", inDept);
  $("#workspace").hidden = inDept;
  $("#dept-dashboard").hidden = !inDept;
  $$("#dept-nav .dept-tab").forEach((tab) => {
    const active = inDept
      ? tab.dataset.dept === activeDeptId
      : tab.dataset.view === "chat";
    tab.classList.toggle("active", active);
    if (tab.dataset.dept) tab.setAttribute("aria-pressed", String(active));
    else if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (inDept) {
    renderDepartmentView();
    loadDepartments();
    const dash = $("#dept-dashboard");
    if (dash) dash.scrollTop = 0;
  } else {
    refreshFeed();
    const input = $("#input");
    if (input) input.focus();
  }
}

function agentChip(agent, roleLabel) {
  const chip = mkEl("span", `dept-agent ${agent}`);
  chip.appendChild(mkEl("span", "avatar", AVATARS[agent] || (NAMES[agent] || agent).slice(0, 1)));
  chip.appendChild(mkEl("span", "dept-agent-name", NAMES[agent] || agent));
  if (roleLabel) chip.appendChild(mkEl("small", "dept-agent-role", roleLabel));
  return chip;
}

function progressBar(pct, extraClass = "") {
  const value = Math.max(0, Math.min(100, Number(pct) || 0));
  const bar = mkEl("div", `dept-progress ${extraClass}`.trim());
  const fill = mkEl("div", "dept-progress-fill");
  fill.style.width = `${value}%`;
  bar.appendChild(fill);
  return bar;
}

function deptKpiRow(summary) {
  const row = mkEl("div", "kpi-row");
  const cards = [
    { label: "전체 업무", value: summary.total ?? 0, unit: "건", sub: `부서 ${summary.departments ?? 0}곳`, tone: "ink" },
    { label: "진행중", value: summary.in_progress ?? 0, unit: "건", sub: "지금 굴러가는 업무", tone: "doing" },
    { label: "대기", value: summary.waiting ?? 0, unit: "건", sub: "다음 차례", tone: "waiting" },
    { label: "완료", value: summary.done ?? 0, unit: "건", sub: "끝난 업무", tone: "done" },
  ];
  for (const item of cards) {
    const card = mkEl("div", `kpi-card tone-${item.tone}`);
    card.appendChild(mkEl("span", "kpi-label", item.label));
    const value = mkEl("strong", "kpi-value", String(item.value));
    value.appendChild(mkEl("small", "", item.unit));
    card.appendChild(value);
    card.appendChild(mkEl("span", "kpi-sub", item.sub));
    row.appendChild(card);
  }
  const pct = Math.max(0, Math.min(100, Number(summary.progress) || 0));
  const progCard = mkEl("div", "kpi-card tone-progress");
  progCard.appendChild(mkEl("span", "kpi-label", "전체 진행률"));
  progCard.appendChild(mkEl("strong", "kpi-value", `${pct}%`));
  progCard.appendChild(progressBar(pct, "kpi-progress"));
  row.appendChild(progCard);
  return row;
}

function deptSummaryCards(depts, selectedId) {
  const grid = mkEl("div", "dept-cards");
  for (const dept of depts) {
    const btn = mkEl("button", `dept-card ${dept.id}${dept.id === selectedId ? " active" : ""}`);
    btn.type = "button";
    btn.style.setProperty("--dc", dept.color || "#4F46E5");
    btn.setAttribute("aria-pressed", String(dept.id === selectedId));
    btn.addEventListener("click", () => { if (dept.id !== activeDeptId) setDeptView(dept.id); });
    const head = mkEl("div", "dept-card-head");
    head.appendChild(mkEl("span", "dept-card-name", `${dept.icon || "📌"} ${dept.name}`));
    head.appendChild(mkEl("strong", "dept-card-pct", `${dept.progress ?? 0}%`));
    const c = dept.counts || {};
    const meta = mkEl("div", "dept-card-meta");
    meta.appendChild(mkEl("span", "cnt doing", `진행중 ${c["진행중"] ?? 0}`));
    meta.appendChild(mkEl("span", "cnt waiting", `대기 ${c["대기"] ?? 0}`));
    meta.appendChild(mkEl("span", "cnt done", `완료 ${c["완료"] ?? 0}`));
    const lead = mkEl("div", "dept-card-lead");
    lead.appendChild(agentChip(dept.lead, ""));
    if ((dept.support || []).length) {
      lead.appendChild(mkEl("span", "dept-card-support", `+ ${dept.support.map((a) => NAMES[a] || a).join(" · ")}`));
    }
    btn.append(head, progressBar(dept.progress), meta, lead);
    grid.appendChild(btn);
  }
  return grid;
}

function deptTaskRow(dept, task) {
  const status = TASK_STATUSES.includes(task.status) ? task.status : "대기";
  const row = mkEl("div", `dept-task st-${STATUS_CLASS[status]}`);
  const top = mkEl("div", "dept-task-top");
  top.appendChild(mkEl("span", `task-status ${STATUS_CLASS[status]}`, status));
  const info = mkEl("div", "dept-task-info");
  info.appendChild(mkEl("strong", "dept-task-title", task.title || "(제목 없음)"));
  const meta = mkEl("div", "dept-task-meta");
  const priority = task.priority || "보통";
  meta.appendChild(mkEl("span", `task-priority ${PRIORITY_CLASS[priority] || "mid"}`, `우선순위 ${priority}`));
  if (task.owner) meta.appendChild(agentChip(task.owner, ""));
  if (task.note) meta.appendChild(mkEl("span", "task-note", task.note));
  info.appendChild(meta);
  const pct = Math.max(0, Math.min(100, Number(task.progress) || 0));
  top.append(info, mkEl("strong", "dept-task-pct", `${pct}%`));
  const bottom = mkEl("div", "dept-task-bottom");
  bottom.appendChild(mkEl("span", "dept-task-time", `최근 기록 ${fmtTime(task.updated_at)}`));
  const actions = mkEl("div", "dept-task-actions");
  for (const s of TASK_STATUSES) {
    const btn = mkEl("button", "task-move" + (s === status ? " on" : ""), s);
    btn.type = "button";
    btn.disabled = s === status;
    btn.title = `'${task.title}' 상태를 '${s}'(으)로 변경`;
    btn.addEventListener("click", () => changeTaskStatus(dept.id, task.id, s));
    actions.appendChild(btn);
  }
  bottom.appendChild(actions);
  row.append(top, progressBar(pct, "dept-task-bar"), bottom);
  return row;
}

function deptAddForm(dept) {
  const form = mkEl("form", "dept-add-form");
  const title = mkEl("input", "dept-add-title");
  title.type = "text";
  title.maxLength = 200;
  title.required = true;
  title.placeholder = `새 업무 제목 (${dept.name})`;
  const opts = mkEl("div", "dept-add-opts");
  const priority = mkEl("select", "dept-add-priority");
  for (const p of ["보통", "높음", "낮음"]) {
    const opt = mkEl("option", "", p);
    opt.value = p;
    priority.appendChild(opt);
  }
  const owner = mkEl("select", "dept-add-owner");
  const owners = [dept.lead, ...(dept.support || [])].filter(Boolean);
  for (const a of owners) {
    const opt = mkEl("option", "", NAMES[a] || a);
    opt.value = a;
    owner.appendChild(opt);
  }
  const status = mkEl("select", "dept-add-status");
  for (const s of ["대기", "진행중"]) {
    const opt = mkEl("option", "", s);
    opt.value = s;
    status.appendChild(opt);
  }
  const submit = mkEl("button", "dept-add-submit", "추가");
  submit.type = "submit";
  const cancel = mkEl("button", "tool dept-add-cancel", "취소");
  cancel.type = "button";
  cancel.addEventListener("click", () => { deptAddOpen = false; renderDepartmentView(); });
  opts.append(priority, owner, status, submit, cancel);
  form.append(title, opts);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = title.value.trim();
    if (!text) { title.focus(); return; }
    submit.disabled = true;
    try {
      const data = await api("/api/departments/task", {
        method: "POST",
        body: JSON.stringify({
          department_id: dept.id, title: text,
          priority: priority.value, owner: owner.value, status: status.value,
        }),
      });
      deptAddOpen = false;
      applyDeptData(data);
      renderDeptNav();
      renderDepartmentView();
      setStatus(`'${dept.name}'에 새 업무를 추가했어요.`);
    } catch (err) {
      submit.disabled = false;
      setStatus(err.message);
    }
  });
  requestAnimationFrame(() => title.focus());
  return form;
}

function deptPanel(dept) {
  const panel = mkEl("section", `dept-panel ${dept.id}`);
  panel.style.setProperty("--dc", dept.color || "#4F46E5");

  const head = mkEl("div", "dept-panel-head");
  const titleWrap = mkEl("div", "dept-panel-title");
  titleWrap.appendChild(mkEl("span", "dept-panel-icon", dept.icon || "📌"));
  const titleText = mkEl("div", "dept-panel-titletext");
  titleText.appendChild(mkEl("h2", "", dept.name));
  titleText.appendChild(mkEl("p", "dept-mission", dept.mission || ""));
  titleWrap.appendChild(titleText);
  const actions = mkEl("div", "dept-actions");
  const goBtn = mkEl("button", "dept-go", "💬 이 부서에 바로 지시하기");
  goBtn.type = "button";
  goBtn.addEventListener("click", () => instructDepartment(dept));
  const closeBtn = mkEl("button", "tool dept-close", "✕ 대시보드 닫기");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => setDeptView(null));
  actions.append(goBtn, closeBtn);
  head.append(titleWrap, actions);

  const people = mkEl("div", "dept-people");
  people.appendChild(mkEl("span", "dept-people-label", "주담당"));
  people.appendChild(agentChip(dept.lead, ""));
  for (const a of dept.support || []) {
    people.appendChild(mkEl("span", "dept-people-label support", "지원"));
    people.appendChild(agentChip(a, ""));
  }

  const pct = Math.max(0, Math.min(100, Number(dept.progress) || 0));
  const prog = mkEl("div", "dept-panel-progress");
  prog.appendChild(mkEl("span", "dept-progress-label", "부서 진행률"));
  prog.appendChild(progressBar(pct, "dept-progress-lg"));
  prog.appendChild(mkEl("strong", "dept-progress-pct", `${pct}%`));

  const c = dept.counts || {};
  const tasksHead = mkEl("div", "dept-tasks-head");
  tasksHead.appendChild(mkEl("span", "dept-tasks-title",
    `업무 ${(dept.tasks || []).length}개 · 진행중 ${c["진행중"] ?? 0} · 대기 ${c["대기"] ?? 0} · 완료 ${c["완료"] ?? 0}`));
  const addBtn = mkEl("button", "tool dept-add-toggle" + (deptAddOpen ? " on" : ""),
    deptAddOpen ? "닫기" : "+ 새 업무 추가");
  addBtn.type = "button";
  addBtn.addEventListener("click", () => { deptAddOpen = !deptAddOpen; renderDepartmentView(); });
  tasksHead.appendChild(addBtn);

  panel.append(head, people, prog, tasksHead);
  if (deptAddOpen) panel.appendChild(deptAddForm(dept));
  const list = mkEl("div", "dept-task-list");
  const tasks = dept.tasks || [];
  if (!tasks.length) {
    list.appendChild(mkEl("p", "dept-empty", "등록된 업무가 없습니다. '+ 새 업무 추가'로 첫 업무를 넣어보세요."));
  }
  for (const task of tasks) list.appendChild(deptTaskRow(dept, task));
  panel.appendChild(list);
  panel.appendChild(mkEl("div", "dept-panel-foot", `최근 갱신 ${fmtTime(dept.updated_at)}`));
  return panel;
}

function deptUpcoming(upcoming) {
  const wrap = mkEl("div", "dept-upcoming");
  wrap.appendChild(mkEl("span", "dept-upcoming-label", "추후 합류 예정"));
  for (const m of upcoming) {
    const chip = mkEl("span", `dept-upcoming-chip ${m.id}`);
    if (m.note) chip.title = m.note;
    chip.appendChild(mkEl("span", "avatar", AVATARS[m.id] || (m.name || m.id).slice(0, 1)));
    chip.appendChild(mkEl("strong", "", m.name || NAMES[m.id] || m.id));
    if (m.note) chip.appendChild(mkEl("span", "upcoming-note", m.note));
    chip.appendChild(mkEl("small", "upcoming-badge", m.badge || "추후 합류 예정"));
    wrap.appendChild(chip);
  }
  return wrap;
}

function renderDepartmentView() {
  const body = $("#dept-dash-body");
  if (!body) return;
  body.innerHTML = "";
  if (!deptData) {
    body.appendChild(mkEl("p", "dept-loading", "부서 현황을 불러오는 중…"));
    return;
  }
  const depts = deptData.departments || [];
  let dept = deptById(activeDeptId);
  if (!dept) {
    dept = depts[0] || null;
    if (dept) activeDeptId = dept.id;
  }
  if (!dept) {
    body.appendChild(mkEl("p", "dept-loading", "등록된 부서가 없습니다."));
    return;
  }
  body.style.setProperty("--dc", dept.color || "#4F46E5");
  body.dataset.dept = dept.id;
  body.appendChild(deptKpiRow(deptData.summary || {}));
  body.appendChild(deptSummaryCards(depts, dept.id));
  body.appendChild(deptPanel(dept));
  if ((deptData.upcoming || []).length) body.appendChild(deptUpcoming(deptData.upcoming));
}

async function changeTaskStatus(deptId, taskId, status) {
  try {
    const data = await api("/api/departments/task/status", {
      method: "POST",
      body: JSON.stringify({ department_id: deptId, task_id: taskId, status }),
    });
    applyDeptData(data);
    renderDeptNav();
    if (activeDeptId) renderDepartmentView();
    setStatus(`업무 상태를 '${status}'(으)로 바꿨어요.`);
  } catch (err) { setStatus(err.message); }
}

function instructDepartment(dept) {
  const mention = DEPT_MENTION[dept.lead] || NAMES[dept.lead] || dept.lead;
  setDeptView(null);
  const input = $("#input");
  const tag = `@${mention} `;
  if (!input.value.trim()) input.value = tag;
  else if (!input.value.startsWith(tag)) input.value = tag + input.value;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  setStatus(`${dept.name} 주담당 ${NAMES[dept.lead] || dept.lead}에게 지시할 준비를 했어요. 내용을 입력하고 보내기를 누르세요.`);
}

$$("#dept-nav .dept-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    if (tab.dataset.view === "chat") setDeptView(null);
    else if (tab.dataset.dept) setDeptView(tab.dataset.dept);
  });
});

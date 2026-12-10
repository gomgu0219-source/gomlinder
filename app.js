import { firebaseConfig } from "./firebase-config.js";
import { t, getLang, setLang, applyStatic } from "./i18n.js";

const SLOT_COUNT = 4; // 아침·낮·저녁·새벽

// 꾸미기 (기본 팔레트: 곰구 코코아)
const THEME_BG = { dark: "#19212d", light: "#f3f7fc" };
const DEFAULT_THEME = { mode: "light", accent: "#3a6fb8", bg: THEME_BG.light, bgImage: "" };
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const IMAGE_RE = /^https:\/\/[^\s"'()\\<>]+$/;
const UPLOAD_RE = /^upload:[a-z0-9]{4,16}$/;

const $ = (id) => document.getElementById(id);

const state = {
  store: null,
  uid: null,
  isGoogle: false,
  eventId: null,         // 실제 일정 문서 ID
  linkId: null,          // 주소(?e=)에 들어간 ID (비밀번호 일정이면 입구 ID)
  event: null,
  mine: new Set(),       // 내가 불가능으로 체크한 칸 ("일-칸번호")
  myNotes: {},           // 내 칸 메모 { "일-칸번호": "메모" }
  noteMode: false,       // 칸 메모 모드
  responses: [],         // [{uid, name, slots, memo}]
  dirty: false,
  rooms: null,           // 첫 화면의 내 일정 목록
  monthIdx: 0,           // 보고 있는 달 (여러 달 일정)
};

/* ---------- 공통 ---------- */

function showMessage(text) {
  const m = $("message");
  m.textContent = text;
  m.hidden = !text;
  m.dataset.key = "";
}

function showMsgKey(key) {
  showMessage(t(key));
  $("message").dataset.key = key;
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/* ---------- 기간(여러 달) ---------- */

const MAX_MONTHS = 6;
const pad2 = (n) => String(n).padStart(2, "0");
const ymStr = (y, m) => `${y}-${pad2(m)}`;
const KEY_RE = /^(\d{4})-(\d{2})-(\d{1,2})-([0-3])$/; // 칸 키: "연-월-일-시간대"

// 일정 기간: start(없으면 처음 만든 달)부터 count개월
function eventMonths(ev = state.event) {
  let y = ev.year, m = ev.month;
  if (typeof ev.start === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(ev.start)) {
    y = Number(ev.start.slice(0, 4));
    m = Number(ev.start.slice(5));
  }
  const n = Number.isInteger(ev.count) && ev.count >= 1 && ev.count <= MAX_MONTHS ? ev.count : 1;
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(y, m - 1 + i, 1);
    out.push({ y: d.getFullYear(), m: d.getMonth() + 1, ym: ymStr(d.getFullYear(), d.getMonth() + 1) });
  }
  return out;
}

// 예전 형식("일-시간대")은 처음 만든 달의 칸으로 읽음
function normKey(k) {
  if (typeof k !== "string") return null;
  if (KEY_RE.test(k)) return k;
  if (/^\d{1,2}-[0-3]$/.test(k)) return `${ymStr(state.event.year, state.event.month)}-${k}`;
  return null;
}

function normSlots(arr) {
  return new Set((Array.isArray(arr) ? arr : []).map(normKey).filter(Boolean));
}

// 기간 안에 있는 칸 키인지
function inRange(key, months = eventMonths()) {
  const mt = KEY_RE.exec(key);
  if (!mt) return false;
  const mo = months.find((x) => x.ym === `${mt[1]}-${mt[2]}`);
  return !!mo && Number(mt[3]) >= 1 && Number(mt[3]) <= daysInMonth(mo.y, mo.m);
}

function rangeText(months = eventMonths()) {
  const a = months[0], b = months[months.length - 1];
  return months.length === 1 ? t("ym", a.y, a.m) : t("ymRange", t("ym", a.y, a.m), t("ym", b.y, b.m));
}

function randomId(n) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const buf = crypto.getRandomValues(new Uint8Array(n));
  return [...buf].map((b) => chars[b % chars.length]).join("");
}

/* ---------- 꾸미기 ---------- */

function sanitizeTheme(th) {
  const x = th || {};
  const mode = x.mode === "dark" ? "dark" : "light";
  return {
    mode,
    accent: COLOR_RE.test(x.accent || "") ? x.accent.toLowerCase() : DEFAULT_THEME.accent,
    bg: COLOR_RE.test(x.bg || "") ? x.bg.toLowerCase() : THEME_BG[mode],
    bgImage: typeof x.bgImage === "string" && x.bgImage.length <= 500 &&
      (IMAGE_RE.test(x.bgImage.trim()) || UPLOAD_RE.test(x.bgImage.trim())) ? x.bgImage.trim() : "",
  };
}

// 포인트 색 위 글자색: 밝으면 어두운 글자, 어두우면 밝은 글자
function onAccent(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? "#233246" : "#f7fbff";
}

const bgCache = new Map();
let appliedTheme = "";

async function backgroundUrl(marker) {
  if (bgCache.has(marker)) return bgCache.get(marker);
  try {
    const data = await state.store.getBackground(state.eventId);
    const ok = typeof data === "string" && data.startsWith("data:image/") ? data : "";
    bgCache.set(marker, ok);
    return ok;
  } catch {
    return "";
  }
}

async function applyTheme(th) {
  const key = JSON.stringify(th);
  if (key === appliedTheme) return;
  appliedTheme = key;
  const root = document.documentElement;
  root.dataset.mode = th.mode;
  root.style.setProperty("--accent", th.accent);
  root.style.setProperty("--on-accent", onAccent(th.accent));
  root.style.setProperty("--bg", th.bg);
  let url = th.bgImage;
  if (url.startsWith("upload:")) url = await backgroundUrl(url);
  if (key !== appliedTheme) return; // 그 사이 다른 꾸미기로 바뀜
  // https 주소(따옴표·괄호·공백 없음) 또는 올린 이미지(data:image)만 들어옴
  root.style.setProperty("--bg-image", url ? `url("${url}")` : "none");
  document.body.classList.toggle("has-image", !!url);
}

function fillThemeForm(th) {
  $("themeMode").value = th.mode;
  $("themeAccent").value = th.accent;
  $("themeBg").value = th.bg;
  const isUpload = th.bgImage.startsWith("upload:");
  $("themeImage").value = isUpload ? "" : th.bgImage;
  $("themeImage").dataset.upload = isUpload ? th.bgImage : "";
  $("themeImage").placeholder = isUpload ? t("theme.usingUpload") : t("theme.imagePh");
}

function readThemeForm() {
  const typed = $("themeImage").value.trim();
  const bgImage = typed || $("themeImage").dataset.upload || "";
  return sanitizeTheme({ mode: $("themeMode").value, accent: $("themeAccent").value, bg: $("themeBg").value, bgImage });
}

function previewTheme() { applyTheme(readThemeForm()); }

function bindThemePanel() {
  const panel = $("themePanel");
  $("themeToggle").addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) fillThemeForm(sanitizeTheme(state.event.theme));
  });
  $("themeClose").addEventListener("click", () => {
    panel.hidden = true;
    applyTheme(sanitizeTheme(state.event.theme));
  });
  $("themeMode").addEventListener("change", () => { $("themeBg").value = THEME_BG[$("themeMode").value]; previewTheme(); });
  $("themeAccent").addEventListener("input", previewTheme);
  $("themeBg").addEventListener("input", previewTheme);
  $("themeImage").addEventListener("change", previewTheme);
  $("themeReset").addEventListener("click", () => { fillThemeForm(DEFAULT_THEME); previewTheme(); });
  $("themeFile").addEventListener("change", uploadBackground);
  panel.addEventListener("submit", async (e) => {
    e.preventDefault();
    const theme = readThemeForm();
    const note = $("themeNote");
    if ($("themeImage").value.trim() && !theme.bgImage) {
      note.textContent = t("theme.badUrl");
      return;
    }
    try {
      await state.store.updateTheme(state.eventId, theme);
      state.event.theme = theme;
      panel.hidden = true;
      note.textContent = "";
    } catch (err) {
      console.error(err);
      note.textContent = t("theme.saveFail");
    }
  });
}

// 이미지 파일을 줄여서(최대 1600px, JPEG) 저장
async function uploadBackground() {
  const input = $("themeFile");
  const note = $("themeNote");
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  if (!/^image\//.test(file.type)) { note.textContent = t("theme.onlyImage"); return; }
  try {
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    let data = "";
    for (const q of [0.82, 0.7, 0.55, 0.4]) {
      data = canvas.toDataURL("image/jpeg", q);
      if (data.length < 900000) break;
    }
    if (data.length >= 900000) { note.textContent = t("theme.tooBig"); return; }
    await state.store.saveBackground(state.eventId, data);
    const marker = "upload:" + randomId(8);
    bgCache.set(marker, data);
    $("themeImage").value = "";
    $("themeImage").dataset.upload = marker;
    $("themeImage").placeholder = t("theme.usingUpload");
    previewTheme();
    note.textContent = t("theme.uploaded");
  } catch (err) {
    console.error(err);
    note.textContent = t("theme.uploadFail");
  }
}

/* ---------- 내 일정 목록 ---------- */

async function initRoomsView() {
  $("roomsView").hidden = false;
  try {
    const data = await state.store.getMyAvail(state.uid);
    state.rooms = (data && data.rooms) || {};
  } catch (err) {
    console.error(err);
    state.rooms = {};
  }
  renderRooms();
}

function renderRooms() {
  if (!state.rooms) return;
  const list = $("roomList");
  list.textContent = "";
  const items = Object.entries(state.rooms)
    .filter(([id, r]) => /^[A-Za-z0-9]{1,40}$/.test(id) && r && typeof r === "object")
    .sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0))
    .slice(0, 100);
  if (!items.length) {
    list.appendChild(el("li", "empty", t("rooms.empty")));
    return;
  }
  for (const [id, r] of items) {
    const li = el("li");
    const a = el("a", "", typeof r.t === "string" ? r.t : id);
    a.href = `${location.pathname}?e=${encodeURIComponent(id)}`;
    if (Number.isInteger(r.y) && Number.isInteger(r.m)) a.appendChild(el("span", "ym", t("ym", r.y, r.m)));
    li.appendChild(a);
    if (r.o) li.appendChild(el("span", "tag", t("rooms.owner")));
    if (r.s) li.appendChild(el("span", "tag", t("rooms.saved")));
    const rm = el("button", "rm", "×");
    rm.type = "button";
    rm.title = t("rooms.remove");
    rm.setAttribute("aria-label", t("rooms.remove"));
    rm.addEventListener("click", async () => {
      rm.disabled = true;
      try {
        await state.store.removeRoom(state.uid, id);
        delete state.rooms[id];
        renderRooms();
      } catch (err) {
        console.error(err);
        rm.disabled = false;
      }
    });
    li.appendChild(rm);
    list.appendChild(li);
  }
}

function roomInfo(extra) {
  const ev = state.event;
  const first = eventMonths()[0];
  const info = { t: ev.title, y: first.y, m: first.m, at: Date.now(), o: ev.ownerUid === state.uid, ...extra };
  if (state.eventId !== state.linkId) info.k = state.eventId; // 비밀번호 일정의 실제 위치 (본인만 읽을 수 있는 보관함)
  return info;
}

// 다녀온 일정을 내 목록에 기록
function recordVisit(extra) {
  const ev = state.event;
  state.store.recordRoom(state.uid, state.linkId, roomInfo(extra)).catch((err) => console.error(err));
}

/* ---------- 일정 만들기 ---------- */

function initCreateView() {
  applyTheme(DEFAULT_THEME);
  const now = new Date();
  $("cYear").value = now.getFullYear();
  $("cMonth").value = now.getMonth() + 1;
  $("createView").hidden = false;

  $("createForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("cTitle").value.trim();
    const year = Number($("cYear").value);
    const month = Number($("cMonth").value);
    const password = $("cPw").value;

    if (!title || title.length > 60) return showMsgKey("val.title");
    if (password && password.length < 4) return showMsgKey("create.pwShort");
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return showMsgKey("val.year");
    if (!Number.isInteger(month) || month < 1 || month > 12) return showMsgKey("val.month");

    showMessage("");
    $("createBtn").disabled = true;
    try {
      let id;
      if (password) {
        const r = await state.store.createGatedEvent({ title, year, month, ownerUid: state.uid, password });
        rememberKey(r.linkId, r.eventId);
        id = r.linkId;
      } else {
        id = await state.store.createEvent({ title, year, month, ownerUid: state.uid });
      }
      location.href = `${location.pathname}?e=${encodeURIComponent(id)}`;
    } catch (err) {
      console.error(err);
      showMsgKey("create.fail");
      $("createBtn").disabled = false;
    }
  });
}

/* ---------- 일정 화면 ---------- */

// 비밀번호 일정: 이 브라우저에서 한 번 통과하면 기억 (실제 일정 ID 보관)
const KEYS = "gomlinder-keys";
function rememberKey(linkId, eventId) {
  try {
    const m = JSON.parse(localStorage.getItem(KEYS) || "{}");
    m[linkId] = eventId;
    localStorage.setItem(KEYS, JSON.stringify(m));
  } catch { /* 저장소를 못 쓰는 환경 */ }
}
function forgetKey(linkId) {
  try {
    const m = JSON.parse(localStorage.getItem(KEYS) || "{}");
    delete m[linkId];
    localStorage.setItem(KEYS, JSON.stringify(m));
  } catch { /* 무시 */ }
}
async function knownKey(linkId) {
  try {
    const m = JSON.parse(localStorage.getItem(KEYS) || "{}");
    if (typeof m[linkId] === "string") return m[linkId];
  } catch { /* 무시 */ }
  try {
    const data = await state.store.getMyAvail(state.uid);
    const k = data && data.rooms && data.rooms[linkId] && data.rooms[linkId].k;
    if (typeof k === "string" && /^[0-9a-f]{40}$/.test(k)) return k;
  } catch { /* 무시 */ }
  return null;
}

// 비밀번호를 받아 실제 일정을 찾음
function askPassword(linkId, gate) {
  return new Promise((resolve) => {
    applyTheme(DEFAULT_THEME);
    $("gateView").hidden = false;
    $("gatePw").focus();
    $("gateForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pw = $("gatePw").value;
      if (!pw) return;
      $("gateBtn").disabled = true;
      try {
        const id = await state.store.deriveEventId(linkId, gate.salt, pw);
        const ev = await state.store.getEvent(id);
        if (ev) {
          $("gateView").hidden = true;
          resolve({ id, ev });
        } else {
          $("gateMsg").textContent = t("gate.wrong");
        }
      } catch (err) {
        console.error(err);
        $("gateMsg").textContent = t("gate.wrong");
      } finally {
        $("gateBtn").disabled = false;
      }
    });
  });
}

async function initEventView() {
  let ev;
  try {
    ev = await state.store.getEvent(state.linkId);
    if (ev) {
      state.eventId = state.linkId;
    } else {
      const gate = await state.store.getGate(state.linkId);
      if (gate && typeof gate.salt === "string") {
        let id = await knownKey(state.linkId);
        if (id) ev = await state.store.getEvent(id);
        if (!ev) {
          forgetKey(state.linkId);
          const r = await askPassword(state.linkId, gate);
          id = r.id;
          ev = r.ev;
        }
        state.eventId = id;
        rememberKey(state.linkId, id);
      }
    }
  } catch (err) {
    console.error(err);
    return showMsgKey("msg.eventFail");
  }
  if (!ev) {
    applyTheme(DEFAULT_THEME);
    showMsgKey("msg.noEvent");
    return;
  }
  state.event = ev;
  applyTheme(sanitizeTheme(ev.theme));

  document.title = `${ev.title} - 곰린더`;
  $("pageTitle").textContent = ev.title;
  $("pageSub").textContent = rangeText();
  $("shareUrl").value = location.href;
  $("eventView").hidden = false;
  $("themeToggle").hidden = ev.ownerUid !== state.uid;
  $("deleteBtn").hidden = ev.ownerUid !== state.uid;
  $("rangeToggle").hidden = ev.ownerUid !== state.uid;

  $("copyBtn").addEventListener("click", copyLink);
  $("deleteBtn").addEventListener("click", deleteEvent);
  $("saveBtn").addEventListener("click", save);
  $("nameInput").addEventListener("input", () => setDirty(true));
  $("memoInput").addEventListener("input", () => setDirty(true));
  $("googleBtn").addEventListener("click", googleLogin);
  $("logoutBtn").addEventListener("click", logout);
  $("loadBtn").addEventListener("click", loadMine);
  bindThemePanel();
  bindRangePanel();
  bindSheetInput();
  bindNotes();
  renderAuth();
  render();
  recordVisit({});

  // 꾸미기가 바뀌면 바로 반영 (꾸미기 창을 연 동안은 미리보기 유지)
  state.store.watchEvent(state.eventId, (data) => {
    if (!data) return;
    state.event.theme = data.theme;
    if ($("themePanel").hidden) applyTheme(sanitizeTheme(data.theme));
    // 기간이 바뀌면 표 다시 그림
    if (data.start !== state.event.start || data.count !== state.event.count) {
      state.event.start = data.start;
      state.event.count = data.count;
      $("pageSub").textContent = rangeText();
      render();
    }
  });

  let first = true;
  state.store.watchResponses(
    state.eventId,
    (list) => {
      state.responses = list;
      if (first) {
        first = false;
        const me = list.find((r) => r.uid === state.uid);
        if (me) {
          $("nameInput").value = me.name;
          $("memoInput").value = me.memo || "";
          state.mine = normSlots(me.slots);
          state.myNotes = cleanNotes(me.notes);
        }
      }
      render();
    },
    (err) => {
      console.error(err);
      showMsgKey("msg.respFail");
    }
  );
}

// 표에 그릴 사람 목록: 나(맨 위) + 다른 사람(이름순)
function peopleList() {
  const others = state.responses
    .filter((r) => r.uid !== state.uid)
    .map((r) => ({ uid: r.uid, name: r.name, memo: r.memo || "", slots: normSlots(r.slots), notes: cleanNotes(r.notes), isMe: false }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
  const me = {
    uid: state.uid,
    name: $("nameInput").value.trim() || t("me.fallback"),
    memo: $("memoInput").value.trim(),
    slots: state.mine,
    notes: state.myNotes,
    isMe: true,
  };
  const meCounts = state.mine.size > 0 || state.responses.some((r) => r.uid === state.uid);
  return { rows: [me, ...others], voters: meCounts ? [me, ...others] : others };
}

function render() {
  if (!state.event) return;
  const months = eventMonths();
  state.monthIdx = Math.min(Math.max(0, state.monthIdx || 0), months.length - 1);
  const { y: year, m: month, ym } = months[state.monthIdx];
  const days = daysInMonth(year, month);
  const { rows, voters } = peopleList();
  renderMonthTabs(months);

  // 날짜별 판정: 아무도 불가능 체크를 하지 않은(전원 가능한) 시간대
  const verdict = [];
  for (let d = 1; d <= days; d++) {
    if (!voters.length) { verdict[d] = { text: "", no: false }; continue; }
    const flags = t("slots").map((_, s) => voters.every((p) => !p.slots.has(`${ym}-${d}-${s}`)));
    const ok = t("slots").filter((_, s) => flags[s]);
    verdict[d] = ok.length ? { text: ok.join("\n"), no: false, slots: flags } : { text: t("verdict.none"), no: true };
  }
  const wdOf = (d) => new Date(year, month - 1, d).getDay();
  const dayCls = (d) => (wdOf(d) === 6 ? " sat" : wdOf(d) === 0 ? " sun" : "") + (verdict[d].no ? " no" : "");

  if ($("notePop").dataset.mode === "view") hideNotePop();
  const table = $("sheet");
  table.textContent = "";
  const thead = el("thead");

  // 머리 줄: 날짜 + 요일을 한 칸에
  const r1 = el("tr", "days");
  const h1 = el("th", "c-head", t("ym", year, month));
  h1.colSpan = 2;
  r1.appendChild(h1);
  for (let d = 1; d <= days; d++) {
    const th = el("th", "d" + dayCls(d));
    th.append(el("span", "dn", String(d)), el("span", "wd", t("weekdays")[wdOf(d)]));
    r1.appendChild(th);
  }

  // 판정 줄: 시간대마다 작은 칩 (전원 가능하면 채워짐)
  const r3 = el("tr", "verdict");
  const h3 = el("th", "c-head", t("table.verdict"));
  h3.colSpan = 2;
  r3.appendChild(h3);
  for (let d = 1; d <= days; d++) {
    const v = verdict[d];
    const td = el("td", "d" + (v.no ? " no" : ""));
    td.dataset.ok = v.text;
    if (v.no) {
      td.appendChild(el("span", "none", t("verdict.none")));
    } else if (v.slots) {
      td.title = v.text.replace(/\n/g, " · ");
      t("slotsShort").forEach((ch, s) => td.appendChild(el("span", "v" + (v.slots[s] ? " ok" : ""), ch)));
    }
    r3.appendChild(td);
  }

  thead.append(r1, r3);

  const tbody = el("tbody");
  for (const p of rows) {
    t("slots").forEach((slotName, s) => {
      const tr = el("tr", s === 0 ? "first" : "");
      if (s === 0) {
        const nameCell = el("th", "c-name" + (p.isMe ? " me" : ""));
        nameCell.append(el("span", "avatar", [...p.name][0] || "?"), el("span", "nm", p.name));
        nameCell.rowSpan = SLOT_COUNT;
        if (!p.isMe && state.event.ownerUid === state.uid) {
          const kick = el("button", "kick", t("owner.kick"));
          kick.type = "button";
          kick.addEventListener("click", () => kickPerson(p));
          nameCell.appendChild(kick);
        }
        tr.appendChild(nameCell);
      }
      tr.appendChild(el("th", "c-slot", slotName));
      for (let d = 1; d <= days; d++) {
        const key = `${ym}-${d}-${s}`;
        const wk = wdOf(d) === 6 ? " sat" : wdOf(d) === 0 ? " sun" : "";
        const td = el("td", "box" + (p.slots.has(key) ? " on" : "") + (p.isMe ? " edit" : "") + (verdict[d].no ? " no" : "") + wk);
        if (p.isMe) td.dataset.key = key;
        const note = p.notes[key];
        if (note) {
          td.classList.add("has-note");
          td.noteInfo = { name: p.name, text: note };
        }
        td.appendChild(el("span", "chk"));
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
  }
  table.append(thead, tbody);

  // 칸 메모 모음 (표 아래, 기간 전체를 날짜 → 시간대 → 이름 순)
  const notes = [];
  for (const p of rows) {
    for (const [key, text] of Object.entries(p.notes)) {
      if (!inRange(key, months)) continue;
      const [ny, nm, d, sl] = KEY_RE.exec(key).slice(1).map(Number);
      notes.push({ y: ny, m: nm, d, sl, name: p.name, text });
    }
  }
  notes.sort((a, b) => a.y - b.y || a.m - b.m || a.d - b.d || a.sl - b.sl || a.name.localeCompare(b.name, "ko"));
  const list = $("noteList");
  list.textContent = "";
  $("noteListCard").hidden = !notes.length;
  for (const n of notes) {
    const li = el("li");
    const wd = new Date(n.y, n.m - 1, n.d).getDay();
    const wk = wd === 6 ? " sat" : wd === 0 ? " sun" : "";
    li.append(
      el("span", "when" + wk, `${t("md", n.m, n.d, t("weekdays")[wd])} ${t("slots")[n.sl]}`),
      el("span", "who", n.name),
      el("span", "txt", n.text)
    );
    list.appendChild(li);
  }

  // 플레이어 메모
  const memo = $("memoTable");
  memo.textContent = "";
  const memoRows = rows.filter((p) => !p.isMe || voters.includes(p) || p.memo);
  if (!memoRows.length) {
    const tr = el("tr");
    const td = el("td", "empty", t("memo.empty"));
    td.colSpan = 2;
    tr.appendChild(td);
    memo.appendChild(tr);
  }
  for (const p of memoRows) {
    const tr = el("tr");
    tr.append(el("th", "", p.name), el("td", "", p.memo));
    memo.appendChild(tr);
  }
}

// 달 탭 (여러 달일 때) + 만든 사람에게 "달 추가"
function renderMonthTabs(months) {
  const box = $("monthTabs");
  box.textContent = "";
  const isOwner = state.event.ownerUid === state.uid;
  box.hidden = months.length === 1 && !isOwner;
  months.forEach((mo, i) => {
    const b = el("button", "tab" + (i === state.monthIdx ? " active" : ""), t("ym", mo.y, mo.m));
    b.type = "button";
    b.setAttribute("aria-pressed", String(i === state.monthIdx));
    b.addEventListener("click", () => { state.monthIdx = i; hideNotePop(); render(); });
    box.appendChild(b);
  });
  if (isOwner && months.length < MAX_MONTHS) {
    const add = el("button", "tab add", t("range.add"));
    add.type = "button";
    add.addEventListener("click", addMonth);
    box.appendChild(add);
  }
}

async function changeRange(start, count) {
  await state.store.updateRange(state.eventId, start, count);
  state.event.start = start;
  state.event.count = count;
  $("pageSub").textContent = rangeText();
}

async function addMonth(e) {
  const months = eventMonths();
  if (months.length >= MAX_MONTHS) return;
  e.currentTarget.disabled = true;
  try {
    await changeRange(months[0].ym, months.length + 1);
    state.monthIdx = months.length;
    render();
  } catch (err) {
    console.error(err);
    $("saveStatus").textContent = t("range.fail");
    render();
  }
}

function bindRangePanel() {
  const panel = $("rangePanel");
  $("rangeToggle").addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (panel.hidden) return;
    const months = eventMonths();
    $("rYear").value = months[0].y;
    $("rMonth").value = months[0].m;
    $("rCount").value = String(months.length);
    $("rangeNote").textContent = "";
  });
  $("rangeClose").addEventListener("click", () => { panel.hidden = true; });
  panel.addEventListener("submit", async (e) => {
    e.preventDefault();
    const y = Number($("rYear").value), m = Number($("rMonth").value), n = Number($("rCount").value);
    const note = $("rangeNote");
    if (!Number.isInteger(y) || y < 2000 || y > 2100) { note.textContent = t("val.year"); return; }
    if (!Number.isInteger(m) || m < 1 || m > 12) { note.textContent = t("val.month"); return; }
    if (!Number.isInteger(n) || n < 1 || n > MAX_MONTHS) return;
    try {
      await changeRange(ymStr(y, m), n);
      state.monthIdx = 0;
      panel.hidden = true;
      render();
    } catch (err) {
      console.error(err);
      note.textContent = t("range.fail");
    }
  });
}

/* ---------- 만든 사람 전용: 삭제·빼기 ---------- */

async function deleteEvent() {
  if (!confirm(t("owner.deleteConfirm"))) return;
  const btn = $("deleteBtn");
  btn.disabled = true;
  try {
    await state.store.deleteEventAll(state.eventId, state.event.gate || "");
    try { await state.store.removeRoom(state.uid, state.linkId); } catch { /* 목록에 없음 */ }
    forgetKey(state.linkId);
    location.href = location.pathname;
  } catch (err) {
    console.error(err);
    btn.disabled = false;
    $("saveStatus").textContent = t("owner.deleteFail");
  }
}

async function kickPerson(p) {
  if (!confirm(t("owner.kickConfirm", p.name))) return;
  try {
    await state.store.deleteResponse(state.eventId, p.uid);
  } catch (err) {
    console.error(err);
    $("saveStatus").textContent = t("owner.kickFail");
  }
}

/* ---------- 칸 메모 ---------- */

// 저장된 칸 메모 정리 (형식이 맞는 칸, 40자까지만)
function cleanNotes(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = normKey(k);
    if (key && typeof v === "string" && v.trim()) out[key] = v.trim().slice(0, 40);
  }
  return out;
}

function setNoteMode(on) {
  state.noteMode = on;
  const btn = $("noteModeBtn");
  btn.classList.toggle("active", on);
  btn.setAttribute("aria-pressed", String(on));
  $("noteModeHint").textContent = on ? t("note.modeOn") : t("note.modeOff");
  $("sheet").classList.toggle("note-mode", on);
  hideNotePop();
}

function hideNotePop() {
  $("notePop").hidden = true;
}

function placeNotePop(cell) {
  const pop = $("notePop");
  pop.hidden = false;
  const r = cell.getBoundingClientRect();
  const w = pop.offsetWidth;
  const left = Math.max(8, Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - w - 8));
  pop.style.left = `${left}px`;
  pop.style.top = `${r.bottom + window.scrollY + 4}px`;
}

// 다른 사람(또는 내) 칸 메모 보기
function showNote(cell) {
  const pop = $("notePop");
  pop.textContent = "";
  pop.dataset.mode = "view";
  pop.appendChild(el("strong", "", cell.noteInfo.name));
  pop.appendChild(el("p", "", cell.noteInfo.text));
  placeNotePop(cell);
}

// 내 칸 메모 쓰기
function editNote(cell) {
  const key = cell.dataset.key;
  const pop = $("notePop");
  pop.textContent = "";
  pop.dataset.mode = "edit";
  const input = el("input");
  input.type = "text";
  input.maxLength = 40;
  input.placeholder = t("note.ph");
  input.value = state.myNotes[key] || "";
  const row = el("div", "row");
  const ok = el("button", "primary", t("note.ok"));
  const del = el("button", "", t("note.del"));
  const close = el("button", "", t("note.close"));
  for (const b of [ok, del, close]) b.type = "button";
  const commit = (text) => {
    const v = text.trim().slice(0, 40);
    if (v) state.myNotes[key] = v; else delete state.myNotes[key];
    hideNotePop();
    setDirty(true);
  };
  ok.addEventListener("click", () => commit(input.value));
  del.addEventListener("click", () => commit(""));
  close.addEventListener("click", hideNotePop);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commit(input.value); }
    if (e.key === "Escape") hideNotePop();
  });
  row.append(ok, del, close);
  pop.append(input, row);
  placeNotePop(cell);
  input.focus();
}

function bindNotes() {
  $("noteModeBtn").addEventListener("click", () => setNoteMode(!state.noteMode));
  document.addEventListener("click", (e) => {
    const pop = $("notePop");
    if (pop.hidden || pop.contains(e.target) || (e.target.closest && e.target.closest("td.box"))) return;
    hideNotePop();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideNotePop(); });

  // 마우스를 올리면 칸 메모 보기 (칸 메모 모드와 상관없이, 버튼을 누른 채 드래그 중일 때는 제외)
  const table = $("sheet");
  table.addEventListener("pointerover", (e) => {
    if (e.pointerType !== "mouse" || e.buttons) return;
    const box = e.target.closest ? e.target.closest("td.box.has-note") : null;
    const pop = $("notePop");
    if (!box || !box.noteInfo || (!pop.hidden && pop.dataset.mode === "edit")) return;
    showNote(box);
  });
  table.addEventListener("pointerout", (e) => {
    if (e.pointerType !== "mouse") return;
    const box = e.target.closest ? e.target.closest("td.box.has-note") : null;
    if (!box || (e.relatedTarget && box.contains(e.relatedTarget))) return;
    if ($("notePop").dataset.mode === "view") hideNotePop();
  });
  setNoteMode(false);
}

/* 마우스: 누른 채 끌어서 칠하기 / 터치: 탭으로 한 칸씩 (스크롤 방해 안 함) */
function bindSheetInput() {
  const table = $("sheet");
  let painting = false;
  let paintOn = true;
  let lastDownType = "mouse";

  const editCell = (target) => (target && target.closest ? target.closest("td.box[data-key]") : null);

  const apply = (key) => {
    const has = state.mine.has(key);
    if (paintOn && !has) state.mine.add(key);
    else if (!paintOn && has) state.mine.delete(key);
    else return;
    setDirty(true);
  };

  table.addEventListener("pointerdown", (e) => {
    lastDownType = e.pointerType || "mouse";
    if (lastDownType === "touch" || state.noteMode) return;
    const cell = editCell(e.target);
    if (!cell || e.button !== 0) return;
    e.preventDefault();
    painting = true;
    lastX = e.clientX; lastY = e.clientY;
    paintOn = !state.mine.has(cell.dataset.key);
    apply(cell.dataset.key);
  });

  // 빠르게 드래그해도 지나간 칸이 빠지지 않도록 이전 위치와 현재 위치 사이를 촘촘히 확인
  let lastX = 0, lastY = 0;
  document.addEventListener("pointermove", (e) => {
    if (!painting) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    const steps = Math.min(200, Math.max(1, Math.ceil(Math.hypot(dx, dy) / 6)));
    for (let i = 1; i <= steps; i++) {
      const cell = editCell(document.elementFromPoint(lastX + (dx * i) / steps, lastY + (dy * i) / steps));
      if (cell) apply(cell.dataset.key);
    }
    lastX = e.clientX; lastY = e.clientY;
  });

  const stop = () => { painting = false; };
  document.addEventListener("pointerup", stop);
  document.addEventListener("pointercancel", stop);

  table.addEventListener("click", (e) => {
    const box = e.target.closest ? e.target.closest("td.box") : null;
    if (!box) return;
    // 칸 메모 모드: 내 칸은 메모 쓰기, 다른 사람 칸은 메모 보기
    if (state.noteMode) {
      if (box.dataset.key) editNote(box);
      else if (box.noteInfo) showNote(box);
      return;
    }
    // 다른 사람 칸: 메모가 있으면 보기
    if (!box.dataset.key) {
      if (box.noteInfo) showNote(box); else hideNotePop();
      return;
    }
    hideNotePop();
    if (lastDownType !== "touch") return; // 마우스는 pointerdown에서 처리됨
    paintOn = !state.mine.has(box.dataset.key);
    apply(box.dataset.key);
  });
}

function setDirty(v) {
  state.dirty = v;
  const s = $("saveStatus");
  s.classList.toggle("dirty", v);
  s.textContent = v ? t("save.dirty") : "";
  render();
}

async function save() {
  const name = $("nameInput").value.trim();
  const memo = $("memoInput").value.trim();
  if (!name) {
    $("saveStatus").textContent = t("save.needName");
    $("nameInput").focus();
    return;
  }
  if (name.length > 20) {
    $("saveStatus").textContent = t("save.nameLong");
    return;
  }
  if (memo.length > 100) {
    $("saveStatus").textContent = t("save.memoLong");
    return;
  }
  $("saveBtn").disabled = true;
  try {
    // 기간 안의 칸만 저장 (기간 밖으로 밀려난 칸은 정리)
    const months = eventMonths();
    const slots = [...state.mine].filter((k) => inRange(k, months)).sort();
    const notes = Object.fromEntries(Object.entries(cleanNotes(state.myNotes)).filter(([k]) => inRange(k, months)));
    await state.store.saveResponse(state.eventId, state.uid, name, slots, memo, notes);
    setDirty(false);
    $("saveStatus").textContent = t("save.ok");
    // 다른 일정에서 불러올 수 있게 내 보관함에도 저장
    try {
      const availPatch = {};
      for (const mo of months) availPatch[mo.ym] = slots.filter((k) => k.startsWith(mo.ym + "-")).map((k) => k.slice(8));
      await state.store.saveMyAvail(state.uid, availPatch, name, {
        [state.linkId]: roomInfo({ s: true }),
      });
    } catch (err) {
      console.error(err);
    }
  } catch (err) {
    console.error(err);
    $("saveStatus").textContent = t("save.fail");
  } finally {
    $("saveBtn").disabled = false;
  }
}

// 다른 일정에서 저장한 같은 달의 내 불가능 시간 불러오기
async function loadMine() {
  const status = $("saveStatus");
  const btn = $("loadBtn");
  btn.disabled = true;
  try {
    const data = await state.store.getMyAvail(state.uid);
    const avail = (data && data.avail) || {};
    const months = eventMonths();
    // 저장된 기록이 있는 달만 그 달 칸을 바꿈
    const found = months.filter((mo) => Array.isArray(avail[mo.ym]) && avail[mo.ym].length);
    if (!found.length) {
      status.textContent = t("load.none");
      return;
    }
    for (const mo of found) {
      for (const k of [...state.mine]) if (k.startsWith(mo.ym + "-")) state.mine.delete(k);
      for (const k of avail[mo.ym]) {
        const key = typeof k === "string" && /^\d{1,2}-[0-3]$/.test(k) ? `${mo.ym}-${k}` : null;
        if (key && inRange(key, months)) state.mine.add(key);
      }
    }
    if (!$("nameInput").value.trim() && typeof data.name === "string") $("nameInput").value = data.name.slice(0, 20);
    setDirty(true);
    status.textContent = t("load.ok");
  } catch (err) {
    console.error(err);
    status.textContent = t("load.fail");
  } finally {
    btn.disabled = false;
  }
}

/* ---------- 로그인 ---------- */

function renderAuth() {
  $("authText").textContent = state.isGoogle ? t("auth.google") : t("auth.anon");
  $("googleBtn").hidden = state.isGoogle;
  $("logoutBtn").hidden = !state.isGoogle;
}

async function googleLogin() {
  const btn = $("googleBtn");
  btn.disabled = true;
  try {
    const res = await state.store.signInGoogle();
    if (!res.needsSwitch) {
      // 지금 쓰던 계정에 Google이 연결됨 (uid 동일)
      state.isGoogle = res.isGoogle;
      renderAuth();
      return;
    }

    // 다른 기기에서 이미 쓴 Google 계정 → 그 계정으로 전환
    const hadSaved = state.responses.some((r) => r.uid === res.oldUid);
    const keepName = $("nameInput").value.trim();
    const keepMemo = $("memoInput").value.trim();
    const keepSlots = [...state.mine];
    const keepNotes = cleanNotes(state.myNotes);
    if (hadSaved) await state.store.deleteResponse(state.eventId, res.oldUid);
    let oldAvail = null;
    try { oldAvail = await state.store.getMyAvail(res.oldUid); } catch { oldAvail = null; }

    const user = await state.store.switchToCredential(res.cred);
    state.uid = user.uid;
    state.isGoogle = user.isGoogle;

    // 익명 때 보관한 가능 시간을 Google 계정 보관함으로 옮김 (Google 쪽에 없는 달만)
    if (oldAvail && (oldAvail.avail || oldAvail.rooms)) {
      try {
        const cur = await state.store.getMyAvail(state.uid);
        const curAvail = (cur && cur.avail) || {};
        const patch = {};
        for (const [k, v] of Object.entries(oldAvail.avail || {})) if (!(k in curAvail)) patch[k] = v;
        const curRooms = (cur && cur.rooms) || {};
        const roomPatch = {};
        for (const [k, v] of Object.entries(oldAvail.rooms || {})) if (!(k in curRooms)) roomPatch[k] = v;
        if (Object.keys(patch).length || Object.keys(roomPatch).length) {
          await state.store.saveMyAvail(state.uid, patch, (cur && cur.name) || oldAvail.name || keepName || "", roomPatch);
        }
      } catch (err) {
        console.error(err);
      }
    }
    $("themeToggle").hidden = state.event.ownerUid !== state.uid;
    $("deleteBtn").hidden = state.event.ownerUid !== state.uid;
    $("rangeToggle").hidden = state.event.ownerUid !== state.uid;

    const existing = state.responses.find((r) => r.uid === state.uid);
    if (existing) {
      // Google 계정에 이미 저장된 응답을 불러옴
      $("nameInput").value = existing.name;
      $("memoInput").value = existing.memo || "";
      state.mine = normSlots(existing.slots);
      state.myNotes = cleanNotes(existing.notes);
      setDirty(false);
    } else if (hadSaved && keepName) {
      // 익명으로 저장했던 응답을 Google 계정으로 옮김
      await state.store.saveResponse(state.eventId, state.uid, keepName, keepSlots.sort(), keepMemo, keepNotes);
      setDirty(false);
    }
    renderAuth();
    render();
  } catch (err) {
    console.error(err);
    if (err && (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request")) return;
    $("saveStatus").textContent = err && err.code === "auth/popup-blocked"
      ? t("auth.popupBlocked")
      : t("auth.fail");
  } finally {
    btn.disabled = false;
  }
}

async function logout() {
  if (state.dirty && !confirm(t("auth.logoutConfirm"))) return;
  try {
    await state.store.logOut();
  } catch (err) {
    console.error(err);
  }
  location.reload();
}

async function copyLink() {
  const input = $("shareUrl");
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    input.select();
    document.execCommand("copy");
  }
  $("copyBtn").textContent = t("share.copied");
  setTimeout(() => { $("copyBtn").textContent = t("share.copy"); }, 1500);
}

/* ---------- 시작 ---------- */

// 언어 바꾸기: 고정 문구·표·로그인 상태를 다시 그림
function bindLang() {
  const sel = $("langSelect");
  sel.value = getLang();
  applyStatic();
  sel.addEventListener("change", () => {
    setLang(sel.value);
    applyStatic();
    refreshTexts();
  });
}

function refreshTexts() {
  if (state.event) {
    $("pageSub").textContent = rangeText();
    renderAuth();
    $("noteModeHint").textContent = state.noteMode ? t("note.modeOn") : t("note.modeOff");
    setDirty(state.dirty); // 상태 문구 + 표 다시 그림
  }
  renderRooms();
  const m = $("message");
  if (!m.hidden && m.dataset.key) m.textContent = t(m.dataset.key);
}

// 곰구: 누르면 통통 튀기 (다시 누르면 처음부터)
function bindGomgu() {
  const g = $("gomgu");
  g.addEventListener("click", () => {
    g.classList.remove("boing");
    void g.offsetWidth;
    g.classList.add("boing");
  });
  g.addEventListener("animationend", () => g.classList.remove("boing"));
}

async function main() {
  bindGomgu();
  bindLang();
  if (!firebaseConfig.projectId || !firebaseConfig.apiKey) {
    applyTheme(DEFAULT_THEME);
    showMsgKey("msg.config");
    return;
  }
  try {
    state.store = await import("./store.js");
    const user = await state.store.signIn();
    state.uid = user.uid;
    state.isGoogle = user.isGoogle;
  } catch (err) {
    console.error(err);
    applyTheme(DEFAULT_THEME);
    showMsgKey("msg.connect");
    return;
  }

  const id = new URLSearchParams(location.search).get("e");
  if (id && /^[A-Za-z0-9]{1,40}$/.test(id)) {
    state.linkId = id;
    await initEventView();
  } else if (id) {
    applyTheme(DEFAULT_THEME);
    showMsgKey("msg.badLink");
  } else {
    initCreateView();
    initRoomsView();
  }
}

main();

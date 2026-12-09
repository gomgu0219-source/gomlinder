import { firebaseConfig } from "./firebase-config.js";

const SLOTS = ["아침", "낮", "저녁", "새벽"];
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

// 꾸미기 (곰구박스와 같은 기본 색)
const THEME_BG = { dark: "#24484f", light: "#fbe8da" };
const DEFAULT_THEME = { mode: "light", accent: "#64a2ad", bg: THEME_BG.light, bgImage: "" };
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const IMAGE_RE = /^https:\/\/[^\s"'()\\<>]+$/;
const UPLOAD_RE = /^upload:[a-z0-9]{4,16}$/;

const $ = (id) => document.getElementById(id);

const state = {
  store: null,
  uid: null,
  isGoogle: false,
  eventId: null,
  event: null,
  mine: new Set(),       // 내가 체크한 칸 ("일-칸번호")
  responses: [],         // [{uid, name, slots, memo}]
  dirty: false,
};

/* ---------- 공통 ---------- */

function showMessage(text) {
  const m = $("message");
  m.textContent = text;
  m.hidden = !text;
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

function randomId(n) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const buf = crypto.getRandomValues(new Uint8Array(n));
  return [...buf].map((b) => chars[b % chars.length]).join("");
}

/* ---------- 꾸미기 ---------- */

function sanitizeTheme(t) {
  const x = t || {};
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
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? "#234449" : "#fbe8da";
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

async function applyTheme(t) {
  const key = JSON.stringify(t);
  if (key === appliedTheme) return;
  appliedTheme = key;
  const root = document.documentElement;
  root.dataset.mode = t.mode;
  root.style.setProperty("--accent", t.accent);
  root.style.setProperty("--on-accent", onAccent(t.accent));
  root.style.setProperty("--bg", t.bg);
  let url = t.bgImage;
  if (url.startsWith("upload:")) url = await backgroundUrl(url);
  if (key !== appliedTheme) return; // 그 사이 다른 꾸미기로 바뀜
  // https 주소(따옴표·괄호·공백 없음) 또는 올린 이미지(data:image)만 들어옴
  root.style.setProperty("--bg-image", url ? `url("${url}")` : "none");
  document.body.classList.toggle("has-image", !!url);
}

function fillThemeForm(t) {
  $("themeMode").value = t.mode;
  $("themeAccent").value = t.accent;
  $("themeBg").value = t.bg;
  const isUpload = t.bgImage.startsWith("upload:");
  $("themeImage").value = isUpload ? "" : t.bgImage;
  $("themeImage").dataset.upload = isUpload ? t.bgImage : "";
  $("themeImage").placeholder = isUpload ? "(올린 이미지 사용 중 — 주소를 넣으면 바뀝니다)" : "https://… (비워 두면 없음)";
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
      note.textContent = "이미지 주소는 https로 시작하는 링크만 쓸 수 있습니다.";
      return;
    }
    try {
      await state.store.updateTheme(state.eventId, theme);
      state.event.theme = theme;
      panel.hidden = true;
      note.textContent = "";
    } catch (err) {
      console.error(err);
      note.textContent = "꾸미기를 저장하지 못했습니다.";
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
  if (!/^image\//.test(file.type)) { note.textContent = "이미지 파일만 올릴 수 있습니다."; return; }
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
    if (data.length >= 900000) { note.textContent = "이미지가 너무 큽니다. 더 작은 이미지를 골라 주세요."; return; }
    await state.store.saveBackground(state.eventId, data);
    const marker = "upload:" + randomId(8);
    bgCache.set(marker, data);
    $("themeImage").value = "";
    $("themeImage").dataset.upload = marker;
    $("themeImage").placeholder = "(올린 이미지 사용 중 — 주소를 넣으면 바뀝니다)";
    previewTheme();
    note.textContent = "이미지를 올렸습니다. 적용을 누르면 모두에게 보입니다.";
  } catch (err) {
    console.error(err);
    note.textContent = "이미지를 올리지 못했습니다.";
  }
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

    if (!title || title.length > 60) return showMessage("제목을 1~60자로 입력해 주세요.");
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return showMessage("연도를 2000~2100 사이로 입력해 주세요.");
    if (!Number.isInteger(month) || month < 1 || month > 12) return showMessage("월을 1~12 사이로 입력해 주세요.");

    showMessage("");
    $("createBtn").disabled = true;
    try {
      const id = await state.store.createEvent({ title, year, month, ownerUid: state.uid });
      location.href = `${location.pathname}?e=${encodeURIComponent(id)}`;
    } catch (err) {
      console.error(err);
      showMessage("일정을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.");
      $("createBtn").disabled = false;
    }
  });
}

/* ---------- 일정 화면 ---------- */

async function initEventView() {
  let ev;
  try {
    ev = await state.store.getEvent(state.eventId);
  } catch (err) {
    console.error(err);
    return showMessage("일정을 불러오지 못했습니다.");
  }
  if (!ev) {
    applyTheme(DEFAULT_THEME);
    showMessage("존재하지 않는 일정입니다.");
    return;
  }
  state.event = ev;
  applyTheme(sanitizeTheme(ev.theme));

  document.title = `${ev.title} - 곰린더`;
  $("pageTitle").textContent = ev.title;
  $("pageSub").textContent = `${ev.year}년 ${ev.month}월`;
  $("shareUrl").value = location.href;
  $("eventView").hidden = false;
  $("themeToggle").hidden = ev.ownerUid !== state.uid;

  $("copyBtn").addEventListener("click", copyLink);
  $("saveBtn").addEventListener("click", save);
  $("nameInput").addEventListener("input", () => setDirty(true));
  $("memoInput").addEventListener("input", () => setDirty(true));
  $("googleBtn").addEventListener("click", googleLogin);
  $("logoutBtn").addEventListener("click", logout);
  bindThemePanel();
  bindSheetInput();
  renderAuth();
  render();

  // 꾸미기가 바뀌면 바로 반영 (꾸미기 창을 연 동안은 미리보기 유지)
  state.store.watchEvent(state.eventId, (data) => {
    if (!data) return;
    state.event.theme = data.theme;
    if ($("themePanel").hidden) applyTheme(sanitizeTheme(data.theme));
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
          state.mine = new Set(me.slots);
        }
      }
      render();
    },
    (err) => {
      console.error(err);
      showMessage("응답을 불러오지 못했습니다.");
    }
  );
}

// 표에 그릴 사람 목록: 나(맨 위) + 다른 사람(이름순)
function peopleList() {
  const others = state.responses
    .filter((r) => r.uid !== state.uid)
    .map((r) => ({ uid: r.uid, name: r.name, memo: r.memo || "", slots: new Set(r.slots || []), isMe: false }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
  const me = {
    uid: state.uid,
    name: $("nameInput").value.trim() || "나",
    memo: $("memoInput").value.trim(),
    slots: state.mine,
    isMe: true,
  };
  const meCounts = state.mine.size > 0 || state.responses.some((r) => r.uid === state.uid);
  return { rows: [me, ...others], voters: meCounts ? [me, ...others] : others };
}

function render() {
  if (!state.event) return;
  const { year, month } = state.event;
  const days = daysInMonth(year, month);
  const { rows, voters } = peopleList();

  // 날짜별 판정: 전원이 가능한 시간대
  const verdict = [];
  for (let d = 1; d <= days; d++) {
    if (!voters.length) { verdict[d] = { text: "", no: false }; continue; }
    const ok = SLOTS.filter((_, s) => voters.every((p) => p.slots.has(`${d}-${s}`)));
    verdict[d] = ok.length ? { text: ok.join("\n"), no: false } : { text: "불가", no: true };
  }
  const wdOf = (d) => new Date(year, month - 1, d).getDay();
  const dayCls = (d) => (wdOf(d) === 6 ? " sat" : wdOf(d) === 0 ? " sun" : "") + (verdict[d].no ? " no" : "");

  const table = $("sheet");
  table.textContent = "";
  const thead = el("thead");

  const r1 = el("tr", "days");
  const h1 = el("th", "c-head", `${year}년 ${month}월`);
  h1.colSpan = 2;
  r1.appendChild(h1);
  for (let d = 1; d <= days; d++) r1.appendChild(el("th", "d" + dayCls(d), String(d)));

  const r2 = el("tr", "wd");
  const h2 = el("th", "c-head", "요일");
  h2.colSpan = 2;
  r2.appendChild(h2);
  for (let d = 1; d <= days; d++) r2.appendChild(el("th", "d" + dayCls(d), WEEKDAYS[wdOf(d)]));

  const r3 = el("tr", "verdict");
  const h3 = el("th", "c-head", "판정");
  h3.colSpan = 2;
  r3.appendChild(h3);
  for (let d = 1; d <= days; d++) r3.appendChild(el("td", "d" + (verdict[d].no ? " no" : ""), verdict[d].text));

  thead.append(r1, r2, r3);

  const tbody = el("tbody");
  for (const p of rows) {
    SLOTS.forEach((slotName, s) => {
      const tr = el("tr", s === 0 ? "first" : "");
      if (s === 0) {
        const nameCell = el("th", "c-name" + (p.isMe ? " me" : ""), p.name);
        nameCell.rowSpan = SLOTS.length;
        tr.appendChild(nameCell);
      }
      tr.appendChild(el("th", "c-slot", slotName));
      for (let d = 1; d <= days; d++) {
        const key = `${d}-${s}`;
        const td = el("td", "box" + (p.slots.has(key) ? " on" : "") + (p.isMe ? " edit" : "") + (verdict[d].no ? " no" : ""));
        if (p.isMe) td.dataset.key = key;
        td.appendChild(el("span", "chk"));
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
  }
  table.append(thead, tbody);

  // 플레이어 메모
  const memo = $("memoTable");
  memo.textContent = "";
  const memoRows = rows.filter((p) => !p.isMe || voters.includes(p) || p.memo);
  if (!memoRows.length) {
    const tr = el("tr");
    const td = el("td", "empty", "아직 참여자가 없습니다.");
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
    if (lastDownType === "touch") return;
    const cell = editCell(e.target);
    if (!cell || e.button !== 0) return;
    e.preventDefault();
    painting = true;
    paintOn = !state.mine.has(cell.dataset.key);
    apply(cell.dataset.key);
  });

  document.addEventListener("pointermove", (e) => {
    if (!painting) return;
    const cell = editCell(document.elementFromPoint(e.clientX, e.clientY));
    if (cell) apply(cell.dataset.key);
  });

  const stop = () => { painting = false; };
  document.addEventListener("pointerup", stop);
  document.addEventListener("pointercancel", stop);

  table.addEventListener("click", (e) => {
    if (lastDownType !== "touch") return; // 마우스는 pointerdown에서 처리됨
    const cell = editCell(e.target);
    if (!cell) return;
    paintOn = !state.mine.has(cell.dataset.key);
    apply(cell.dataset.key);
  });
}

function setDirty(v) {
  state.dirty = v;
  const s = $("saveStatus");
  s.classList.toggle("dirty", v);
  s.textContent = v ? "저장하지 않은 변경 사항이 있습니다." : "";
  render();
}

async function save() {
  const name = $("nameInput").value.trim();
  const memo = $("memoInput").value.trim();
  if (!name) {
    $("saveStatus").textContent = "이름을 입력해 주세요.";
    $("nameInput").focus();
    return;
  }
  if (name.length > 20) {
    $("saveStatus").textContent = "이름은 20자 이하로 입력해 주세요.";
    return;
  }
  if (memo.length > 100) {
    $("saveStatus").textContent = "메모는 100자 이하로 입력해 주세요.";
    return;
  }
  $("saveBtn").disabled = true;
  try {
    const slots = [...state.mine].sort();
    await state.store.saveResponse(state.eventId, state.uid, name, slots, memo);
    setDirty(false);
    $("saveStatus").textContent = "저장했습니다.";
  } catch (err) {
    console.error(err);
    $("saveStatus").textContent = "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
  } finally {
    $("saveBtn").disabled = false;
  }
}

/* ---------- 로그인 ---------- */

function renderAuth() {
  $("authText").textContent = state.isGoogle
    ? "Google 계정으로 로그인됨 (다른 기기에서도 같은 응답 유지)"
    : "로그인 없이 참여 중 (이 브라우저에서만 내 응답 수정 가능)";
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
    if (hadSaved) await state.store.deleteResponse(state.eventId, res.oldUid);

    const user = await state.store.switchToCredential(res.cred);
    state.uid = user.uid;
    state.isGoogle = user.isGoogle;
    $("themeToggle").hidden = state.event.ownerUid !== state.uid;

    const existing = state.responses.find((r) => r.uid === state.uid);
    if (existing) {
      // Google 계정에 이미 저장된 응답을 불러옴
      $("nameInput").value = existing.name;
      $("memoInput").value = existing.memo || "";
      state.mine = new Set(existing.slots);
      setDirty(false);
    } else if (hadSaved && keepName) {
      // 익명으로 저장했던 응답을 Google 계정으로 옮김
      await state.store.saveResponse(state.eventId, state.uid, keepName, keepSlots.sort(), keepMemo);
      setDirty(false);
    }
    renderAuth();
    render();
  } catch (err) {
    console.error(err);
    if (err && (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request")) return;
    $("saveStatus").textContent = err && err.code === "auth/popup-blocked"
      ? "팝업이 차단되었습니다. 브라우저에서 팝업을 허용해 주세요."
      : "Google 로그인에 실패했습니다.";
  } finally {
    btn.disabled = false;
  }
}

async function logout() {
  if (state.dirty && !confirm("저장하지 않은 변경 사항이 있습니다. 로그아웃할까요?")) return;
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
  $("copyBtn").textContent = "복사됨";
  setTimeout(() => { $("copyBtn").textContent = "복사"; }, 1500);
}

/* ---------- 시작 ---------- */

async function main() {
  if (!firebaseConfig.projectId || !firebaseConfig.apiKey) {
    applyTheme(DEFAULT_THEME);
    showMessage("firebase-config.js에 Firebase 설정값을 입력해 주세요. (README 참고)");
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
    showMessage("서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    return;
  }

  const id = new URLSearchParams(location.search).get("e");
  if (id && /^[A-Za-z0-9]{1,40}$/.test(id)) {
    state.eventId = id;
    await initEventView();
  } else if (id) {
    applyTheme(DEFAULT_THEME);
    showMessage("잘못된 링크입니다.");
  } else {
    initCreateView();
  }
}

main();

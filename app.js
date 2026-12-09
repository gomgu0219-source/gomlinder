import { firebaseConfig } from "./firebase-config.js";

const SLOTS = ["아침", "낮", "저녁", "새벽"];
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

const $ = (id) => document.getElementById(id);

const state = {
  store: null,
  uid: null,
  isGoogle: false,
  eventId: null,
  event: null,
  mode: "mine",          // "mine" | "all"
  mine: new Set(),       // 내가 고른 칸 ("일-칸번호")
  responses: [],         // [{uid, name, slots}]
  dirty: false,
  picked: null,          // 전체 결과에서 누른 칸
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

function slotKey(day, slot) {
  return `${day}-${slot}`;
}

function slotLabel(key) {
  const [day, slot] = key.split("-").map(Number);
  const { year, month } = state.event;
  const wd = WEEKDAYS[new Date(year, month - 1, day).getDay()];
  return `${month}/${day}(${wd}) ${SLOTS[slot]}`;
}

/* ---------- 일정 만들기 ---------- */

function initCreateView() {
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
      const id = await state.store.createEvent({ title, year, month });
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
    showMessage("존재하지 않는 일정입니다.");
    return;
  }
  state.event = ev;

  document.title = `${ev.title} - 곰린더`;
  $("pageTitle").textContent = ev.title;
  $("pageSub").textContent = `${ev.year}년 ${ev.month}월`;
  $("shareUrl").value = location.href;
  $("eventView").hidden = false;

  $("copyBtn").addEventListener("click", copyLink);
  $("saveBtn").addEventListener("click", save);
  $("nameInput").addEventListener("input", () => setDirty(true));
  $("tabMine").addEventListener("click", () => setMode("mine"));
  $("tabAll").addEventListener("click", () => setMode("all"));
  $("googleBtn").addEventListener("click", googleLogin);
  $("logoutBtn").addEventListener("click", logout);
  renderAuth();

  buildGrid();
  bindGridInput();
  setMode("mine");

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

function buildGrid() {
  const grid = $("grid");
  grid.textContent = "";

  const corner = document.createElement("div");
  corner.className = "head";
  grid.appendChild(corner);
  for (const s of SLOTS) {
    const h = document.createElement("div");
    h.className = "head";
    h.textContent = s;
    grid.appendChild(h);
  }

  const { year, month } = state.event;
  const days = daysInMonth(year, month);
  for (let d = 1; d <= days; d++) {
    const wdIdx = new Date(year, month - 1, d).getDay();
    const label = document.createElement("div");
    label.className = "date" + (wdIdx === 6 ? " sat" : wdIdx === 0 ? " sun" : "");
    label.textContent = `${month}/${d} (${WEEKDAYS[wdIdx]})`;
    grid.appendChild(label);

    for (let s = 0; s < SLOTS.length; s++) {
      const c = document.createElement("div");
      c.className = "cell";
      c.dataset.key = slotKey(d, s);
      c.setAttribute("role", "button");
      grid.appendChild(c);
    }
  }
}

/* 마우스: 누른 채 끌어서 칠하기 / 터치: 탭으로 한 칸씩 (스크롤 방해 안 함) */
function bindGridInput() {
  const grid = $("grid");
  let painting = false;
  let paintOn = true;
  let lastDownType = "mouse";

  const cellFromPoint = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el && el.closest ? el.closest(".cell[data-key]") : null;
  };

  const apply = (cell) => {
    const key = cell.dataset.key;
    const has = state.mine.has(key);
    if (paintOn && !has) state.mine.add(key);
    else if (!paintOn && has) state.mine.delete(key);
    else return;
    cell.classList.toggle("on", paintOn);
    setDirty(true);
  };

  grid.addEventListener("pointerdown", (e) => {
    lastDownType = e.pointerType || "mouse";
    if (state.mode !== "mine" || lastDownType === "touch") return;
    const cell = e.target.closest(".cell[data-key]");
    if (!cell || e.button !== 0) return;
    e.preventDefault();
    painting = true;
    paintOn = !state.mine.has(cell.dataset.key);
    apply(cell);
  });

  document.addEventListener("pointermove", (e) => {
    if (!painting) return;
    const cell = cellFromPoint(e.clientX, e.clientY);
    if (cell) apply(cell);
  });

  const stop = () => { painting = false; };
  document.addEventListener("pointerup", stop);
  document.addEventListener("pointercancel", stop);

  grid.addEventListener("click", (e) => {
    const cell = e.target.closest(".cell[data-key]");
    if (!cell) return;
    if (state.mode === "all") {
      state.picked = state.picked === cell.dataset.key ? null : cell.dataset.key;
      render();
      return;
    }
    if (lastDownType !== "touch") return; // 마우스는 pointerdown에서 처리됨
    paintOn = !state.mine.has(cell.dataset.key);
    apply(cell);
  });
}

function setMode(mode) {
  state.mode = mode;
  state.picked = null;
  $("tabMine").classList.toggle("active", mode === "mine");
  $("tabAll").classList.toggle("active", mode === "all");
  $("tabMine").setAttribute("aria-selected", String(mode === "mine"));
  $("tabAll").setAttribute("aria-selected", String(mode === "all"));
  $("grid").className = `grid mode-${mode}`;
  $("hint").textContent = mode === "mine"
    ? "가능한 칸을 눌러 선택하세요. (PC는 드래그로 여러 칸 선택 가능) 선택 후 저장을 눌러 주세요."
    : "칸의 숫자는 가능한 인원입니다. 칸을 누르면 가능한 사람이 표시됩니다.";
  render();
}

function render() {
  const cells = $("grid").querySelectorAll(".cell[data-key]");

  // 다른 사람 응답 + (아직 저장 안 했더라도) 내 현재 선택을 반영
  const people = state.responses.filter((r) => r.uid !== state.uid);
  const myName = $("nameInput").value.trim();
  const includeMe = state.mine.size > 0 || state.responses.some((r) => r.uid === state.uid);
  if (includeMe) people.push({ uid: state.uid, name: myName || "(나)", slots: [...state.mine] });

  const total = people.length;
  const counts = new Map();
  for (const p of people) for (const k of p.slots) counts.set(k, (counts.get(k) || 0) + 1);

  cells.forEach((c) => {
    const key = c.dataset.key;
    if (state.mode === "mine") {
      c.classList.toggle("on", state.mine.has(key));
      c.classList.remove("picked");
      c.textContent = "";
      c.style.background = "";
      c.style.borderColor = "";
      c.style.color = "";
    } else {
      c.classList.remove("on");
      const n = counts.get(key) || 0;
      const ratio = total ? n / total : 0;
      c.textContent = n ? String(n) : "";
      c.style.background = n ? `rgba(75, 91, 220, ${0.15 + ratio * 0.85})` : "";
      c.style.borderColor = n ? "transparent" : "";
      c.style.color = ratio > 0.5 ? "#fff" : "";
      c.classList.toggle("picked", state.picked === key);
    }
  });

  // 선택한 칸 상세
  const detail = $("detail");
  if (state.mode === "all" && state.picked) {
    const yes = people.filter((p) => p.slots.includes(state.picked)).map((p) => p.name);
    const no = people.filter((p) => !p.slots.includes(state.picked)).map((p) => p.name);
    detail.textContent = "";
    const title = document.createElement("strong");
    title.textContent = `${slotLabel(state.picked)} · ${yes.length}/${total}명`;
    const pYes = document.createElement("p");
    pYes.textContent = `가능: ${yes.join(", ") || "없음"}`;
    const pNo = document.createElement("p");
    pNo.textContent = `불가: ${no.join(", ") || "없음"}`;
    detail.append(title, pYes, pNo);
    detail.hidden = false;
  } else {
    detail.hidden = true;
  }

  $("peopleCount").textContent = String(total);
  $("peopleList").textContent = people.map((p) => p.name).join(", ") || "아직 없습니다.";
}

function setDirty(v) {
  state.dirty = v;
  const s = $("saveStatus");
  s.classList.toggle("dirty", v);
  s.textContent = v ? "저장하지 않은 변경 사항이 있습니다." : "";
  if (state.mode === "all") render();
}

async function save() {
  const name = $("nameInput").value.trim();
  if (!name) {
    $("saveStatus").textContent = "이름을 입력해 주세요.";
    $("nameInput").focus();
    return;
  }
  if (name.length > 20) {
    $("saveStatus").textContent = "이름은 20자 이하로 입력해 주세요.";
    return;
  }
  $("saveBtn").disabled = true;
  try {
    const slots = [...state.mine].sort();
    await state.store.saveResponse(state.eventId, state.uid, name, slots);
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
    const keepSlots = [...state.mine];
    if (hadSaved) await state.store.deleteResponse(state.eventId, res.oldUid);

    const user = await state.store.switchToCredential(res.cred);
    state.uid = user.uid;
    state.isGoogle = user.isGoogle;

    const existing = state.responses.find((r) => r.uid === state.uid);
    if (existing) {
      // Google 계정에 이미 저장된 응답을 불러옴
      $("nameInput").value = existing.name;
      state.mine = new Set(existing.slots);
      setDirty(false);
    } else if (hadSaved && keepName) {
      // 익명으로 저장했던 응답을 Google 계정으로 옮김
      await state.store.saveResponse(state.eventId, state.uid, keepName, keepSlots.sort());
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
    showMessage("서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    return;
  }

  const id = new URLSearchParams(location.search).get("e");
  if (id && /^[A-Za-z0-9]{1,40}$/.test(id)) {
    state.eventId = id;
    await initEventView();
  } else if (id) {
    showMessage("잘못된 링크입니다.");
  } else {
    initCreateView();
  }
}

main();

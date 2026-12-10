// Firebase 연결 담당 (익명 로그인 / Google 로그인 + Firestore)
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import {
  getAuth, signInAnonymously, GoogleAuthProvider, linkWithPopup,
  signInWithCredential, signOut
} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import {
  getFirestore, collection, doc, addDoc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, deleteField, onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

function userInfo() {
  const u = auth.currentUser;
  return { uid: u.uid, isGoogle: !u.isAnonymous };
}

// 로그인 상태 확인, 없으면 익명 로그인 (같은 브라우저에서는 같은 uid 유지)
export async function signIn() {
  await auth.authStateReady();
  if (!auth.currentUser) await signInAnonymously(auth);
  return userInfo();
}

// Google 로그인
// - 처음 쓰는 Google 계정: 지금 익명 계정에 연결 → uid 그대로 유지
// - 다른 기기에서 이미 쓴 Google 계정: 그 계정으로 전환 → { switched: true, oldUid }
export async function signInGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const oldUid = auth.currentUser.uid;
  try {
    await linkWithPopup(auth.currentUser, provider);
    return { ...userInfo(), switched: false, oldUid };
  } catch (err) {
    if (err && err.code === "auth/credential-already-in-use") {
      const cred = GoogleAuthProvider.credentialFromError(err);
      if (!cred) throw err;
      return { cred, oldUid, needsSwitch: true };
    }
    throw err;
  }
}

export async function switchToCredential(cred) {
  await signInWithCredential(auth, cred);
  return { ...userInfo(), switched: true };
}

export async function logOut() {
  await signOut(auth);
  await signInAnonymously(auth);
  return userInfo();
}

export async function createEvent({ title, year, month, ownerUid }) {
  const ref = await addDoc(collection(db, "events"), {
    title, year, month, ownerUid, createdAt: serverTimestamp()
  });
  return ref.id;
}

// ---------- 비밀번호 일정 ----------
// 공유 링크에는 입구(gates) ID만 들어가고, 실제 일정 문서 ID는 입구 ID + 소금값 + 비밀번호의 SHA-256으로 정해짐.
// 비밀번호를 모르면 실제 일정 문서의 위치를 알 수 없음.
function randomString(n) {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const buf = crypto.getRandomValues(new Uint8Array(n));
  return [...buf].map((b) => chars[b % chars.length]).join("");
}

export async function deriveEventId(gateId, salt, password) {
  const data = new TextEncoder().encode(`${gateId}:${salt}:${password}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 40);
}

export async function createGatedEvent({ title, year, month, ownerUid, password }) {
  const salt = randomString(24);
  const gateRef = await addDoc(collection(db, "gates"), { salt, ownerUid, createdAt: serverTimestamp() });
  const eventId = await deriveEventId(gateRef.id, salt, password);
  await setDoc(doc(db, "events", eventId), {
    title, year, month, ownerUid, gate: gateRef.id, createdAt: serverTimestamp()
  });
  return { linkId: gateRef.id, eventId };
}

export async function getGate(gateId) {
  const snap = await getDoc(doc(db, "gates", gateId));
  return snap.exists() ? snap.data() : null;
}

// 일정 삭제 (만든 사람만): 응답 → 배경 → 입구 → 일정 순서
export async function deleteEventAll(eventId, gateId) {
  const snap = await getDocs(collection(db, "events", eventId, "responses"));
  for (const d of snap.docs) await deleteDoc(d.ref);
  try { await deleteDoc(doc(db, "backgrounds", eventId)); } catch { /* 배경 없음 */ }
  if (gateId) await deleteDoc(doc(db, "gates", gateId));
  await deleteDoc(doc(db, "events", eventId));
}

export function watchEvent(eventId, onData) {
  return onSnapshot(doc(db, "events", eventId), (snap) => onData(snap.exists() ? snap.data() : null), () => {});
}

// 기간 바꾸기: 시작 달(YYYY-MM)과 개월 수 (만든 사람만 — 규칙으로 제한)
export async function updateRange(eventId, start, count) {
  await updateDoc(doc(db, "events", eventId), { start, count });
}

// 꾸미기 (일정을 만든 사람만 가능 — 규칙으로 제한)
export async function updateTheme(eventId, theme) {
  await updateDoc(doc(db, "events", eventId), { theme });
}

export async function saveBackground(eventId, data) {
  await setDoc(doc(db, "backgrounds", eventId), { data });
}

export async function getBackground(eventId) {
  const snap = await getDoc(doc(db, "backgrounds", eventId));
  return snap.exists() ? snap.data().data : "";
}

export async function getEvent(eventId) {
  const snap = await getDoc(doc(db, "events", eventId));
  return snap.exists() ? snap.data() : null;
}

export function watchResponses(eventId, onData, onError) {
  return onSnapshot(
    collection(db, "events", eventId, "responses"),
    (snap) => onData(snap.docs.map((d) => ({ uid: d.id, ...d.data() }))),
    onError
  );
}

export async function saveResponse(eventId, uid, name, slots, memo, notes) {
  await setDoc(doc(db, "events", eventId, "responses", uid), {
    name, slots, memo, notes: notes || {}, updatedAt: serverTimestamp()
  });
}

// 내 가능 시간 보관함 (본인만 읽고 쓸 수 있음): avail = { "2026-12": ["1-0", ...], ... }
export async function getMyAvail(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? snap.data() : null;
}

export async function saveMyAvail(uid, availPatch, name, roomsPatch) {
  const data = { name, avail: availPatch, updatedAt: serverTimestamp() };
  if (roomsPatch) data.rooms = roomsPatch;
  await setDoc(doc(db, "users", uid), data, { merge: true });
}

// 내 일정 목록 (만든·다녀온 일정): rooms = { 일정ID: { t, y, m, at, o, s } }
export async function recordRoom(uid, eventId, info) {
  await setDoc(doc(db, "users", uid), { rooms: { [eventId]: info }, updatedAt: serverTimestamp() }, { merge: true });
}

export async function removeRoom(uid, eventId) {
  await updateDoc(doc(db, "users", uid), { [`rooms.${eventId}`]: deleteField(), updatedAt: serverTimestamp() });
}

export async function deleteResponse(eventId, uid) {
  await deleteDoc(doc(db, "events", eventId, "responses", uid));
}

// Firebase 연결 담당 (익명 로그인 / Google 로그인 + Firestore)
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import {
  getAuth, signInAnonymously, GoogleAuthProvider, linkWithPopup,
  signInWithCredential, signOut
} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import {
  getFirestore, collection, doc, addDoc, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot, serverTimestamp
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

export function watchEvent(eventId, onData) {
  return onSnapshot(doc(db, "events", eventId), (snap) => onData(snap.exists() ? snap.data() : null), () => {});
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

export async function saveResponse(eventId, uid, name, slots, memo) {
  await setDoc(doc(db, "events", eventId, "responses", uid), {
    name, slots, memo, updatedAt: serverTimestamp()
  });
}

export async function deleteResponse(eventId, uid) {
  await deleteDoc(doc(db, "events", eventId, "responses", uid));
}

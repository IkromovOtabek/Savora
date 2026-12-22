import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { api, setToken, clearToken, getToken, setUnauthorizedHandler, ApiError, errMsg } from './api';
import { unregisterPush } from './push';
import { clearQueryCache } from './queryClient';

/** Oxirgi muvaffaqiyatli profil — internetsiz ochilganda ilova (oflayn sotuv) ishlashi uchun */
const ME_CACHE_KEY = 'savora_me_cache';
/**
 * Egasi filialga kirganda — uning o'z tokeni shu yerda turadi («Bosh hisobga qaytish» uchun).
 * Bo'lsa: hozirgi sessiya — filial hisobi, egasi orqali ochilgan.
 */
const OWNER_TOKEN_KEY = 'savora_owner_token';
async function getOwnerToken(): Promise<string | null> {
  try { return await SecureStore.getItemAsync(OWNER_TOKEN_KEY); } catch { return null; }
}
async function setOwnerToken(t: string | null): Promise<void> {
  try {
    if (t) await SecureStore.setItemAsync(OWNER_TOKEN_KEY, t);
    else await SecureStore.deleteItemAsync(OWNER_TOKEN_KEY);
  } catch { /* saqlanmasa — qaytish o'rniga qayta kirish kerak bo'ladi */ }
}
/** Ochilishda profil javobini kutish chegarasi (keshdagi profil bo'lsa) */
const STARTUP_WAIT_MS = 3000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function cacheMe(me: MeResponse | null) {
  try {
    if (me) await AsyncStorage.setItem(ME_CACHE_KEY, JSON.stringify(me));
    else await AsyncStorage.removeItem(ME_CACHE_KEY);
  } catch { /* kesh ixtiyoriy */ }
}
async function cachedMe(): Promise<MeResponse | null> {
  try {
    const raw = await AsyncStorage.getItem(ME_CACHE_KEY);
    return raw ? (JSON.parse(raw) as MeResponse) : null;
  } catch { return null; }
}

export interface Terms {
  item: string;    // "Mahsulot" / "Taom" / "Dori" ...
  items: string;   // "Ombor" / "Menyu" / "Dorixona"
  addItem: string; // "Mahsulot qo'shish" ...
  codeLabel: string;
  hasImei: boolean;
}

/** Mahsulot formasining yo'nalishga xos maydonlari (server: web/lib/businessTypes.ts → PRODUCT_FIELDS) */
export type ProductFieldKey = 'category' | 'unit' | 'size' | 'color' | 'warrantyMonths' | 'batchNumber' | 'expiryDate' | 'oemCode';
export interface ProductFieldSpec { key: ProductFieldKey; required?: boolean }

export interface MeResponse {
  user: { id: string; username: string; role: 'admin' | 'user'; isAdmin: boolean };
  org: { name: string; slug: string; active: boolean; daysLeft: number; isTrial: boolean; businessType: string; businessTypeLabel: string };
  terms: Terms;
  features: Record<string, boolean>;
  /** Xodim huquqlari (server: lib/permissions.ts). Eski server javobida bo'lmasligi mumkin. */
  permissions?: string[];
  /** Eski server javobida bo'lmasligi mumkin — unda faqat umumiy maydonlar */
  productFields?: ProductFieldSpec[];
  productUnits?: string[];
  /** Yangi mahsulot tushadigan ombor (o'z filiali yoki asosiy). Eski serverda yo'q. */
  stockBranch?: { id: string; name: string } | null;
  /** Do'kon sotuv qoidalari (server: web/lib/sales/saleRules.ts). Eski serverda yo'q — sukut (lib/saleRules.ts) */
  saleRules?: {
    roundingStep: number;
    roundingMode: 'down' | 'nearest';
    allowPriceChange: boolean;
    forbidBelowCost: boolean;
    allowNegativeStock: boolean;
  };
  /** Sotuvni o'tgan kun bilan kiritish — telefon do'kon egasi (server: web/lib/sales/saleDay.ts). Eski serverda yo'q */
  canBackdateSale?: boolean;
}

/** Standart atamalar — me hali yuklanmagan bo'lsa. */
export const DEFAULT_TERMS: Terms = { item: 'Mahsulot', items: 'Ombor', addItem: 'Mahsulot qo\'shish', codeLabel: 'Kod / shtrix', hasImei: false };

/** Ro'yxatdan o'tish ustasining javoblari (savollar — GET /api/mobile/auth/register → questions) */
export type OnboardingAnswers = Record<string, string | number | boolean>;
export interface RegisterInput {
  name: string; phone?: string; businessType: string; username: string; password: string; acceptTerms: true;
  onboarding?: { answers: OnboardingAnswers; sampleData: boolean };
  /** Telegram orqali tasdiqlangan raqam chiptasi — server telefonni shundan oladi va egasining Telegram'ini bog'laydi */
  tgTicket?: string;
}

interface AuthState {
  loading: boolean;
  me: MeResponse | null;
  /** Token bor, lekin profil yuklanmadi (tarmoq xatosi) — chiqarib yubormaymiz. */
  error: string | null;
  /** Profil serverdan emas, qurilmadagi keshdan (internet yo'q) */
  fromCache: boolean;
  login: (username: string, password: string, slug?: string) => Promise<void>;
  /** Egasi filial hisobiga o'tgan (bosh hisob tokeni telefonda saqlangan) */
  inBranch: boolean;
  /** Egasi parolsiz filialga kiradi (filialdan filialga ham — egasi tokeni bilan) */
  enterBranch: (branchId: string) => Promise<void>;
  /** Filialdan bosh hisobga qaytish */
  leaveBranch: () => Promise<void>;
  /** Ilova ichida bepul do'kon ochish — muvaffaqiyatda darhol kiradi */
  register: (input: RegisterInput) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [inBranch, setInBranch] = useState(false);
  /** Serverdan profil javobi (muvaffaqiyat yoki aniq rad) olindimi — ochilishdagi kesh shundan keyin qo'yilmaydi */
  const answered = useRef(false);

  const refresh = useCallback(async () => {
    const token = await getToken();
    if (!token) { answered.current = true; setMe(null); setError(null); setFromCache(false); return; }
    try {
      // force: oflayn holatda ham tekshiramiz (kirishdan keyin, internet qaytganda) — profil muhim
      const data = await api<MeResponse>('/api/mobile/me', { force: true });
      answered.current = true;
      setMe(data); setError(null); setFromCache(false);
      void cacheMe(data);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
        answered.current = true;
        await clearToken();
        void cacheMe(null);
        void clearQueryCache();
        setMe(null); setError(null); setFromCache(false);
      } else if (e instanceof ApiError && e.kind !== 'http') {
        // Internet yo'q — oxirgi profil bilan ishlaymiz (oflayn sotuv mumkin bo'lsin)
        const cached = await cachedMe();
        if (cached) { setMe((cur) => cur ?? cached); setFromCache(true); setError(null); }
        else setError(errMsg(e));
      } else {
        // Boshqa xato — tokenni saqlab qolamiz, foydalanuvchi qayta urinadi
        setError(errMsg(e));
      }
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { setMe(null); setError(null); void cacheMe(null); void clearQueryCache(); });
    void getOwnerToken().then((t) => setInBranch(!!t));
    (async () => {
      const done = refresh();
      // Telefonda oxirgi profil bo'lsa, ochilishda serverni STARTUP_WAIT_MS dan ortiq kutmaymiz: «ulangan, lekin
      // javob yo'q» tarmoqda (balans tugagan, signal yo'q) splash 15 s timeout'gacha turardi. Javob keyin kelsa —
      // refresh profilni o'zi yangilaydi (401 bo'lsa chiqaradi).
      const cached = (await getToken()) ? await cachedMe() : null;
      if (cached) {
        const late = await Promise.race([done.then(() => false), sleep(STARTUP_WAIT_MS).then(() => true)]);
        if (late && !answered.current) { setMe((cur) => cur ?? cached); setFromCache(true); setError(null); }
      } else {
        await done;
      }
      setLoading(false);
    })();
    return () => setUnauthorizedHandler(null);
  }, [refresh]);

  const login = useCallback(async (username: string, password: string, slug = '') => {
    // Slug'siz kirish — username global registrdan do'konni topadi (slug ixtiyoriy)
    const res = await api<{ token: string }>('/api/mobile/auth/login', {
      method: 'POST', auth: false, body: { slug, username, password },
    });
    // Yangi kirish — oldingi «egasi filialda» holati (eskirgan token) qolmasin
    await setOwnerToken(null);
    setInBranch(false);
    await setToken(res.token);
    await refresh();
  }, [refresh]);

  /** Hisobni almashtirish: eski hisob keshi (sotuvlar, qarzdorlar…) yangisida ko'rinmasin */
  const switchTo = useCallback(async (token: string) => {
    await setToken(token);
    void cacheMe(null);
    await clearQueryCache();
    await refresh();
  }, [refresh]);

  const enterBranch = useCallback(async (branchId: string) => {
    // Filialda turib boshqa filialga o'tish ham egasi tokeni bilan (filial tokeni admin emas)
    const owner = (await getOwnerToken()) ?? (await getToken());
    if (!owner) throw new ApiError('Avtorizatsiya kerak.', 401);
    const res = await api<{ token: string }>('/api/mobile/auth/branch', { method: 'POST', token: owner, body: { branchId } });
    await setOwnerToken(owner);
    setInBranch(true);
    await switchTo(res.token);
  }, [switchTo]);

  const leaveBranch = useCallback(async () => {
    const owner = await getOwnerToken();
    await setOwnerToken(null);
    setInBranch(false);
    // Egasi tokeni yo'q/eskirgan bo'lsa — refresh 401 oladi va kirish ekraniga chiqaradi
    if (owner) await switchTo(owner);
    else await refresh();
  }, [switchTo, refresh]);

  const register = useCallback(async (input: RegisterInput) => {
    const res = await api<{ token: string }>('/api/mobile/auth/register', { method: 'POST', auth: false, body: input });
    await setOwnerToken(null);
    setInBranch(false);
    await setToken(res.token);
    await refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    // Avval serverdan qurilmani o'chiramiz (token hali amal qiladi) — chiqqan telefonga push bormasin
    await unregisterPush();
    await clearToken();
    await setOwnerToken(null);
    setInBranch(false);
    void cacheMe(null);
    // O'qish keshi (sotuvlar, qarzdorlar…) telefonda qolmasin; oflayn POS navbati foydalanuvchi kalitida alohida
    await clearQueryCache();
    setMe(null); setError(null); setFromCache(false);
  }, []);

  return (
    <AuthContext.Provider value={{ loading, me, error, fromCache, login, register, logout, refresh, inBranch, enterBranch, leaveBranch }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth AuthProvider ichida bo\'lishi kerak');
  return ctx;
}

/**
 * Huquq tekshiruvi — tugmalarni yashirish uchun. Asosiy himoya serverda.
 * Server ro'yxati Super Admin o'chirgan modullarga ko'ra kesilgan — do'kon egasi uchun ham,
 * shuning uchun ro'yxat bo'lsa egasi ham unga bo'ysunadi. Eski server (ro'yxatsiz) — hammasi ochiq.
 */
export function canWith(me: MeResponse | null, key: string): boolean {
  if (!me) return false;
  return me.permissions ? me.permissions.includes(key) : true;
}

export function useCan(): (key: string) => boolean {
  const { me } = useAuth();
  return (key: string) => canWith(me, key);
}

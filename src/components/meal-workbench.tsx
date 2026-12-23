"use client";

import Image from "next/image";
import {
  AlertCircle,
  ArrowRight,
  Camera,
  Check,
  ChevronRight,
  CircleUserRound,
  FileText,
  LogOut,
  Mic,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Utensils,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { AccountSignIn, type AccountUser } from "@/components/account-sign-in";
import { ACCOUNT_HEADER } from "@/lib/http/account-header";
import type { InputSource, MealAnalysis, OilLevel } from "@/lib/ai/meal-analysis-schema";
import type { NutritionResult } from "@/lib/nutrition/engine";
import { RequestRevisionGuard, type RequestRevisionToken } from "@/lib/nutrition/request-guard";
import {
  acknowledgeNutritionItem,
  applyNutritionItemEdit,
  createNutritionInputItem,
  createUserAddedNutritionItem,
  type EditableNutritionField,
  type EditableNutritionItemUpdates,
  type NutritionInputItem,
} from "@/lib/nutrition/review";
import {
  calculationBlocker,
  createReviewDraftItem,
  editGramsText,
  parseGramsText,
  type ReviewDraftItem,
} from "@/lib/nutrition/review-draft";
import {
  searchFoodProfiles,
  type FoodProfileSearchResult,
} from "@/lib/nutrition/food-database";
import {
  LocalPersistenceError,
  localPersistenceErrorMessage,
  readLocalProfileName,
  readSavedMeals,
  removeLocalProfileName,
  removeMeal,
  saveMeal,
  writeLocalProfileName,
  type SavedMeal,
} from "@/lib/storage/local-meal-storage";

type WorkbenchStage = "input" | "confirm" | "result";
type InputMode = "text" | "voice" | "image";
type ReviewedMealAnalysis = Pick<MealAnalysis, "uncertainty_note"> & {
  items: ReviewDraftItem[];
  unmatchedSegments: string[];
};

/** Identity of the meal being recorded; kept while editing so saving again updates it. */
interface MealDraft {
  id: string;
  created_at: string;
  saved: boolean;
}

interface AccountProblem {
  code?: string;
  user?: AccountUser;
}

interface AnalysisApiResponse extends AccountProblem {
  analysis?: MealAnalysis;
  unmatched_segments?: string[];
  provider?: string;
  warning?: string;
  error?: string;
}

interface NutritionApiResponse extends AccountProblem {
  nutrition?: NutritionResult;
  error?: string;
}

interface SpeechResultEvent {
  results: ArrayLike<{ 0: { transcript: string } }>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionLike;
}

const MAX_IMAGE_BYTES: number = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES: string[] = ["image/jpeg", "image/png", "image/webp"];

const OIL_OPTIONS: Array<{ value: OilLevel; label: string }> = [
  { value: "none", label: "无油" },
  { value: "light", label: "少油" },
  { value: "standard", label: "普通" },
  { value: "heavy", label: "偏多" },
  { value: "unknown", label: "不确定" },
];

const EDITED_FIELD_LABELS: Record<EditableNutritionField, string> = {
  food_name: "食物名称",
  estimated_grams: "估计重量",
  oil_level: "用油",
};

function deriveSource(mode: InputMode, hasImage: boolean): InputSource {
  if (hasImage && mode !== "image") {
    return "mixed";
  }
  return mode;
}

function formatProvider(provider: string | undefined): string {
  const labels: Record<string, string> = {
    openai: "AI 图片与文字识别",
    "heuristic-demo": "本地文字演示",
    "heuristic-fallback": "本地降级识别",
  };
  return provider ? labels[provider] ?? provider : "结构化识别";
}

function createMealDraft(): MealDraft {
  return { id: crypto.randomUUID(), created_at: new Date().toISOString(), saved: false };
}

function formatEditedFields(fields: EditableNutritionField[]): string {
  return fields.map((field: EditableNutritionField) => EDITED_FIELD_LABELS[field]).join("、");
}

function ReviewEditNote({ item }: { item: NutritionInputItem }): ReactNode {
  const editedFields: EditableNutritionField[] = item.review_origin === "user-added"
    ? item.edited_fields.filter((field: EditableNutritionField) => field !== "food_name")
    : item.edited_fields;
  if (editedFields.length === 0) {
    return null;
  }
  const message: string = item.review_origin === "user-added"
    ? `你已调整：${formatEditedFields(editedFields)}。`
    : `用户已修改：${formatEditedFields(editedFields)}；原识别假设已清除。`;
  return (
    <p className="assumption">
      <Check size={15} aria-hidden="true" />
      {message}
    </p>
  );
}

export function MealWorkbench({ mode }: { mode: "demo" | "cloud" }) {
  const draftOwnerIdRef = useRef<string | undefined>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addMissingButtonRef = useRef<HTMLButtonElement>(null);
  const catalogSearchInputRef = useRef<HTMLInputElement>(null);
  const foodNameInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const speechRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const analysisGuardRef = useRef<RequestRevisionGuard>(new RequestRevisionGuard());
  const calculationGuardRef = useRef<RequestRevisionGuard>(new RequestRevisionGuard());
  const [hydrated, setHydrated] = useState<boolean>(false);
  const [profileName, setProfileName] = useState<string | null>(null);
  const [loginName, setLoginName] = useState<string>("");
  const [stage, setStage] = useState<WorkbenchStage>("input");
  const [inputMode, setInputMode] = useState<InputMode>("text");
  const [mealText, setMealText] = useState<string>("");
  const [imageDataUrl, setImageDataUrl] = useState<string | undefined>();
  const [imageName, setImageName] = useState<string | undefined>();
  const [analysis, setAnalysis] = useState<ReviewedMealAnalysis | undefined>();
  const [nutrition, setNutrition] = useState<NutritionResult | undefined>();
  const [provider, setProvider] = useState<string | undefined>();
  const [warning, setWarning] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isListening, setIsListening] = useState<boolean>(false);
  const [savedMeals, setSavedMeals] = useState<SavedMeal[]>([]);
  const [mealDraft, setMealDraft] = useState<MealDraft | undefined>();
  const [justSaved, setJustSaved] = useState<boolean>(false);
  const [pendingRemovalId, setPendingRemovalId] = useState<string | undefined>();
  const [historyError, setHistoryError] = useState<string | undefined>();
  const [catalogSearchOpen, setCatalogSearchOpen] = useState<boolean>(false);
  const [catalogQuery, setCatalogQuery] = useState<string>("");
  const [catalogAddedFoodName, setCatalogAddedFoodName] = useState<string | undefined>();
  const [focusItemIndex, setFocusItemIndex] = useState<number | undefined>();

  useEffect(() => {
    const loadStoredData = (): void => {
      let storedProfile: string | null = null;
      try {
        storedProfile = readLocalProfileName(window.localStorage);
        setProfileName(storedProfile);
      } catch (storageError: unknown) {
        setProfileName(null);
        setSavedMeals([]);
        setError(localPersistenceErrorMessage(storageError));
        setHydrated(true);
        return;
      }

      if (storedProfile) {
        try {
          setSavedMeals(readSavedMeals(window.localStorage, storedProfile));
        } catch (storageError: unknown) {
          setSavedMeals([]);
          setError(localPersistenceErrorMessage(storageError));
        }
      }
      setHydrated(true);
    };
    const loadAccount = async (signal: AbortSignal): Promise<void> => {
      try {
        const response: Response = await fetch("/api/auth/session", { signal });
        const body = (await response.json()) as { user?: AccountUser };
        if (response.ok && body.user) {
          draftOwnerIdRef.current = body.user.id;
          setProfileName(body.user.display_name);
        } else if (response.status !== 401) {
          setError("暂时读不到账号信息，请刷新页面重试。");
        }
      } catch {
        if (signal.aborted) {
          return;
        }
        setError("连接不上服务器，请检查网络后刷新页面。");
      }
      setHydrated(true);
    };
    if (mode === "cloud") {
      const controller: AbortController = new AbortController();
      void loadAccount(controller.signal);
      return (): void => controller.abort();
    }
    const timeoutId: number = window.setTimeout(loadStoredData, 0);
    return (): void => window.clearTimeout(timeoutId);
  }, [mode]);

  const recheckAccount = useEffectEvent(async (): Promise<void> => {
    const shownAccountId: string | undefined = draftOwnerIdRef.current;
    if (document.visibilityState !== "visible" || !profileName) {
      return;
    }
    let body: AccountProblem;
    try {
      const response: Response = await fetch("/api/auth/session");
      body = (await response.json()) as AccountProblem;
    } catch {
      // Offline: the server still checks the account on every request.
      return;
    }
    if (draftOwnerIdRef.current !== shownAccountId) {
      return;
    }
    if (body.user && body.user.id !== shownAccountId) {
      switchAccount(body.user);
    }
    handleAccountProblem(body);
  });

  useEffect(() => {
    if (mode !== "cloud") {
      return;
    }
    const handleVisibility = (): void => void recheckAccount();
    document.addEventListener("visibilitychange", handleVisibility);
    return (): void => document.removeEventListener("visibilitychange", handleVisibility);
  }, [mode]);

  const todayMeals: SavedMeal[] = useMemo(() => {
    const today: string = new Date().toDateString();
    return savedMeals.filter((meal: SavedMeal) => new Date(meal.created_at).toDateString() === today);
  }, [savedMeals]);

  const todayTotals = useMemo(
    () =>
      todayMeals.reduce(
        (sum, meal: SavedMeal) => ({
          kcal: sum.kcal + meal.nutrition.totals.kcal,
          protein: sum.protein + meal.nutrition.totals.protein,
          fat: sum.fat + meal.nutrition.totals.fat,
          carbs: sum.carbs + meal.nutrition.totals.carbs,
        }),
        { kcal: 0, protein: 0, fat: 0, carbs: 0 },
      ),
    [todayMeals],
  );

  const blocker: string | undefined = calculationBlocker(analysis?.items ?? []);

  const catalogResults: FoodProfileSearchResult[] = useMemo(
    () => searchFoodProfiles(catalogQuery),
    [catalogQuery],
  );

  useEffect(() => {
    if (!catalogSearchOpen) {
      return;
    }
    const frameId: number = window.requestAnimationFrame(() => {
      catalogSearchInputRef.current?.focus();
    });
    return (): void => window.cancelAnimationFrame(frameId);
  }, [catalogSearchOpen]);

  useEffect(() => {
    if (focusItemIndex === undefined || !analysis?.items[focusItemIndex]) {
      return;
    }
    const frameId: number = window.requestAnimationFrame(() => {
      foodNameInputRefs.current[focusItemIndex]?.focus();
      setFocusItemIndex(undefined);
    });
    return (): void => window.cancelAnimationFrame(frameId);
  }, [analysis, focusItemIndex]);

  function invalidateAnalysisRequest(): void {
    analysisGuardRef.current.invalidate();
    setIsLoading(false);
  }

  function invalidateCalculation(): void {
    calculationGuardRef.current.invalidate();
    setNutrition(undefined);
    setJustSaved(false);
    setIsLoading(false);
  }

  function signIn(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const normalizedName: string = loginName.trim();
    if (!normalizedName) {
      setError("请输入一个本地演示昵称。 ");
      return;
    }
    try {
      writeLocalProfileName(window.localStorage, normalizedName);
    } catch (storageError: unknown) {
      setError(localPersistenceErrorMessage(storageError));
      return;
    }

    setProfileName(normalizedName);
    try {
      setSavedMeals(readSavedMeals(window.localStorage, normalizedName));
      setError(undefined);
    } catch (storageError: unknown) {
      setSavedMeals([]);
      setError(localPersistenceErrorMessage(storageError));
    }
  }

  function acceptAccount(user: AccountUser): void {
    // The unsaved meal survives an expired session only for the account that created it.
    if (draftOwnerIdRef.current !== user.id) {
      resetMeal();
    }
    draftOwnerIdRef.current = user.id;
    setProfileName(user.display_name);
    setError(undefined);
  }

  function switchAccount(user: AccountUser): void {
    acceptAccount(user);
    setError(`这个浏览器已改用“${user.display_name}”登录，之前账号的内容已清空。`);
  }

  function handleAccountProblem(body: AccountProblem): boolean {
    if (body.code === "account-changed" && body.user) {
      switchAccount(body.user);
      return true;
    }
    if (body.code !== "signed-out") {
      return false;
    }
    setProfileName(null);
    setError("登录已失效。用同一账号重新登录后，这一餐还在。");
    return true;
  }

  function requestHeaders(): Record<string, string> {
    const accountId: string | undefined = draftOwnerIdRef.current;
    return {
      "Content-Type": "application/json",
      ...(accountId ? { [ACCOUNT_HEADER]: accountId } : {}),
    };
  }

  async function signOutAccount(): Promise<void> {
    try {
      const response: Response = await fetch("/api/auth/logout", {
        method: "POST",
        headers: requestHeaders(),
      });
      if (handleAccountProblem((await response.json()) as AccountProblem)) {
        return;
      }
      if (!response.ok) {
        throw new Error("logout failed");
      }
    } catch {
      setError("退出失败，你仍处于登录状态。请重试。");
      return;
    }
    draftOwnerIdRef.current = undefined;
    setProfileName(null);
    resetMeal();
  }

  function signOut(): void {
    if (mode === "cloud") {
      void signOutAccount();
      return;
    }
    try {
      removeLocalProfileName(window.localStorage);
    } catch (storageError: unknown) {
      setError(localPersistenceErrorMessage(storageError));
      return;
    }
    setProfileName(null);
    setLoginName("");
    setSavedMeals([]);
    setPendingRemovalId(undefined);
    setHistoryError(undefined);
    resetMeal();
  }

  function resetMeal(): void {
    analysisGuardRef.current.invalidate();
    calculationGuardRef.current.invalidate();
    speechRecognitionRef.current?.stop();
    setStage("input");
    setInputMode("text");
    setMealText("");
    setImageDataUrl(undefined);
    setImageName(undefined);
    setAnalysis(undefined);
    setNutrition(undefined);
    setProvider(undefined);
    setWarning(undefined);
    setError(undefined);
    setMealDraft(undefined);
    setJustSaved(false);
    setIsLoading(false);
    setIsListening(false);
    setCatalogSearchOpen(false);
    setCatalogQuery("");
    setCatalogAddedFoodName(undefined);
    setFocusItemIndex(undefined);
  }

  function loadExample(): void {
    invalidateAnalysisRequest();
    setMealText("半碗米饭，番茄炒蛋大概吃了三分之一盘，红烧排骨四块，冬瓜汤一碗");
    setInputMode("text");
    setError(undefined);
  }

  function handleFile(event: ChangeEvent<HTMLInputElement>): void {
    const file: File | undefined = event.target.files?.[0];
    if (!file) {
      return;
    }
    invalidateAnalysisRequest();
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      setError("照片格式仅支持 JPEG、PNG 或 WebP。 ");
      event.target.value = "";
      return;
    }
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
      setError("照片必须小于 5 MB，且文件大小可读取。 ");
      event.target.value = "";
      return;
    }

    const fileToken: RequestRevisionToken = analysisGuardRef.current.begin();
    const reader: FileReader = new FileReader();
    reader.onload = (): void => {
      if (!analysisGuardRef.current.isCurrent(fileToken)) {
        return;
      }
      if (typeof reader.result !== "string") {
        analysisGuardRef.current.invalidate();
        setError("照片读取失败，请换一张重试。 ");
        return;
      }
      analysisGuardRef.current.invalidate();
      setImageDataUrl(reader.result);
      setImageName(file.name);
      setInputMode("image");
      setError(undefined);
    };
    reader.onerror = (): void => {
      if (!analysisGuardRef.current.isCurrent(fileToken)) {
        return;
      }
      analysisGuardRef.current.invalidate();
      setError("照片读取失败，请换一张重试。 ");
    };
    reader.readAsDataURL(file);
  }

  function startVoiceInput(): void {
    const speechWindow = window as Window & {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const Recognition: SpeechRecognitionConstructor | undefined =
      speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setError("当前浏览器不支持语音转文字，请直接输入描述。 ");
      return;
    }

    invalidateAnalysisRequest();
    speechRecognitionRef.current?.stop();
    const voiceToken: RequestRevisionToken = analysisGuardRef.current.begin();
    const recognition: SpeechRecognitionLike = new Recognition();
    recognition.lang = "zh-CN";
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event: SpeechResultEvent): void => {
      if (!analysisGuardRef.current.isCurrent(voiceToken)) {
        return;
      }
      const transcript: string = event.results[0]?.[0]?.transcript ?? "";
      analysisGuardRef.current.invalidate();
      setMealText((currentText: string) => [currentText, transcript].filter(Boolean).join("，"));
      setInputMode("voice");
      setError(undefined);
      setIsListening(false);
    };
    recognition.onerror = (): void => {
      if (!analysisGuardRef.current.isCurrent(voiceToken)) {
        return;
      }
      analysisGuardRef.current.invalidate();
      setError("没有听清，请重试或直接输入。 ");
      setIsListening(false);
    };
    recognition.onend = (): void => {
      if (!analysisGuardRef.current.isCurrent(voiceToken)) {
        return;
      }
      analysisGuardRef.current.invalidate();
      setIsListening(false);
    };
    speechRecognitionRef.current = recognition;
    setIsListening(true);
    recognition.start();
  }

  async function runAnalysis(): Promise<void> {
    if (!mealText.trim() && !imageDataUrl) {
      setError("请描述这一餐，或选择一张照片。 ");
      return;
    }
    invalidateCalculation();
    invalidateAnalysisRequest();
    const requestToken: RequestRevisionToken = analysisGuardRef.current.begin();
    setIsLoading(true);
    setError(undefined);
    setWarning(undefined);
    try {
      const response: Response = await fetch("/api/analyze", {
        method: "POST",
        headers: requestHeaders(),
        body: JSON.stringify({
          text: mealText,
          source: deriveSource(inputMode, Boolean(imageDataUrl)),
          image_data_url: imageDataUrl,
        }),
        signal: requestToken.signal,
      });
      const body: AnalysisApiResponse = (await response.json()) as AnalysisApiResponse;
      if (!analysisGuardRef.current.isCurrent(requestToken)) {
        return;
      }
      if (handleAccountProblem(body)) {
        return;
      }
      const nothingRecognized: boolean = body.code === "no-food-recognized";
      if (!nothingRecognized && (!response.ok || !body.analysis)) {
        throw new Error(body.error ?? "没有得到可确认的识别结果。 ");
      }
      setAnalysis({
        uncertainty_note: body.analysis?.uncertainty_note ?? body.error ?? "",
        items: (body.analysis?.items ?? []).map((item) =>
          createReviewDraftItem(createNutritionInputItem(item)),
        ),
        unmatchedSegments: body.unmatched_segments ?? [],
      });
      setMealDraft(createMealDraft());
      setNutrition(undefined);
      setJustSaved(false);
      setProvider(body.provider);
      setWarning(body.warning);
      setStage("confirm");
      setCatalogSearchOpen(nothingRecognized);
      setCatalogQuery("");
      setCatalogAddedFoodName(undefined);
    } catch (caughtError: unknown) {
      if (!analysisGuardRef.current.isCurrent(requestToken)) {
        return;
      }
      setError(caughtError instanceof Error ? caughtError.message.trim() : "识别失败，请重试。 ");
    } finally {
      if (analysisGuardRef.current.finish(requestToken)) {
        setIsLoading(false);
      }
    }
  }

  function updateItem(index: number, updates: EditableNutritionItemUpdates): void {
    invalidateCalculation();
    setAnalysis((currentAnalysis: ReviewedMealAnalysis | undefined) => {
      if (!currentAnalysis) {
        return currentAnalysis;
      }
      return {
        ...currentAnalysis,
        items: currentAnalysis.items.map((draft: ReviewDraftItem, itemIndex: number) =>
          itemIndex === index
            ? { ...draft, input: applyNutritionItemEdit(draft.input, updates) }
            : draft,
        ),
      };
    });
    setError(undefined);
  }

  function updateGrams(index: number, gramsText: string): void {
    invalidateCalculation();
    setAnalysis((currentAnalysis: ReviewedMealAnalysis | undefined) => {
      if (!currentAnalysis) {
        return currentAnalysis;
      }
      return {
        ...currentAnalysis,
        items: currentAnalysis.items.map((draft: ReviewDraftItem, itemIndex: number) =>
          itemIndex === index ? editGramsText(draft, gramsText) : draft,
        ),
      };
    });
    setError(undefined);
  }

  function acknowledgeItem(index: number): void {
    invalidateCalculation();
    setAnalysis((currentAnalysis: ReviewedMealAnalysis | undefined) => {
      if (!currentAnalysis) {
        return currentAnalysis;
      }
      return {
        ...currentAnalysis,
        items: currentAnalysis.items.map((draft: ReviewDraftItem, itemIndex: number) =>
          itemIndex === index
            ? { ...draft, input: acknowledgeNutritionItem(draft.input) }
            : draft,
        ),
      };
    });
    setError(undefined);
  }

  function removeItem(index: number): void {
    const removedItem: NutritionInputItem | undefined = analysis?.items[index]?.input;
    if (
      removedItem?.review_origin === "user-added" &&
      removedItem.food_name === catalogAddedFoodName
    ) {
      setCatalogAddedFoodName(undefined);
    }
    invalidateCalculation();
    setAnalysis((currentAnalysis: ReviewedMealAnalysis | undefined) => {
      if (!currentAnalysis) {
        return currentAnalysis;
      }
      return {
        ...currentAnalysis,
        items: currentAnalysis.items.filter((_: ReviewDraftItem, itemIndex: number) => itemIndex !== index),
      };
    });
    setError(undefined);
  }

  function openCatalogSearch(): void {
    if (!analysis || analysis.items.length >= 20) {
      setError("一餐最多记录 20 项食物。 ");
      return;
    }
    setCatalogSearchOpen(true);
    setCatalogQuery("");
    setCatalogAddedFoodName(undefined);
    setError(undefined);
  }

  function closeCatalogSearch(): void {
    setCatalogSearchOpen(false);
    setCatalogQuery("");
    window.requestAnimationFrame(() => addMissingButtonRef.current?.focus());
  }

  function addCatalogItem(result: FoodProfileSearchResult): void {
    if (!analysis || analysis.items.length >= 20) {
      setError("一餐最多记录 20 项食物。 ");
      return;
    }

    let addedItem: NutritionInputItem;
    try {
      addedItem = createUserAddedNutritionItem(result.profile.canonical_name);
    } catch (caughtError: unknown) {
      setError(caughtError instanceof Error ? caughtError.message : "无法补充这项食物。 ");
      return;
    }

    const addedIndex: number = analysis.items.length;
    invalidateCalculation();
    setAnalysis((currentAnalysis: ReviewedMealAnalysis | undefined) => {
      if (!currentAnalysis || currentAnalysis.items.length >= 20) {
        return currentAnalysis;
      }
      return {
        ...currentAnalysis,
        items: [...currentAnalysis.items, createReviewDraftItem(addedItem)],
      };
    });
    setCatalogSearchOpen(false);
    setCatalogQuery("");
    setCatalogAddedFoodName(addedItem.food_name);
    setFocusItemIndex(addedIndex);
    setError(undefined);
  }

  function returnToInput(): void {
    invalidateCalculation();
    // The next recognition is a new meal, so removing the saved one must not clear this input.
    setMealDraft(undefined);
    setCatalogSearchOpen(false);
    setCatalogQuery("");
    setStage("input");
    setError(undefined);
  }

  async function calculate(): Promise<void> {
    if (!analysis) {
      return;
    }
    if (blocker) {
      setError(`${blocker}，才能计算营养。`);
      return;
    }

    const requestToken: RequestRevisionToken = calculationGuardRef.current.begin();
    setNutrition(undefined);
    setJustSaved(false);
    setIsLoading(true);
    setError(undefined);
    try {
      const response: Response = await fetch("/api/nutrition/calculate", {
        method: "POST",
        headers: requestHeaders(),
        body: JSON.stringify({
          items: analysis.items.map((draft: ReviewDraftItem) => draft.input),
        }),
        signal: requestToken.signal,
      });
      const body: NutritionApiResponse = (await response.json()) as NutritionApiResponse;
      if (!calculationGuardRef.current.isCurrent(requestToken)) {
        return;
      }
      if (handleAccountProblem(body)) {
        return;
      }
      if (!response.ok || !body.nutrition) {
        throw new Error(body.error ?? "没有得到营养计算结果。 ");
      }
      setNutrition(body.nutrition);
      setStage("result");
    } catch (caughtError: unknown) {
      if (!calculationGuardRef.current.isCurrent(requestToken)) {
        return;
      }
      setError(caughtError instanceof Error ? caughtError.message.trim() : "计算失败，请重试。 ");
    } finally {
      if (calculationGuardRef.current.finish(requestToken)) {
        setIsLoading(false);
      }
    }
  }

  function saveCurrentMeal(): void {
    if (mode !== "demo" || !nutrition || !mealDraft || justSaved || !profileName) {
      return;
    }
    const savedMeal: SavedMeal = {
      id: mealDraft.id,
      created_at: mealDraft.created_at,
      input_text: mealText,
      nutrition,
    };
    try {
      setSavedMeals(
        saveMeal(
          window.localStorage,
          profileName,
          savedMeal,
          mealDraft.saved ? "update" : "create",
        ),
      );
      setMealDraft({ ...mealDraft, saved: true });
      setJustSaved(true);
      setError(undefined);
    } catch (storageError: unknown) {
      setJustSaved(false);
      setError(localPersistenceErrorMessage(storageError));
      if (
        mealDraft.saved &&
        storageError instanceof LocalPersistenceError &&
        storageError.code === "conflict"
      ) {
        // Removed in another tab: only a further explicit save may record it, as a new meal.
        setMealDraft({ ...mealDraft, id: crypto.randomUUID(), saved: false });
        setSavedMeals((meals: SavedMeal[]) =>
          meals.filter((meal: SavedMeal) => meal.id !== mealDraft.id),
        );
      }
    }
  }

  function removeSavedMeal(mealId: string): void {
    if (!profileName) {
      return;
    }
    try {
      setSavedMeals(removeMeal(window.localStorage, profileName, mealId));
      setPendingRemovalId(undefined);
      setHistoryError(undefined);
      if (mealDraft?.saved && mealDraft.id === mealId) {
        resetMeal();
      }
    } catch (storageError: unknown) {
      setHistoryError(
        storageError instanceof LocalPersistenceError && storageError.code === "write-failed"
          ? "删除失败，这一餐仍然保留。请检查浏览器存储权限后重试。"
          : localPersistenceErrorMessage(storageError),
      );
    }
  }

  if (!hydrated) {
    return <section className="workbench loading-shell" aria-label="正在载入" />;
  }

  if (!profileName && mode === "cloud") {
    return <AccountSignIn notice={error} onSignedIn={acceptAccount} />;
  }

  if (!profileName) {
    return (
      <section className="workbench sign-in-panel" id="main-workbench" aria-labelledby="demo-login-title">
        <div className="section-heading">
          <span className="section-icon" aria-hidden="true">
            <CircleUserRound size={22} />
          </span>
          <div>
            <p className="step-kicker">先进入本地演示</p>
            <h2 id="demo-login-title">你的记录只保存在这台设备</h2>
          </div>
        </div>
        <p className="helper-copy">
          这里不是正式账号系统。昵称仅用于本机演示，不会发送到服务器；正式版会使用真正的账号登录。
        </p>
        <form className="login-form" onSubmit={signIn}>
          <label htmlFor="demo-name">怎么称呼你</label>
          <div className="inline-form">
            <input
              id="demo-name"
              value={loginName}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setLoginName(event.target.value)}
              placeholder="例如：小陶"
              autoComplete="nickname"
              maxLength={30}
            />
            <button className="primary-button" type="submit">
              进入演示
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          </div>
        </form>
        {error ? <InlineMessage tone="error" message={error} /> : null}
      </section>
    );
  }

  return (
    <div className="workbench-layout" id="main-workbench">
      <section className="today-strip" aria-labelledby="today-title">
        <div>
          <p className="step-kicker">今天 · {profileName}</p>
          <h2 id="today-title">{Math.round(todayTotals.kcal)} <small>kcal</small></h2>
          <p>{mode === "cloud" ? "账号保存还没有开放" : todayMeals.length ? `已记 ${todayMeals.length} 餐` : "还没有记录，第一餐从一句话开始"}</p>
        </div>
        <dl className="macro-row">
          <div><dt>蛋白质</dt><dd>{todayTotals.protein.toFixed(1)}g</dd></div>
          <div><dt>脂肪</dt><dd>{todayTotals.fat.toFixed(1)}g</dd></div>
          <div><dt>碳水</dt><dd>{todayTotals.carbs.toFixed(1)}g</dd></div>
        </dl>
        <button className="icon-button sign-out" type="button" onClick={signOut} aria-label={mode === "cloud" ? "退出登录" : "退出本地演示"}>
          <LogOut size={19} />
        </button>
      </section>

      {todayMeals.length > 0 ? (
        <details className="today-meals">
          <summary>查看今天的 {todayMeals.length} 餐</summary>
          {historyError ? <InlineMessage tone="error" message={historyError} /> : null}
          <ul>
            {todayMeals.map((meal: SavedMeal) => (
              <li key={meal.id}>
                <div>
                  <strong>{meal.nutrition.items.map((item) => item.matched_profile_name).join("、")}</strong>
                  <span>
                    {new Date(meal.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                    {" · 约 "}{meal.nutrition.totals.kcal} kcal
                  </span>
                </div>
                {pendingRemovalId === meal.id ? (
                  <div className="removal-confirm" role="group" aria-label="确认删除这一餐">
                    <button className="text-button danger" type="button" onClick={() => removeSavedMeal(meal.id)}>确认删除</button>
                    <button className="text-button" type="button" onClick={() => setPendingRemovalId(undefined)}>取消</button>
                  </div>
                ) : (
                  <button className="text-button danger" type="button" onClick={() => setPendingRemovalId(meal.id)}>删除</button>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <section className="workbench" aria-labelledby="workbench-title">
        <ol className="progress-rail" aria-label="记录步骤">
          {[
            { id: "input", label: "识别" },
            { id: "confirm", label: "确认" },
            { id: "result", label: "计算" },
          ].map((item, index: number) => {
            const stageOrder: WorkbenchStage[] = ["input", "confirm", "result"];
            const isActive: boolean = stageOrder.indexOf(stage) >= index;
            return (
              <li className={isActive ? "active" : ""} key={item.id} aria-current={stage === item.id ? "step" : undefined}>
                <span>{isActive && stageOrder.indexOf(stage) > index ? <Check size={14} /> : index + 1}</span>
                {item.label}
              </li>
            );
          })}
        </ol>

        {stage === "input" ? (
          <div className="stage-panel">
            <div className="section-heading">
              <span className="section-icon" aria-hidden="true"><Utensils size={22} /></span>
              <div>
                <p className="step-kicker">大约 10 秒</p>
                <h2 id="workbench-title">这一餐吃了什么？</h2>
              </div>
            </div>

            <div className="input-mode-tabs" role="group" aria-label="选择输入方式">
              <button className={inputMode === "text" ? "selected" : ""} type="button" onClick={() => { invalidateAnalysisRequest(); setInputMode("text"); }}>
                <FileText size={18} />文字
              </button>
              <button className={inputMode === "voice" ? "selected" : ""} type="button" onClick={startVoiceInput}>
                <Mic size={18} />{isListening ? "正在听" : "语音"}
              </button>
              {mode === "demo" ? (
                <button className={inputMode === "image" ? "selected" : ""} type="button" onClick={() => fileInputRef.current?.click()}>
                  <Camera size={18} />照片
                </button>
              ) : null}
            </div>

            <label className="field-label" htmlFor="meal-description">用你平时说话的方式描述</label>
            <textarea
              id="meal-description"
              value={mealText}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) => { invalidateAnalysisRequest(); setMealText(event.target.value); }}
              placeholder="例如：半碗米饭，番茄炒蛋吃了三分之一盘，红烧排骨四块"
              rows={4}
              maxLength={1000}
            />
            <div className="field-meta">
              <button className="text-button" type="button" onClick={loadExample}>填入示例</button>
              <span>{mealText.length}/1000</span>
            </div>

            {mode === "demo" ? (
              <input
                ref={fileInputRef}
                className="visually-hidden"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={handleFile}
                aria-label="选择餐食照片"
              />
            ) : null}
            {imageDataUrl ? (
              <div className="image-preview">
                <Image src={imageDataUrl} alt="待识别的餐食照片" width={112} height={84} unoptimized />
                <div><strong>{imageName}</strong><span>照片会与文字一起用于识别</span></div>
                <button className="icon-button" type="button" onClick={() => { invalidateAnalysisRequest(); setImageDataUrl(undefined); setImageName(undefined); }} aria-label="移除照片">
                  <RotateCcw size={18} />
                </button>
              </div>
            ) : null}

            {error ? <InlineMessage tone="error" message={error} /> : null}
            <button className="primary-button full-width" type="button" onClick={runAnalysis} disabled={isLoading}>
              <Sparkles size={19} aria-hidden="true" />
              {isLoading ? "正在拆解这一餐…" : "识别食物与份量"}
              {!isLoading ? <ArrowRight size={19} aria-hidden="true" /> : null}
            </button>
          </div>
        ) : null}

        {stage === "confirm" && analysis ? (
          <div className="stage-panel">
            <div className="section-heading split-heading">
              <div>
                <p className="step-kicker">{formatProvider(provider)}</p>
                <h2 id="workbench-title">{analysis.items.length > 0 ? "确认份量和用油" : "手动添加食物"}</h2>
              </div>
              <button className="text-button" type="button" onClick={returnToInput}>返回修改</button>
            </div>
            <p className="uncertainty-copy">{analysis.uncertainty_note}</p>
            {mealText.trim() ? (
              <div className="source-text">
                <span>你的原话</span>
                <p>{mealText}</p>
              </div>
            ) : null}
            {warning ? <InlineMessage tone="warning" message={warning} /> : null}
            {analysis.unmatchedSegments.length > 0 ? (
              <InlineMessage
                tone="warning"
                message={`以下原话未匹配到食物，请核对：${analysis.unmatchedSegments.join("；")}`}
              />
            ) : null}
            <div className="food-list">
              {analysis.items.map(({ id, input: item, gramsText }: ReviewDraftItem, index: number) => (
                <article className="food-item" key={id}>
                  <div className="food-item-title">
                    <span>{index + 1}</span>
                    <input
                      ref={(element: HTMLInputElement | null) => {
                        foodNameInputRefs.current[index] = element;
                      }}
                      aria-label={`第 ${index + 1} 项食物名称`}
                      value={item.food_name}
                      readOnly={item.review_origin === "user-added"}
                      onChange={(event: ChangeEvent<HTMLInputElement>) => updateItem(index, { food_name: event.target.value })}
                    />
                    <button className="text-button danger" type="button" onClick={() => removeItem(index)}>移除</button>
                  </div>
                  <div className="food-fields">
                    <label>
                      <span>估计重量</span>
                      <div className="number-input">
                        <input
                          type="number"
                          inputMode="decimal"
                          min={1}
                          max={5000}
                          step="any"
                          value={gramsText}
                          aria-invalid={parseGramsText(gramsText) === undefined}
                          aria-describedby={parseGramsText(gramsText) === undefined ? `grams-error-${index}` : undefined}
                          onChange={(event: ChangeEvent<HTMLInputElement>) =>
                            updateGrams(index, event.target.value)
                          }
                        />
                        <span>克</span>
                      </div>
                    </label>
                    <label>
                      <span>用油</span>
                      <select
                        value={item.oil_level}
                        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                          updateItem(index, { oil_level: event.target.value as OilLevel })
                        }
                      >
                        {OIL_OPTIONS.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                  </div>
                  {parseGramsText(gramsText) === undefined ? (
                    <p className="field-error" id={`grams-error-${index}`}>请填写 1–5000 之间的克数。</p>
                  ) : null}
                  {item.assumptions.length > 0 ? (
                    <p className="assumption"><AlertCircle size={15} />{item.assumptions.join("；")}</p>
                  ) : null}
                  <ReviewEditNote item={item} />
                  {item.review_origin === "user-added" ? (
                    <p className="catalog-origin">
                      <Check size={15} aria-hidden="true" />
                      由你从 MealNote 食物库补充，不计作 AI 识别结果。
                    </p>
                  ) : (
                    <div className="confidence-line">
                      <span>原始识别把握</span>
                      <meter min={0} max={1} low={0.55} high={0.8} optimum={1} value={item.confidence} />
                      <strong>{Math.round(item.confidence * 100)}%</strong>
                    </div>
                  )}
                  {item.needs_confirmation ? (
                    item.confirmation_acknowledged ? (
                      <InlineMessage tone="success" message="这一项已明确确认。再次修改会要求重新确认。" />
                    ) : (
                      <>
                        <InlineMessage
                          tone="warning"
                          message={item.review_origin === "user-added"
                            ? "请检查食物和起始份量，并明确确认后再计算。"
                            : "识别认为这一项存在关键不确定性；必须明确确认后才能计算。"}
                        />
                        <button
                          className="text-button"
                          type="button"
                          onClick={() => acknowledgeItem(index)}
                          disabled={parseGramsText(gramsText) === undefined}
                        >
                          明确确认此项
                        </button>
                      </>
                    )
                  ) : null}
                </article>
              ))}
            </div>
            <div className="catalog-recovery">
              {!catalogSearchOpen ? (
                <button
                  ref={addMissingButtonRef}
                  className="secondary-button full-width"
                  type="button"
                  onClick={openCatalogSearch}
                >
                  <Plus size={19} aria-hidden="true" />
                  新增遗漏食物
                </button>
              ) : (
                <section className="catalog-search-panel" aria-labelledby="catalog-search-title">
                  <div className="catalog-search-heading">
                    <div>
                      <p className="step-kicker">补回识别遗漏</p>
                      <h3 id="catalog-search-title">从食物库中选择</h3>
                    </div>
                    <button className="text-button" type="button" onClick={closeCatalogSearch}>
                      取消
                    </button>
                  </div>
                  <label className="field-label" htmlFor="catalog-search-input">
                    搜索食物或菜名
                  </label>
                  <div className="catalog-search-input">
                    <Search size={18} aria-hidden="true" />
                    <input
                      ref={catalogSearchInputRef}
                      id="catalog-search-input"
                      type="search"
                      autoComplete="off"
                      value={catalogQuery}
                      aria-describedby="catalog-search-help"
                      onChange={(event: ChangeEvent<HTMLInputElement>) =>
                        setCatalogQuery(event.target.value)
                      }
                    />
                  </div>
                  <p className="catalog-search-help" id="catalog-search-help">
                    只能选择已有审核条目；搜索文字本身不会变成营养数据。
                  </p>
                  {catalogResults.length > 0 ? (
                    <ul className="catalog-results" aria-label="食物库搜索结果">
                      {catalogResults.map((result: FoodProfileSearchResult) => (
                        <li key={result.profile.canonical_name}>
                          <button type="button" onClick={() => addCatalogItem(result)}>
                            <span>
                              <strong>{result.profile.canonical_name}</strong>
                              <small>
                                {result.profile.kind === "recipe" ? "标准菜谱" : "食物条目"}
                                {result.matched_by === "alias"
                                  ? ` · 匹配“${result.matched_name}”`
                                  : ""}
                              </small>
                            </span>
                            <Plus size={18} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="catalog-empty" role="status">
                      目前食物库里没有匹配项。请换一个更明确的名称；本轮不会用自由文本创建营养条目。
                    </p>
                  )}
                </section>
              )}
            </div>
            {catalogAddedFoodName ? (
              <InlineMessage
                tone="success"
                message={`已补充${catalogAddedFoodName}；请检查起始份量并明确确认。`}
              />
            ) : null}
            {error ? <InlineMessage tone="error" message={error} /> : null}
            <button
              className="primary-button full-width"
              type="button"
              onClick={calculate}
              disabled={isLoading || blocker !== undefined}
            >
              <Check size={19} />
              {isLoading ? "正在计算…" : blocker ?? "确认并计算营养"}
              <ChevronRight size={19} />
            </button>
          </div>
        ) : null}

        {stage === "result" && nutrition ? (
          <div className="stage-panel result-panel">
            <div className="section-heading split-heading">
              <div>
                <p className="step-kicker">Nutrition Engine</p>
                <h2 id="workbench-title">这一餐，约 {nutrition.totals.kcal} kcal</h2>
              </div>
              <button className="text-button" type="button" onClick={() => setStage("confirm")}>返回确认</button>
            </div>
            <div className="range-block">
              <span>合理范围</span>
              <strong>{nutrition.kcal_low}–{nutrition.kcal_high} kcal</strong>
              <p>{nutrition.explanation}</p>
            </div>
            <dl className="result-macros">
              <div><dt>蛋白质</dt><dd>{nutrition.totals.protein}g</dd></div>
              <div><dt>脂肪</dt><dd>{nutrition.totals.fat}g</dd></div>
              <div><dt>碳水</dt><dd>{nutrition.totals.carbs}g</dd></div>
            </dl>
            <details className="source-details">
              <summary>查看计算依据</summary>
              <ul>
                {nutrition.items.map((item, index: number) => {
                  const hasReviewChanges: boolean = Object.values(item.field_provenance).some(
                    (source) => source !== "analysis",
                  );
                  return (
                    <li key={`${item.food_name}-${index}`}>
                      <strong>{item.food_name} → {item.matched_profile_name}</strong>
                      <span>
                        {item.estimated_grams}g · {hasReviewChanges ? "客户端报告含用户补录、修改或审查派生" : "客户端报告识别值未修改"} · {item.source_ref}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </details>
            {error ? <InlineMessage tone="error" message={error} /> : null}
            {justSaved ? <InlineMessage tone="success" message="已经保存到今天的汇总。" /> : null}
            <div className="result-actions">
              {mode === "demo" ? (
                <button className="primary-button" type="button" onClick={saveCurrentMeal} disabled={justSaved}>
                  <Save size={19} />{justSaved ? "已保存" : mealDraft?.saved ? "更新这一餐" : "保存到今天"}
                </button>
              ) : (
                <InlineMessage tone="warning" message="账号保存还没有开放，这一餐目前不会保存。" />
              )}
              <button className="secondary-button" type="button" onClick={resetMeal}>
                <Plus size={19} />记下一餐
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function InlineMessage({ tone, message }: { tone: "error" | "warning" | "success"; message: string }) {
  return (
    <p className={`inline-message ${tone}`} role={tone === "error" ? "alert" : "status"}>
      {tone === "success" ? <Check size={18} /> : <AlertCircle size={18} />}
      {message}
    </p>
  );
}

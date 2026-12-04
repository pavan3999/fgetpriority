// SPDX-License-Identifier: GPL-2.0-only
"use strict";

const SCRIPT = "/data/adb/modules/fgetpriority/webui.sh";
const LANG_KEY = "fgp.lang";
let serial = 0;
let busy = false;
let dirty = false;
let latest = null;
let lastShow = null;
let lang = "zh";

/*
 * Every user-visible string lives here. The static markup in index.html carries
 * the Chinese text as a no-JS fallback and a data-i18n key that applyLang()
 * rewrites. {0}, {1}, ... are placeholders filled by t().
 */
const I18N = {
  zh: {
    htmlLang: "zh-CN",
    otherName: "English",
    langTitle: "切换到 English / Switch to English",
    sub: "按 caller → target 隐藏 getpriority / ioprio",
    loading: "检测中",
    loaded: "已加载",
    notLoaded: "未加载",
    statRules: "规则",
    statWildcards: "通配",
    statHook: "Hook",
    statSource: "来源",
    sectionRules: "规则",
    hint: "每行 <code>callerAppId targetAppId</code>；target 可为 <code>*</code>。<br>" +
      "只接受 10000–19999 的应用 ID；空表表示不隐藏。<br>" +
      "“HMA-OSS 同步”直接读取 HMA 配置生成规则。",
    apply: "应用手动规则",
    syncHma: "从 HMA-OSS 同步",
    loadContract: "从契约文件加载",
    clear: "清空",
    reload: "重新加载 LKM",
    refresh: "刷新",
    srcContract: "契约",
    srcHma: "HMA-OSS",
    srcManual: "手动",
    contractOk: "契约可用",
    contractMissing: "契约不存在",
    hmaOk: "HMA 配置可用",
    hmaMissing: "HMA 配置未找到",
    errNoBridge: "请从 KernelSU 管理器打开此页面",
    errTimeout: "命令超时",
    errCommand: "命令失败",
    errJson: "后端返回无效 JSON: {0}",
    msgNotLoaded: "模块尚未加载；可点“重新加载 LKM”，或查看 /data/adb/fgetpriority/load.log",
    msgLastError: "最近一次规则下发失败，last_error={0}",
    msgRefreshed: "已刷新",
    confirmEmpty: "应用空规则会清空隐藏，继续？",
    okApplied: "手动规则已应用",
    okContract: "已从契约文件加载",
    okHma: "已从 HMA-OSS 同步",
    confirmClear: "清空内核规则并切换到手动来源？",
    okCleared: "规则已清空",
    okReloaded: "LKM 已重新加载并应用规则"
  },
  en: {
    htmlLang: "en",
    otherName: "中文",
    langTitle: "Switch to 中文 / 切换到中文",
    sub: "Hide getpriority / ioprio by caller → target",
    loading: "Checking",
    loaded: "Loaded",
    notLoaded: "Not loaded",
    statRules: "Rules",
    statWildcards: "Wildcards",
    statHook: "Hook",
    statSource: "Source",
    sectionRules: "Rules",
    hint: "One <code>callerAppId targetAppId</code> pair per line; target may be <code>*</code>.<br>" +
      "Only app IDs 10000–19999 are accepted; an empty table hides nothing.<br>" +
      "“Sync from HMA-OSS” builds the rules straight from the HMA config.",
    apply: "Apply manual rules",
    syncHma: "Sync from HMA-OSS",
    loadContract: "Load from contract file",
    clear: "Clear",
    reload: "Reload LKM",
    refresh: "Refresh",
    srcContract: "Contract",
    srcHma: "HMA-OSS",
    srcManual: "Manual",
    contractOk: "Contract available",
    contractMissing: "No contract file",
    hmaOk: "HMA config available",
    hmaMissing: "HMA config not found",
    errNoBridge: "Open this page from the KernelSU manager",
    errTimeout: "Command timed out",
    errCommand: "Command failed",
    errJson: "Backend returned invalid JSON: {0}",
    msgNotLoaded: "Module is not loaded yet. Try “Reload LKM”, or check /data/adb/fgetpriority/load.log",
    msgLastError: "The last rule push failed, last_error={0}",
    msgRefreshed: "Refreshed",
    confirmEmpty: "Applying empty rules clears all hiding. Continue?",
    okApplied: "Manual rules applied",
    okContract: "Loaded from the contract file",
    okHma: "Synced from HMA-OSS",
    confirmClear: "Clear the kernel rules and switch to the manual source?",
    okCleared: "Rules cleared",
    okReloaded: "LKM reloaded and rules applied"
  }
};

function t(key, ...args) {
  const table = I18N[lang] || I18N.zh;
  let text = table[key];
  if (text === undefined) text = I18N.zh[key];
  if (text === undefined) return key;
  return String(text).replace(/\{(\d+)\}/g, (match, index) => {
    const value = args[Number(index)];
    return value === undefined ? match : String(value);
  });
}

const $ = (id) => document.getElementById(id);
const rulesText = $("rulesText");

function loadLang() {
  try {
    const saved = window.localStorage.getItem(LANG_KEY);
    if (saved && I18N[saved]) return saved;
  } catch (_) { /* storage may be blocked inside the WebUI */ }
  return "zh";
}

function saveLang(value) {
  try { window.localStorage.setItem(LANG_KEY, value); } catch (_) { /* ignore */ }
}

function encodeBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(text) {
  if (!text) return "";
  try {
    const binary = atob(text.replace(/\s+/g, ""));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch (_) {
    try { return decodeURIComponent(escape(atob(text))); } catch (_) { return ""; }
  }
}

/*
 * KernelSU WebUI variants differ: some call the third-argument callback, some
 * return a Promise/string, and some return {errno, stdout, stderr}. Accept all
 * of them and settle once.
 */
function exec(command, timeout = 30000) {
  return new Promise((resolve, reject) => {
    if (!window.ksu || typeof window.ksu.exec !== "function") {
      reject(new Error(t("errNoBridge")));
      return;
    }

    let settled = false;
    const name = "fgpCallback" + (++serial);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      delete window[name];
      reject(new Error(t("errTimeout")));
    }, timeout);

    const finish = (code, stdout, stderr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      delete window[name];
      if (Number(code) !== 0) {
        reject(new Error(String(stderr || stdout || t("errCommand")).trim()));
        return;
      }
      resolve(String(stdout || ""));
    };

    window[name] = finish;
    let result;
    try {
      result = window.ksu.exec(command, "{}", name);
    } catch (_) {
      try {
        result = window.ksu.exec(command);
      } catch (error) {
        finish(1, "", error && error.message ? error.message : String(error));
        return;
      }
    }

    const handle = (value) => {
      if (typeof value === "string") {
        finish(0, value, "");
      } else if (value && typeof value === "object") {
        finish(value.errno ?? value.code ?? 0, value.stdout ?? "", value.stderr ?? "");
      } else if (value !== undefined) {
        finish(0, String(value), "");
      }
    };

    if (result && typeof result.then === "function") {
      result.then(handle, (error) => finish(1, "", error && error.message ? error.message : String(error)));
    } else if (typeof result === "string" || (result && typeof result === "object")) {
      handle(result);
    }
  });
}

function parseStatus(text) {
  const trimmed = String(text || "").trim();
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    throw new Error(t("errJson", trimmed.slice(0, 160)));
  }
}

/* Messages are stored as keys so a language switch re-renders them. */
function paintMessage() {
  const node = $("message");
  if (!lastShow) {
    node.textContent = "";
    node.className = "message";
    return;
  }
  const text = lastShow.key ? t(lastShow.key, ...(lastShow.args || [])) : lastShow.text;
  node.textContent = text || "";
  node.className = "message" + (lastShow.kind ? " " + lastShow.kind : "");
}

function show(text, kind) {
  lastShow = { text: text, kind: kind, key: null, args: [] };
  paintMessage();
}

function showKey(key, kind, ...args) {
  lastShow = { key: key, kind: kind, args: args };
  paintMessage();
}

function setBusy(value) {
  busy = value;
  for (const id of ["apply", "syncHma", "loadContract", "clear", "reload", "refresh"]) {
    const button = $(id);
    if (!button) continue;
    button.disabled = value;
  }
  if (latest) render(latest, true);
}

function render(data, keepText) {
  latest = data;
  const loaded = !!data.loaded;
  const badge = $("loaded");
  badge.textContent = loaded ? t("loaded") : t("notLoaded");
  badge.className = "badge " + (loaded ? "good" : "bad");

  $("rules").textContent = data.rules ?? "-";
  $("wildcards").textContent = data.wildcards ?? "-";
  $("hook").textContent = data.hook || "-";
  $("source").textContent = data.source === "contract" ? t("srcContract") : data.source === "hma" ? t("srcHma") : t("srcManual");
  $("contract").textContent = data.contract ? t("contractOk") : t("contractMissing");
  $("contract").title = data.contractPath || "";
  $("hma").textContent = data.hmaConfig ? t("hmaOk") : t("hmaMissing");
  $("hma").title = data.hmaConfigPath || "";
  $("vermagic").textContent = data.vermagic || "-";
  $("generation").textContent = data.generation ?? "-";
  $("lastError").textContent = data.last_error ?? "-";

  if (!keepText && !dirty) {
    rulesText.value = decodeBase64(data.textB64 || "");
  }

  const contractButton = $("loadContract");
  contractButton.disabled = busy || !loaded || !data.contract;
  $("syncHma").disabled = busy || !loaded || !data.hmaConfig;
  $("apply").disabled = busy || !loaded;
  $("clear").disabled = busy;
  $("reload").disabled = busy;

  if (!loaded) {
    showKey("msgNotLoaded", "err");
  } else if ((data.last_error ?? 0) !== 0) {
    showKey("msgLastError", "err", data.last_error);
  }
}

/* Rewrite every tagged node and any live state from the current language. */
function applyLang() {
  const table = I18N[lang] || I18N.zh;
  document.documentElement.lang = table.htmlLang;

  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.getAttribute("data-i18n"));
  }
  for (const node of document.querySelectorAll("[data-i18n-html]")) {
    node.innerHTML = t(node.getAttribute("data-i18n-html"));
  }
  for (const node of document.querySelectorAll("[data-i18n-title]")) {
    node.title = t(node.getAttribute("data-i18n-title"));
  }

  const button = $("lang");
  if (button) {
    button.textContent = table.otherName;
    button.setAttribute("aria-label", table.langTitle);
  }

  paintMessage();
  if (latest) render(latest, true);
}

function switchLang() {
  lang = lang === "zh" ? "en" : "zh";
  saveLang(lang);
  applyLang();
}

async function refresh(silent) {
  try {
    const data = parseStatus(await exec("sh " + SCRIPT + " status"));
    render(data, false);
    if (!silent) showKey("msgRefreshed", "ok");
  } catch (error) {
    if (!silent) show(error.message, "err");
  }
}

async function run(action, args, successKey) {
  if (busy) return;
  setBusy(true);
  try {
    const data = parseStatus(await exec("sh " + SCRIPT + " " + action + (args ? " " + args : ""), 45000));
    dirty = false;
    render(data, false);
    showKey(successKey, "ok");
  } catch (error) {
    show(error.message, "err");
  } finally {
    setBusy(false);
  }
}

function bind() {
  rulesText.addEventListener("input", () => { dirty = true; });

  $("lang").addEventListener("click", switchLang);

  $("apply").addEventListener("click", () => {
    const text = rulesText.value;
    if (!text.trim() && !confirm(t("confirmEmpty"))) return;
    run("set", encodeBase64(text), "okApplied");
  });

  $("loadContract").addEventListener("click", () => {
    run("contract", "", "okContract");
  });

  $("syncHma").addEventListener("click", () => {
    run("hma", "", "okHma");
  });

  $("clear").addEventListener("click", () => {
    if (!confirm(t("confirmClear"))) return;
    run("clear", "", "okCleared");
  });

  $("reload").addEventListener("click", () => {
    run("reload", "", "okReloaded");
  });

  $("refresh").addEventListener("click", () => refresh(false));

  setInterval(() => {
    if (!busy) refresh(true);
  }, 10000);
}

lang = loadLang();
applyLang();
bind();
refresh(true);
